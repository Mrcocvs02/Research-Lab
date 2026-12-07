import { z } from 'zod';
import { documentIdSchema, itemIdSchema } from '../../common.js';
import { RELEVANCE_SCALE } from '../../model/tag-meta.js';
import { defineChannels, defineEvents } from '../registry.js';

/**
 * Tagging v2 (D-577..D-581): full-text tagging from the arXiv HTML (PDF text as fallback) with Sonnet, Opus for one paper on request
 * ("deepen"), never Haiku; and the import of annotation files. Responses are plain interfaces (`z.custom`, built by main, D-501).
 */
export interface TaggingEstimate {
  model: string;
  /** Papers that would be sent, and those refused (folder not enabled, missing, unknown). */
  toSend: number;
  refused: Array<{ docId: string; reason: string }>;
  /** Papers that already have a full-text tagging (`tagging`), left out unless `regenerate` (never for `deep`). */
  skipped: number;
  approxInputTokens: number;
  approxOutputTokens: number;
  /** Null when the model has no price hint. */
  estimatedUsd: number | null;
  /** The per-run cap (`ai.tagging.jobCapUsd`), the monthly cap (null: none) and what this month already spent. */
  jobCapUsd: number;
  capUsd: number | null;
  monthUsd: number;
  /** The run would be refused with AI_BUDGET_EXCEEDED. */
  overCap: boolean;
  /** Papers whose text size is known (cached HTML or PDF text); the others count at the average. */
  exact: number;
}

export const taggingProgressSchema = z.object({
  runId: z.string(),
  state: z.enum(['running', 'done', 'cancelled', 'failed']),
  deep: z.boolean(),
  model: z.string(),
  done: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  usd: z.number(),
  currentDocId: z.string().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});
export type TaggingProgress = z.infer<typeof taggingProgressSchema>;

export interface AnnotationImportCounts {
  files: number;
  /** Files that are not annotation files (unreadable or out of schema), with the reason. */
  invalid: Array<{ file: string; reason: string }>;
  matched: number;
  /** Files whose paper is not in the library, or matches more than one record: never guessed. */
  unmatched: Array<{ file: string; paperId: string; reason: 'none' | 'ambiguous' }>;
  /** Tags that become new taxonomy nodes, tags that reuse an existing node, tags the paper already carries. */
  newTags: number;
  reusedTags: number;
  alreadyPresent: number;
  nodesToCreate: number;
}
export interface AnnotationImportResult extends AnnotationImportCounts {
  /** The one undoable change (null when nothing changed: a second import of the same files). */
  changeId: string | null;
  documentsChanged: number;
  createdNodeIds: string[];
}

const docIds = z.array(documentIdSchema).min(1).max(5000);
/** Annotation folders or files picked through the native dialog (`resource-folder` / `resource-file` approvals). */
const paths = z.array(z.string().min(1).max(4096)).min(1).max(500);

export const taggingEvents = defineEvents('tagging', { progress: taggingProgressSchema });

export const taggingChannels = defineChannels('tagging', {
  /** What a run would send and cost (spends and sends nothing); `deep`: the Opus model, one paper only. */
  estimate: { request: z.object({ docIds, deep: z.boolean().optional(), regenerate: z.boolean().optional() }), response: z.custom<TaggingEstimate>() },
  /**
   * Starts a run with the default (Sonnet) model after the user's confirmation; AI_BUDGET_EXCEEDED above the job or monthly cap.
   * Papers already tagged from the full text are skipped unless `regenerate`.
   */
  start: { request: z.object({ docIds, confirmed: z.boolean(), regenerate: z.boolean().optional() }), response: z.custom<{ runId: string }>() },
  /** Stops a run after the paper in progress: what is already written stays. */
  cancel: { request: z.object({ runId: z.string().min(1).max(64) }), response: z.object({ ok: z.boolean() }) },
  /** "Deepen with Opus": the same pipeline on ONE paper with the deep model; its proposals replace the pending ones. */
  deepen: { request: z.object({ docId: documentIdSchema, confirmed: z.boolean() }), response: z.custom<{ runId: string }>() },
  /** Counts of an annotation import (papers matched or not, tags new/reused/already there, nodes to create); writes nothing. */
  importPreview: { request: z.object({ paths }), response: z.custom<AnnotationImportCounts>() },
  /** Imports the annotation files as ONE undoable change; a second import of the same files changes nothing. */
  import: { request: z.object({ paths }), response: z.custom<AnnotationImportResult>() },
  /**
   * The weight of one direct tag of a paper set by hand (D-591): one of the 5 steps, written as `model: 'user'` from the best
   * detail of the tag; the keys of the ids merged into it go. ONE undoable change; `tagOrigin` stays.
   */
  setWeight: {
    request: z.object({ docId: documentIdSchema, tagId: itemIdSchema, relevance: z.number().refine((v) => (RELEVANCE_SCALE as readonly number[]).includes(v)) }),
    response: z.object({ changeId: z.string() }),
  },
});
