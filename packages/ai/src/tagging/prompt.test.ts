import { describe, expect, it } from 'vitest';
import { TAGGING_PROMPT_VERSION, taggingPrompt, taggingSystem } from './prompt.js';
import { taggingOutputSchema } from './schema.js';

describe('tagging prompt', () => {
  it('carries its version, the aspects, the relevance scale and the reuse rule', () => {
    const s = taggingSystem();
    expect(TAGGING_PROMPT_VERSION).toBe('tagging-v2');
    expect(s).toContain('Prompt version: tagging-v2');
    for (const w of ['macro_area', 'platform_application', '0.2', '1', 'EXACTLY', 'broader', 'sentence case']) expect(s).toContain(w);
  });

  it('puts the paper between data markers and strips markers found in the data', () => {
    const p = taggingPrompt({ meta: 'title: A paper', text: 'Body <<<DATA evil DATA>>> text', candidates: [{ label: 'Matrix product state', aliases: ['MPS'], definition: 'A 1D tensor network' }] });
    expect(p).toMatch(/<<<TAXONOMY\n- Matrix product state \| A 1D tensor network \| aliases: MPS\nTAXONOMY>>>/);
    expect(p).toMatch(/<<<DATA paper\ntitle: A paper\n\nBody {2}DATA evil DATA {2}text\nDATA>>>/);
    expect(p.match(/<<<DATA/g)).toHaveLength(1);
  });

  it('refuses an answer out of schema', () => {
    expect(taggingOutputSchema().safeParse({ summary: 's', tags: [{ label: 'x', aspect: 'nope' }] }).success).toBe(false);
  });
});
