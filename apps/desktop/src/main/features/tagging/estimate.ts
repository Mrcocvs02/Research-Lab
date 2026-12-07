import { approxTokens, usdFor } from '@rl/ai';
import type { ModelConfig } from '@rl/core';

/**
 * Cost of a tagging v2 run (D-579): per paper, the input is the text sent (cached text exact, the others at the average of the cached
 * ones, else `AVG_PAPER_CHARS`) plus the fixed prompt and the candidates, plus the Agent SDK's own prompt billed on every call (D-576);
 * the output is about 130 tokens per expected tag (45) plus 500. Pure.
 */
export const EXPECTED_TAGS = 45;
export const OUT_TOKENS_PER_TAG = 130;
export const OUT_TOKENS_BASE = 500;
export const SDK_CALL_TOKENS = 20_000;
/** Characters of a paper whose text is not known yet (half the cap: a typical arXiv paper). */
export const AVG_PAPER_CHARS = 120_000;

export interface PaperEstimate {
  inputTokens: number;
  outputTokens: number;
  usd: number | null;
}

/** `textChars`: the size of each paper's text, null when unknown. `fixedChars`: system prompt, candidates and metadata of one call. */
export function estimateRun(models: readonly ModelConfig[], model: string, textChars: ReadonlyArray<number | null>, fixedChars: number, sdk: boolean): PaperEstimate & { exact: number } {
  const known = textChars.filter((c): c is number => c !== null);
  const avg = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : AVG_PAPER_CHARS;
  let inputTokens = 0;
  for (const c of textChars) inputTokens += approxTokens((c ?? avg) + fixedChars) + (sdk ? SDK_CALL_TOKENS : 0);
  const outputTokens = textChars.length * (OUT_TOKENS_PER_TAG * EXPECTED_TAGS + OUT_TOKENS_BASE);
  return { inputTokens, outputTokens, usd: usdFor(models, model, inputTokens, outputTokens), exact: known.length };
}
