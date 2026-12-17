import { describe, expect, it } from 'vitest';
import type { DocumentRecord, TaxonomyFile } from '@rl/core';
import { networkInput } from './network-run.js';

const AT = '2026-01-01T00:00:00.000Z';
const node = (id: string, origin?: 'folder') => ({ id, label: id, parents: [], aliases: [], implies: [], status: 'active', createdAt: AT, ...(origin ? { origin } : {}) });
const tax = { nodes: [node('top', 'folder'), node('sub', 'folder'), node('c1'), node('c2'), node('c3')] } as unknown as TaxonomyFile;
const rec = (id: string, tags: string[], folders: Record<string, number>) =>
  ({ id, tags: [...tags, ...Object.keys(folders)], tagMeta: Object.fromEntries(Object.entries(folders).map(([k, r]) => [k, { relevance: r, model: 'folder', at: AT }])), ai: {} }) as unknown as DocumentRecord;

describe('networkInput and folder tags (D-651)', () => {
  it('keeps the own folder, drops the ancestor folders and the papers with folder tags only', async () => {
    const p = await networkInput({
      records: [rec('a', ['c1', 'c2', 'c3'], { top: 0.4, sub: 1 }), rec('b', ['c1'], { top: 1 }), rec('c', [], { top: 0.4, sub: 1 })],
      tax,
    });
    expect(p.input.papers.a).toEqual({ c1: 1, c2: 1, c3: 1, sub: 1 });
    expect(p.input.papers.b).toEqual({ c1: 1, top: 1 });
    expect(p.input.papers.c).toBeUndefined();
    expect(p.input.anchorAlways).toEqual(['sub', 'top']);
    expect([...p.tagged]).toEqual(['a']);
  });
});
