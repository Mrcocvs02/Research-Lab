import { createHash } from 'node:crypto';
import { groupTagLabel, isGroupTag, tagWeightOf, visibleGroupTags, type AiField, type DocumentId, type DocumentRecord, type IndexableDocument, type LibraryStore, type TaxonomyFile } from '@rl/core';

/** Weight kept per step up the tree: the value of `ANCESTOR_DECAY` in `@rl/ai/analysis` (not imported: that chunk is lazy). */
export const INDEX_ANCESTOR_DECAY = 0.7;

type StampRecord = Pick<DocumentRecord, 'tags' | 'type' | 'ref' | 'ai'> & Partial<Pick<DocumentRecord, 'groups' | 'groupsHidden' | 'tagMeta' | 'tagOrigin'>>;

/** Words of the taxonomy that make a document findable: tag labels and aliases, type labels, venue names. */
export interface TaxonomyLookup {
  tagTerms(ids: string[]): Record<string, string[]>;
  /** The tags plus everything they imply, transitively (computed here, never stored on the record). */
  expandTags(ids: readonly string[]): string[];
  /** The tags of a record as every reader sees them: its own, what they imply, and its visible research-group tags (D-488). */
  tagsOfRecord(rec: Pick<DocumentRecord, 'tags' | 'groups' | 'groupsHidden'>): string[];
  /** A folder tag (D-645, `origin: 'folder'`): a place, not a concept; the graph model, the tag facet and the exports leave it out. */
  isFolder(id: string): boolean;
  /** Ancestors (by `parents`, transitively) of `ids` that are not in `ids`: a filter for a tag finds its descendants (D-130). */
  ancestorsOf(ids: readonly string[]): string[];
  /**
   * Weight of each tag of a record and of its ancestors for the weighted search (D-584): its own weight (`tagWeightOf`, merged ids
   * included), the weight of the tag that implies it, `INDEX_ANCESTOR_DECAY`^distance x its best descendant for an ancestor; the
   * highest when several apply. Group tags are absent (1.0).
   */
  weightsOf(record: Pick<DocumentRecord, 'tags' | 'ai'> & Partial<Pick<DocumentRecord, 'tagMeta' | 'tagOrigin'>>): Record<string, number>;
  tagLabel(id: string): string | undefined;
  typeLabel(id: string | null): string | undefined;
  venueName(id: string | undefined): string | undefined;
  /**
   * Fingerprint of the taxonomy parts the index entry of a document depends on (words, implications and parents of
   * its tags and their ancestors, type label, venue name). It goes into the indexed stamp: a taxonomy edited from
   * another device changes it, so the entry is found stale and refreshed. The tag weights are part of it (a merge of nodes moves them).
   */
  stampOf(record: StampRecord): string;
}

export function makeTaxonomyLookup(tax: Pick<TaxonomyFile, 'nodes' | 'documentTypes' | 'venues'> | null): TaxonomyLookup {
  const nodes = new Map((tax?.nodes ?? []).map((n) => [n.id, n]));
  const types = new Map((tax?.documentTypes ?? []).map((t) => [t.id, t]));
  const venues = new Map((tax?.venues ?? []).map((v) => [v.id, v]));
  const self: TaxonomyLookup = {
    expandTags(ids) {
      const out = new Set<string>(ids);
      const stack = [...ids];
      while (stack.length > 0) {
        for (const next of nodes.get(stack.pop() as string)?.implies ?? []) {
          if (!out.has(next)) {
            out.add(next);
            stack.push(next);
          }
        }
      }
      return [...out];
    },
    tagsOfRecord: (rec) => [...new Set([...self.expandTags(rec.tags), ...visibleGroupTags(rec)])],
    isFolder: (id) => nodes.get(id)?.origin === 'folder',
    ancestorsOf(ids) {
      const seen = new Set<string>(ids);
      const out: string[] = [];
      const stack = [...ids];
      while (stack.length > 0) {
        for (const parent of nodes.get(stack.pop() as string)?.parents ?? []) {
          if (!seen.has(parent)) {
            seen.add(parent);
            out.push(parent);
            stack.push(parent);
          }
        }
      }
      return out;
    },
    weightsOf(record) {
      const out: Record<string, number> = {};
      const stack: Array<[string, number]> = record.tags.map((id) => [id, tagWeightOf(record, id, nodes.get(id)?.mergedFrom)]);
      while (stack.length > 0) {
        const [id, w] = stack.pop() as [string, number];
        // Only a higher weight goes on: the walk ends even on a cycle of parents or implications.
        if ((out[id] ?? 0) >= w) continue;
        out[id] = w;
        const n = nodes.get(id);
        for (const x of n?.implies ?? []) stack.push([x, w]);
        for (const p of n?.parents ?? []) stack.push([p, Math.round(w * INDEX_ANCESTOR_DECAY * 1e6) / 1e6]);
      }
      return out;
    },
    tagTerms(ids) {
      const out: Record<string, string[]> = {};
      for (const id of ids) {
        const n = nodes.get(id);
        out[id] = n ? [n.label, ...n.aliases] : [groupTagLabel(id)];
      }
      return out;
    },
    tagLabel: (id) => nodes.get(id)?.label ?? (isGroupTag(id) ? groupTagLabel(id) : undefined),
    typeLabel: (id) => (id ? types.get(id)?.label : undefined),
    venueName: (id) => (id ? venues.get(id)?.name : undefined),
    stampOf(record) {
      const tags = self.expandTags(record.tags);
      const h = createHash('sha1');
      for (const id of [...tags, ...self.ancestorsOf(tags)].sort()) {
        const n = nodes.get(id);
        h.update(n ? JSON.stringify([id, n.label, n.aliases, n.implies, n.parents]) : id);
        h.update('|');
      }
      h.update(JSON.stringify(visibleGroupTags({ groups: record.groups ?? [], groupsHidden: record.groupsHidden ?? [] })));
      h.update(JSON.stringify([self.typeLabel(record.type) ?? '', self.venueName(record.ref.venueId) ?? '']));
      const weights = self.weightsOf(record);
      h.update(JSON.stringify(Object.keys(weights).sort().map((k) => [k, weights[k]])));
      return h.digest('base64url').slice(0, 16);
    },
  };
  return self;
}

