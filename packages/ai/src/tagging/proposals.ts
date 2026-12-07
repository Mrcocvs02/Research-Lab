import { DEFAULT_NEW_TAG_RELEVANCE, snapRelevance, type AiNewTag, type AiTagScore, type TagAspect, type TagDetail, type TagEvidence, type TagRole } from '@rl/core';
import { dedupeIndex, indexNodes, matchTag, nameKey, type MatchNode } from './match.js';

/**
 * From a tagging answer (or an annotation file) to clean tags: labels and synonyms cleaned, relevance snapped to the scale, duplicates
 * of the answer merged by the reuse-first rule, evidence quotes verified against the source text, `broader` checked (another tag of the
 * same answer, no cycle). Then, for the review, existing nodes become proposed tag ids with their score and detail, the others new tag
 * proposals. Pure.
 */
export interface InTag {
  label: string;
  aspect?: TagAspect | undefined;
  definition?: string | undefined;
  synonyms?: readonly string[] | undefined;
  broader?: string | null | undefined;
  relevance: number;
  role?: TagRole | undefined;
  evidence?: ReadonlyArray<{ section?: string | null | undefined; quote?: string | null | undefined }> | undefined;
}

export interface CleanTag {
  label: string;
  aspect?: TagAspect;
  definition?: string;
  synonyms: string[];
  relevance: number;
  role?: TagRole;
  evidence?: TagEvidence;
  /** Index (into the cleaned list) of the broader tag, when valid. */
  broader?: number;
}

export interface CleanReport {
  tags: CleanTag[];
  /** Quotes not found in the text (the tag stays, without evidence), broader links refused, duplicates merged. */
  droppedQuotes: number;
  droppedBroader: number;
  merged: number;
}

const LIMITS = { label: 200, definition: 400, synonym: 200, synonyms: 20, quote: 600, section: 200 } as const;
const squash = (t: string): string => t.replace(/\s+/g, ' ').trim();
const clipTo = (t: string, n: number): string => (t.length > n ? t.slice(0, n).trimEnd() : t);

/** Whitespace-normalised form of the source text, for the quote check. */
export const normalizeForQuotes = (text: string): string => squash(text);

/** A quote is kept only when it is a substring of the text, whitespace aside. `hay` is `normalizeForQuotes(text)`. */
export function quoteIn(hay: string, quote: string): boolean {
  const q = squash(quote);
  return q.length > 0 && hay.includes(q);
}

/**
 * Cleans the tags of one answer. `text` is the source the quotes must come from; null skips the check (an imported annotation file,
 * whose quotes were verified when it was written).
 */
export function cleanTags(input: readonly InTag[], text: string | null): CleanReport {
  const hay = text === null ? null : normalizeForQuotes(text);
  let droppedQuotes = 0;
  let droppedBroader = 0;
  const pre = input.flatMap((t) => {
    const label = clipTo(squash(t.label ?? '').replace(/[.;,:]+$/, ''), LIMITS.label);
    if (!label) return [];
    const synonyms = [...new Set((t.synonyms ?? []).map((s) => clipTo(squash(s), LIMITS.synonym)).filter((s) => s && nameKey(s) !== nameKey(label)))].slice(0, LIMITS.synonyms);
    let evidence: TagEvidence | undefined;
    for (const e of t.evidence ?? []) {
      const quote = clipTo(squash(e.quote ?? ''), LIMITS.quote);
      if (!quote) continue;
      if (hay !== null && !quoteIn(hay, quote)) {
        droppedQuotes++;
        continue;
      }
      const section = clipTo(squash(e.section ?? ''), LIMITS.section);
      evidence = { ...(section ? { section } : {}), quote };
      break;
    }
    const definition = clipTo(squash(t.definition ?? ''), LIMITS.definition);
    const out: CleanTag & { broaderLabel: string } = {
      label,
      synonyms,
      relevance: snapRelevance(t.relevance),
      broaderLabel: squash(t.broader ?? ''),
      ...(t.aspect ? { aspect: t.aspect } : {}),
      ...(t.role ? { role: t.role } : {}),
      ...(definition ? { definition } : {}),
      ...(evidence ? { evidence } : {}),
    };
    return [out];
  });
  // Duplicates of the answer: the first one survives, with the best relevance, all synonyms and the first verified quote.
  const into = dedupeIndex(pre);
  const keptIdx: number[] = [];
  const pos = new Map<number, number>();
  for (let i = 0; i < pre.length; i++) {
    if (into[i] === i) {
      pos.set(i, keptIdx.length);
      keptIdx.push(i);
      continue;
    }
    const a = pre[into[i]!]!;
    const b = pre[i]!;
    a.relevance = Math.max(a.relevance, b.relevance);
    a.synonyms = [...new Set([...a.synonyms, ...(nameKey(b.label) !== nameKey(a.label) ? [b.label] : []), ...b.synonyms])].filter((s) => nameKey(s) !== nameKey(a.label)).slice(0, LIMITS.synonyms);
    if (!a.evidence && b.evidence) a.evidence = b.evidence;
    if (!a.broaderLabel && b.broaderLabel) a.broaderLabel = b.broaderLabel;
    for (const k of ['aspect', 'role', 'definition'] as const) if (a[k] === undefined && b[k] !== undefined) (a as unknown as Record<string, unknown>)[k] = b[k];
  }
  const tags: CleanTag[] = keptIdx.map((i) => {
    const { broaderLabel: _drop, ...rest } = pre[i]!;
    return rest;
  });
  // broader: the label of ANOTHER tag of the answer (its label or one merged into it), never itself, no cycle.
  const byKey = new Map<string, number>();
  for (let i = 0; i < pre.length; i++) {
    const k = nameKey(pre[i]!.label);
    if (k && !byKey.has(k)) byKey.set(k, pos.get(into[i]!)!);
  }
  keptIdx.forEach((i, at) => {
    const bl = pre[i]!.broaderLabel;
    if (!bl) return;
    const target = byKey.get(nameKey(bl));
    if (target === undefined || target === at) {
      droppedBroader++;
      return;
    }
    // A link that would close a cycle is refused.
    let cur: number | undefined = target;
    for (let n = 0; cur !== undefined && n <= tags.length; n++) {
      if (cur === at) {
        droppedBroader++;
        return;
      }
      cur = tags[cur]!.broader;
    }
    tags[at]!.broader = target;
  });
  return { tags, droppedQuotes, droppedBroader, merged: pre.length - keptIdx.length };
}

