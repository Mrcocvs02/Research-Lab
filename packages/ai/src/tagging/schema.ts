import { z } from 'zod';
import { TAG_ASPECTS, TAG_ROLES } from '@rl/core';

/**
 * The structured answer of a tagging v2 call: `{ summary, tags: [...] }`. Built on first use (no zod work when the module is only
 * imported). An answer out of this schema is refused as a whole (nothing written); a tag is never dropped for a low relevance.
 */
export interface TaggingRawTag {
  label: string;
  aspect: (typeof TAG_ASPECTS)[number];
  definition: string;
  synonyms: string[];
  /** Label of a broader tag of the SAME list, or ''. */
  broader: string;
  relevance: number;
  role: (typeof TAG_ROLES)[number];
  evidence: Array<{ section: string; quote: string }>;
}
export interface TaggingRaw {
  summary: string;
  tags: TaggingRawTag[];
}

let cached: z.ZodType<TaggingRaw> | null = null;

export function taggingOutputSchema(): z.ZodType<TaggingRaw> {
  cached ??= z.object({
    summary: z.string(),
    tags: z.array(
      z.object({
        label: z.string(),
        aspect: z.enum(TAG_ASPECTS),
        definition: z.string(),
        synonyms: z.array(z.string()),
        broader: z.string(),
        relevance: z.number(),
        role: z.enum(TAG_ROLES),
        evidence: z.array(z.object({ section: z.string(), quote: z.string() })),
      }),
    ),
  });
  return cached;
}