/** The stamp the index keeps for a record: its version plus the fingerprint of the taxonomy it was indexed with. */
export const indexStamp = (r: Pick<DocumentRecord, 'revision' | 'updatedAt'> & StampRecord, taxonomy: TaxonomyLookup): string => `${r.revision}:${r.updatedAt}|${taxonomy.stampOf(r)}`;

const usable = <T>(f: AiField<T> | undefined): T | undefined => (f && f.review.status !== 'rejected' ? f.value : undefined);

/**
 * The abstract to index. `undefined` keeps what the index has; `''` clears it. The AI summary/description win when
 * the user has not rejected them; otherwise the abstract found in the file (right after an extraction, `extraction`
 * is given and "none found" means `''`). Without an extraction, a rejected or withdrawn AI text must not stay in
 * the index: `''` when the record still carries AI text that is rejected, else the index keeps its abstract
 * (the one found in the file's text).
 */
function abstractOf(record: DocumentRecord, extraction: { abstract?: string } | undefined): string | undefined {
  const ai = [usable(record.ai.summary), usable(record.ai.description)].filter(Boolean).join('\n\n');
  if (ai) return ai;
  if (extraction) return extraction.abstract || '';
  return record.ai.summary || record.ai.description ? '' : undefined;
}

type Source = Pick<LibraryStore, 'notes' | 'annotations'>;

/**
 * Everything searchable about a document except its page text: metadata, tag words, the user's notes and
 * annotations, and the AI-written summary and keywords (only when the user has not rejected them; they stay
 * in `record.ai`, the index just reads them). Notes or annotations that cannot be read are left out of
 * the update (the index keeps what it has).
 */
export async function buildIndexable(
  src: Source,
  taxonomy: TaxonomyLookup,
  record: DocumentRecord,
  extraction?: { abstract?: string },
): Promise<Omit<IndexableDocument, 'pages'>> {
  // Implied tags are searchable and filterable like the document's own (D-103): the index sees the expanded list.
  const tags = taxonomy.tagsOfRecord(record);
  const ancestors = taxonomy.ancestorsOf(tags);
  const out: Omit<IndexableDocument, 'pages'> = {
    record: tags.length === record.tags.length ? record : { ...record, tags },
    directTags: record.tags,
    stampSuffix: taxonomy.stampOf(record),
    tagTerms: taxonomy.tagTerms([...tags, ...ancestors]),
    tagAncestors: ancestors,
    tagWeights: taxonomy.weightsOf(record),
    typeLabel: taxonomy.typeLabel(record.type),
    venueName: taxonomy.venueName(record.ref.venueId),
    abstract: abstractOf(record, extraction),
    keywords: [...(usable(record.ai.keywords) ?? []), ...(usable(record.ai.synonyms) ?? [])],
  };
  try {
    const notes = await src.notes.listForDocument(record.id as DocumentId);
    // The user's short description of the file is searched like a note.
    out.notes = [record.userDescription, ...notes.map((n) => n.body)].filter(Boolean).join('\n\n');
  } catch {
    // keep what is indexed
  }
  try {
    const file = await src.annotations.get(record.id as DocumentId);
    out.annotations = (file?.annotations ?? []).map((a) => [a.text, a.comment].filter(Boolean).join(' ')).join('\n');
  } catch {
    // keep what is indexed
  }
  return out;
}