export interface ProposalSet {
  /** Existing nodes, in the order of the answer. */
  tagIds: string[];
  scores: AiTagScore[];
  newTags: AiNewTag[];
  /** Tags of the answer the paper already carries (left as they are). */
  alreadyPresent: number;
}

/** A concept of the field vocabulary a new tag may name (D-519): it becomes a proposal "from the field". */
export interface FieldConcept {
  label: string;
  parentId: string | null;
  pack: string;
}

/**
 * The proposals of one paper: each clean tag is an existing node (reuse first, `match.ts`) or a new node. Tags the paper already
 * carries are left out (an accepted tag is never touched again). `model`/`at` go into every detail.
 */
export function buildProposals(
  tags: readonly CleanTag[],
  nodes: readonly MatchNode[],
  o: { model: string; at: string; present?: readonly string[]; fieldConcept?: ((label: string) => FieldConcept | null) | undefined },
): ProposalSet {
  const index = indexNodes(nodes);
  const present = new Set(o.present ?? []);
  const ids: Array<string | null> = tags.map((t) => matchTag(t, index));
  const out: ProposalSet = { tagIds: [], scores: [], newTags: [], alreadyPresent: 0 };
  const detail = (t: CleanTag): TagDetail => ({ model: o.model, at: o.at, ...(t.aspect ? { aspect: t.aspect } : {}), ...(t.role ? { role: t.role } : {}), ...(t.evidence ? { evidence: t.evidence } : {}) });
  const scoreAt = new Map<string, number>();
  const newAt = new Map<string, number>();
  tags.forEach((t, i) => {
    const id = ids[i];
    const b = t.broader;
    const bId = b === undefined ? undefined : ids[b];
    const bLabel = b === undefined ? undefined : tags[b]!.label;
    if (id !== null && id !== undefined) {
      if (present.has(id)) {
        out.alreadyPresent++;
        return;
      }
      const meta = detail(t);
      if (bId && bId !== id) meta.broader = bId;
      const score: AiTagScore = { id, weight: t.relevance, origin: 'ai', meta, ...(b !== undefined && bId === null && bLabel ? { broaderLabel: bLabel } : {}) };
      const seen = scoreAt.get(id);
      if (seen !== undefined) {
        // Two tags of the answer are the same node (each the alias of it): the best relevance wins.
        if (score.weight > out.scores[seen]!.weight) out.scores[seen] = score;
        return;
      }
      scoreAt.set(id, out.scores.length);
      out.scores.push(score);
      out.tagIds.push(id);
      return;
    }
    const key = nameKey(t.label);
    if (newAt.has(key)) return;
    newAt.set(key, out.newTags.length);
    const field = o.fieldConcept?.(t.label) ?? null;
    const parentId = bId ?? (field ? field.parentId : null);
    const parentLabel = bId == null && bLabel ? bLabel : undefined;
    out.newTags.push({
      label: field?.label ?? t.label,
      parentId: parentLabel ? null : parentId,
      aliases: t.synonyms.slice(0, 20),
      weight: t.relevance ?? DEFAULT_NEW_TAG_RELEVANCE,
      meta: detail(t),
      ...(parentLabel ? { parentLabel } : {}),
      ...(t.definition ? { definition: t.definition } : {}),
      ...(field ? { pack: field.pack } : {}),
    });
  });
  return out;
}
