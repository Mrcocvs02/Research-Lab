import { z } from 'zod';
import { TAG_ASPECTS, TAG_ROLES, bareArxivId, bareDoi } from '@rl/core';
import type { InTag } from './proposals.js';

/**
 * Annotation files (D-581): one JSON per paper, `{ paper_id: "arxiv:<id>" | "doi:<doi>", arxiv_id, source, summary, tags: [...] }`, the
 * format of the reference annotations. Extra fields are accepted and ignored (`facet_id`, `existing_concept_id`, `in_abstract`, ...);
 * a file without `paper_id` or with a relevance outside 0.2-1 is refused. Pure.
 */
export interface AnnotationFile {
  paperId: string;
  /** Lower case, without `arXiv:` and version. */
  arxivId: string | null;
  /** Lower case, without `https://doi.org/`. */
  doi: string | null;
  /** A document of this library by its id (`doc:<id>`), for a document with neither arXiv id nor DOI. */
  docId: string | null;
  source: string | null;
  tags: InTag[];
}

/** Annotation files hold the full tag list of a paper: at most this many tags are read. */
export const ANNOTATION_MAX_TAGS = 300;

const text = (n: number) => z.string().max(n);
let cached: z.ZodType | null = null;
function schema() {
  cached ??= z.looseObject({
    paper_id: z.string().trim().min(3).max(400),
    arxiv_id: text(100).nullish(),
    source: text(60).nullish(),
    tags: z
      .array(
        z.looseObject({
          label: z.string().max(400),
          aspect: z.enum(TAG_ASPECTS).optional().catch(undefined),
          definition: text(2000).nullish(),
          synonyms: z.array(text(400)).max(100).nullish(),
          broader: text(400).nullish(),
          relevance: z.number().min(0.2).max(1),
          role: z.enum(TAG_ROLES).optional().catch(undefined),
          evidence: z.array(z.looseObject({ section: text(1000).nullish(), quote: text(5000).nullish() })).max(50).nullish(),
        }),
      )
      .max(ANNOTATION_MAX_TAGS),
  });
  return cached;
}

/** Parses one annotation file (its JSON value); `reason` says why it is not one. */
export function parseAnnotationFile(value: unknown): { ok: true; file: AnnotationFile } | { ok: false; reason: string } {
  const r = schema().safeParse(value);
  if (!r.success) {
    const i = r.error.issues[0];
    return { ok: false, reason: i ? `${i.path.join('.') || 'file'}: ${i.message}`.slice(0, 200) : 'invalid' };
  }
  const v = r.data as { paper_id: string; arxiv_id?: string | null; source?: string | null; tags: Array<Record<string, unknown> & InTag> };
  const m = /^(arxiv|doi|doc):(.+)$/i.exec(v.paper_id);
  if (!m) return { ok: false, reason: 'paper_id: expected arxiv:<id>, doi:<doi> or doc:<id>' };
  const kind = m[1]!.toLowerCase();
  const arxivId = bareArxivId(v.arxiv_id) ?? (kind === 'arxiv' ? bareArxivId(m[2]) : null);
  const doi = kind === 'doi' ? bareDoi(m[2]) : null;
  const docId = kind === 'doc' ? m[2]!.trim().toLowerCase() : null;
  const tags: InTag[] = v.tags.map((t) => ({
    label: t.label,
    relevance: t.relevance,
    aspect: t.aspect,
    role: t.role,
    definition: t.definition ?? undefined,
    synonyms: t.synonyms ?? [],
    broader: t.broader ?? '',
    evidence: t.evidence ?? [],
  }));
  return { ok: true, file: { paperId: v.paper_id, arxivId, doi, docId, source: v.source ?? null, tags } };
}

/** File names an import reads from a folder: `*.json`, never `taxonomy*.json`. */
export const isAnnotationFileName = (name: string): boolean => /\.json$/i.test(name) && !/^taxonomy/i.test(name);
