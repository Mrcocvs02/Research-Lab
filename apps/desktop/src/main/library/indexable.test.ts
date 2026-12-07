import { describe, expect, it } from 'vitest';
import { documentRecordSchema, taxonomyFileSchema, type LibraryStore } from '@rl/core';
import { ANCESTOR_DECAY } from '@rl/ai/analysis';
import { buildIndexable, INDEX_ANCESTOR_DECAY, indexStamp, makeTaxonomyLookup } from './indexable.js';

const NOW = '2026-01-02T03:04:05.000Z';
const node = (id: string, over: Record<string, unknown> = {}) => ({ id, label: id.toUpperCase(), parents: [], aliases: [], implies: [], status: 'active', origin: 'user', ...over });
const rec = (tags: string[]) => documentRecordSchema.parse({ id: '0000000000000001', hash: 'a'.repeat(64), path: 'a.pdf', size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, tags });
const src = { notes: { listForDocument: async () => [] }, annotations: { get: async () => null } } as unknown as Pick<LibraryStore, 'notes' | 'annotations'>;

describe('index entry of a document', () => {
  it('keeps the direct tags apart from the implied ones', async () => {
    const lookup = makeTaxonomyLookup(taxonomyFileSchema.parse({ nodes: [node('nn', { implies: ['ml'] }), node('ml')] }));
    const doc = await buildIndexable(src, lookup, rec(['nn']));
    expect(doc.record.tags).toEqual(['nn', 'ml']);
    expect(doc.directTags).toEqual(['nn']);
  });

  it('shows the visible research groups as tags apart from the direct ones, and the stamp follows them (D-488)', async () => {
    const lookup = makeTaxonomyLookup(taxonomyFileSchema.parse({ nodes: [node('nn')] }));
    const r = { ...rec(['nn']), groups: ['Lab One', 'Lab Two'], groupsHidden: ['Lab Two'] };
    const doc = await buildIndexable(src, lookup, r);
    expect(doc.record.tags).toEqual(['nn', 'grp:Lab One']);
    expect(doc.directTags).toEqual(['nn']);
    expect(doc.tagTerms?.['grp:Lab One']).toEqual(['Lab One']);
    expect(lookup.tagLabel('grp:Lab One')).toBe('Lab One');
    expect(indexStamp({ ...r, groupsHidden: [] }, lookup)).not.toBe(indexStamp(r, lookup));
    expect(lookup.tagsOfRecord(rec(['nn']))).toEqual(['nn']);
  });

  it('the stamp changes with the taxonomy parts the document depends on, and only with those', () => {
    const base = [node('a'), node('b', { parents: ['a'] }), node('other')];
    const stamp = (nodes: unknown[], tags = ['b']) => {
      const l = makeTaxonomyLookup(taxonomyFileSchema.parse({ nodes }));
      return indexStamp(rec(tags), l);
    };
    const s = stamp(base);
    expect(stamp(base)).toBe(s);
    expect(stamp([node('a', { label: 'Renamed' }), ...base.slice(1)])).not.toBe(s); // an ancestor's words
    expect(stamp([base[0], node('b', { parents: ['a'], aliases: ['bee'] }), base[2]])).not.toBe(s);
    expect(stamp([base[0], base[1], node('other', { label: 'Changed' })])).toBe(s); // unrelated node
  });

  it('weighs each tag for the search: its relevance, merged ids, implied tags and ancestors with decay, and the stamp follows (D-584)', async () => {
    expect(INDEX_ANCESTOR_DECAY).toBe(ANCESTOR_DECAY);
    const nodes = [node('root'), node('mid', { parents: ['root'] }), node('leaf', { parents: ['mid'], implies: ['imp'], mergedFrom: ['old'] }), node('imp'), node('hand')];
    const lookup = makeTaxonomyLookup(taxonomyFileSchema.parse({ nodes }));
    const meta = (relevance: number) => ({ relevance, model: 'import', at: NOW });
    // The weight of `leaf` sits under the id merged into it; `hand` was set by hand (1.0) and is also an ancestor of nothing.
    const r = { ...rec(['leaf', 'hand']), tagOrigin: { leaf: 'import' as const }, tagMeta: { old: meta(0.8) } };
    const doc = await buildIndexable(src, lookup, r);
    expect(doc.tagWeights).toEqual({ leaf: 0.8, imp: 0.8, mid: 0.56, root: 0.392, hand: 1 });
    // A record without weights: every own tag 1.0, ancestors decayed.
    expect(lookup.weightsOf(rec(['mid']))).toEqual({ mid: 1, root: 0.7 });
    // The weights are part of the stamp (a merge of nodes changes them without touching the record).
    expect(indexStamp({ ...r, tagMeta: { old: meta(0.4) } }, lookup)).not.toBe(indexStamp(r, lookup));
  });
});
