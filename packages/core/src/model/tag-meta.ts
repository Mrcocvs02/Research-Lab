import { z } from 'zod';
import { isoDateSchema, itemIdSchema } from '../common.js';
import type { DocumentRecord } from './document.js';

/**
 * Weighted tags (D-577): every tag of a paper may carry a relevance 0.2-1.0 and a detail (aspect, role, broader tag, one
 * evidence quote, who produced it and when). No tag is ever dropped for a low relevance: the weight only counts less.
 */
export const TAG_ASPECTS = [
  'macro_area',
  'object_of_study',
  'specific_model',
  'system_class',
  'phenomenon',
  'methodology',
  'theoretical_framework',
  'representation',
  'quantity',
  'target',
  'platform_application',
] as const;
export type TagAspect = (typeof TAG_ASPECTS)[number];

export const TAG_ROLES = [
  'central_object',
  'method_proposed',
  'method_used',
  'system_studied',
  'property_investigated',
  'task_addressed',
  'background',
  'comparator',
  'benchmark_used',
  'other',
] as const;
export type TagRole = (typeof TAG_ROLES)[number];

/** 1.0 main subject, 0.8 central, 0.6 substantial, 0.4 minor, 0.2 passing mention. */
export const RELEVANCE_SCALE = [0.2, 0.4, 0.6, 0.8, 1.0] as const;
/** Relevance of a new tag proposal that gives none. */
export const DEFAULT_NEW_TAG_RELEVANCE = 0.6;
/** Keys of `tagMeta` one record may hold. */
export const TAG_META_MAX = 300;

export const tagEvidenceSchema = z.object({ section: z.string().max(200).optional(), quote: z.string().min(1).max(600) });
export type TagEvidence = z.infer<typeof tagEvidenceSchema>;

/** Everything about a (paper, tag) except the weight. */
export const tagDetailSchema = z.object({
  aspect: z.enum(TAG_ASPECTS).optional(),
  role: z.enum(TAG_ROLES).optional(),
  /** Another tag of the SAME paper, never the tag itself. */
  broader: itemIdSchema.optional(),
  /** One quote, verified as a substring of the source text. */
  evidence: tagEvidenceSchema.optional(),
  /** Model id, or `import`, or `user`. */
  model: z.string().max(100),
  at: isoDateSchema,
});
export type TagDetail = z.infer<typeof tagDetailSchema>;

export const tagMetaSchema = tagDetailSchema.extend({ relevance: z.number().min(0.2).max(1) });
export type TagMeta = z.infer<typeof tagMetaSchema>;

/** The last tagging run of a paper. */
export const taggingInfoSchema = z.object({
  source: z.enum(['arxiv-html', 'arxiv-pdf', 'text', 'import']),
  url: z.string().max(300).optional(),
  model: z.string().max(100),
  promptVersion: z.string().max(40).optional(),
  at: isoDateSchema,
});
export type TaggingInfo = z.infer<typeof taggingInfoSchema>;

/** The nearest value of `RELEVANCE_SCALE` (out-of-range and non-finite values are clamped; ties go up). */
export function snapRelevance(x: number): number {
  const v = Number.isFinite(x) ? x : DEFAULT_NEW_TAG_RELEVANCE;
  let best: number = RELEVANCE_SCALE[0];
  for (const s of RELEVANCE_SCALE) if (Math.abs(s - v) <= Math.abs(best - v) + 1e-9) best = s;
  return best;
}

const clampWeight = (w: number): number => Math.min(1, Math.max(0.2, w));

/** An arXiv id without `arXiv:` prefix and version, lower case (`2406.10195`, `hep-th/9901001`); null when empty. */
export function bareArxivId(id: string | null | undefined): string | null {
  const t = (id ?? '').trim().replace(/^arxiv:/i, '').replace(/v\d+$/i, '').toLowerCase();
  return t === '' ? null : t;
}

/** A DOI in lower case without `https://doi.org/` or `doi:`; null when empty. */
export function bareDoi(doi: string | null | undefined): string | null {
  const t = (doi ?? '').trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i, '').toLowerCase();
  return t === '' ? null : t;
}

/** The arXiv id of a paper: its `arxivId`, else an arXiv DOI (`10.48550/arXiv.<id>`); without version, or null. */
export function arxivIdOf(rec: { arxivId?: string | null | undefined; doi?: string | null | undefined }): string | null {
  const own = bareArxivId(rec.arxivId);
  if (own) return own;
  const m = /^10\.48550\/arxiv\.(.+)$/i.exec(bareDoi(rec.doi) ?? '');
  return m ? bareArxivId(m[1]) : null;
}

/** The abstract page and the HTML full text of an arXiv paper (id without version). */
export function arxivLinks(id: string): { abs: string; html: string } {
  const bare = bareArxivId(id) ?? '';
  return { abs: `https://arxiv.org/abs/${bare}`, html: `https://arxiv.org/html/${bare}` };
}

type WeightRec = Pick<DocumentRecord, 'tags' | 'tagMeta' | 'tagOrigin' | 'ai'>;

/** The `tagMeta` keys of a tag (itself and the ids merged into it) while the paper carries it. */
function metaKeys(rec: WeightRec, tagId: string, mergedFrom: readonly string[]): string[] {
  const keys = [tagId, ...mergedFrom];
  return keys.some((k) => rec.tags.includes(k)) ? keys : [];
}

/** The detail of a tag of a paper with the highest relevance among the tag and the ids merged into it, or undefined. */
export function tagMetaOf(rec: WeightRec, tagId: string, mergedFrom: readonly string[] = []): TagMeta | undefined {
  let best: TagMeta | undefined;
  for (const k of metaKeys(rec, tagId, mergedFrom)) {
    const m = rec.tagMeta?.[k];
    if (m && (!best || m.relevance > best.relevance)) best = m;
  }
  return best;
}

/**
 * The weight of a tag of a paper, O(1) and without any backfill: the highest `tagMeta` relevance among the tag and the ids merged
 * into it; else, for a tag that came from the AI or an import, the weight of its accepted proposal score, kept within [0.2, 1];
 * else 1.0 (a tag set by hand, or one without a weight).
 */
export function tagWeightOf(rec: WeightRec, tagId: string, mergedFrom: readonly string[] = []): number {
  const m = tagMetaOf(rec, tagId, mergedFrom);
  if (m) return m.relevance;
  const keys = [tagId, ...mergedFrom];
  const origin = keys.map((k) => rec.tagOrigin?.[k]).find((o) => o !== undefined);
  const scores = rec.ai.suggestedTagScores;
  if ((origin === 'ai' || origin === 'import') && scores && (scores.review.status === 'accepted' || scores.review.status === 'edited')) {
    let best: number | null = null;
    for (const s of scores.value) if (keys.includes(s.id) && (best === null || s.weight > best)) best = s.weight;
    if (best !== null) return clampWeight(best);
  }
  return 1;
}
