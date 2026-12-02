import { describe, expect, it } from 'vitest';
import { documentRecordSchema } from './document.js';
import { arxivLinks, bareArxivId, RELEVANCE_SCALE, snapRelevance, tagMetaOf, tagWeightOf } from './tag-meta.js';
import { assertNotHaiku, defaultLibraryConfig, libraryConfigSchema, taggingModel } from '../settings.js';

const NOW = '2026-01-02T03:04:05.000Z';
const rec = (extra: Record<string, unknown> = {}) =>
  documentRecordSchema.parse({ id: '0000000000000001', hash: 'ab'.repeat(32), path: 'p/a.pdf', size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, ...extra });
const meta = (relevance: number, extra: Record<string, unknown> = {}) => ({ relevance, model: 'claude-sonnet-5-5', at: NOW, ...extra });
const scores = (value: Array<{ id: string; weight: number }>, status = 'accepted') => ({
  suggestedTagScores: { value, meta: { model: 'm', provider: 'mock', date: NOW, source: 'job:suggest' }, review: { status } },
});

describe('relevance scale', () => {
  it('snaps to the nearest step and clamps', () => {
    expect(RELEVANCE_SCALE).toEqual([0.2, 0.4, 0.6, 0.8, 1.0]);
    expect(snapRelevance(0.75)).toBe(0.8);
    expect(snapRelevance(0.5)).toBe(0.6);
    expect(snapRelevance(0.05)).toBe(0.2);
    expect(snapRelevance(3)).toBe(1);
    expect(snapRelevance(Number.NaN)).toBe(0.6);
  });

  it('builds arXiv links without prefix or version', () => {
    expect(bareArxivId('arXiv:2406.10195v3')).toBe('2406.10195');
    expect(arxivLinks('2406.10195v2')).toEqual({ abs: 'https://arxiv.org/abs/2406.10195', html: 'https://arxiv.org/html/2406.10195' });
  });
});

describe('document records', () => {
  it('read without tagMeta (backward compatible) and refuse a relevance out of range', () => {
    const r = rec({ tags: ['a'] });
    expect(r.tagMeta).toBeUndefined();
    expect(rec({ tags: ['a'], tagMeta: { a: meta(0.4, { aspect: 'methodology', role: 'method_used', evidence: { section: 'Intro', quote: 'We use it' } }) } }).tagMeta?.['a']?.relevance).toBe(0.4);
    expect(() => rec({ tagMeta: { a: meta(0.1) } })).toThrow();
    expect(() => rec({ tagMeta: { a: meta(0.6, { aspect: 'nope' }) } })).toThrow();
  });
});

describe('tagWeightOf', () => {
  it('gives 1.0 to a tag set by hand (no meta, no origin)', () => {
    expect(tagWeightOf(rec({ tags: ['a'] }), 'a')).toBe(1);
    expect(tagMetaOf(rec({ tags: ['a'] }), 'a')).toBeUndefined();
  });

  it('reads tagMeta first, only while the paper carries the tag', () => {
    const r = rec({ tags: ['a'], tagOrigin: { a: 'ai' }, tagMeta: { a: meta(0.4), b: meta(0.2) }, ai: scores([{ id: 'a', weight: 0.9 }]) });
    expect(tagWeightOf(r, 'a')).toBe(0.4);
    expect(tagMetaOf(r, 'a')?.relevance).toBe(0.4);
    // `b` is not a tag of the paper any more: its stale entry is not read.
    expect(tagWeightOf(r, 'b')).toBe(1);
  });

  it('resolves a merge of nodes at read time: the best of the tag and the ids merged into it', () => {
    const r = rec({ tags: ['survivor'], tagMeta: { old1: meta(0.6), old2: meta(0.8), survivor: meta(0.2) } });
    expect(tagWeightOf(r, 'survivor', ['old1', 'old2'])).toBe(0.8);
    expect(tagMetaOf(r, 'survivor', ['old1', 'old2'])?.relevance).toBe(0.8);
    expect(tagWeightOf(r, 'survivor')).toBe(0.2);
  });

  it('falls back to the accepted proposal score of an AI or imported tag, within [0.2, 1]', () => {
    expect(tagWeightOf(rec({ tags: ['a'], tagOrigin: { a: 'ai' }, ai: scores([{ id: 'a', weight: 0.5 }]) }), 'a')).toBe(0.5);
    expect(tagWeightOf(rec({ tags: ['a'], tagOrigin: { a: 'import' }, ai: scores([{ id: 'a', weight: 0.05 }], 'edited') }), 'a')).toBe(0.2);
    // Proposed (not accepted) scores, and tags by hand, do not count.
    expect(tagWeightOf(rec({ tags: ['a'], tagOrigin: { a: 'ai' }, ai: scores([{ id: 'a', weight: 0.5 }], 'proposed') }), 'a')).toBe(1);
    expect(tagWeightOf(rec({ tags: ['a'], ai: scores([{ id: 'a', weight: 0.5 }]) }), 'a')).toBe(1);
  });
});

describe('tagging models', () => {
  it('Sonnet by default, Opus for deep, never Haiku', () => {
    const cfg = defaultLibraryConfig();
    expect(cfg.ai.tagging).toMatchObject({ reasoning: 'medium', jobCapUsd: 2 });
    expect(taggingModel(cfg, 'default')).toMatch(/sonnet/);
    expect(taggingModel(cfg, 'deep')).toMatch(/opus/);
    expect(() => assertNotHaiku('claude-haiku-5-5')).toThrow(/Haiku/);
    const haiku = libraryConfigSchema.parse({ ai: { tagging: { model: 'claude-haiku-5-5' } } });
    expect(() => taggingModel(haiku, 'default')).toThrow(/Haiku/);
    const onlyHaiku = libraryConfigSchema.parse({ ai: { models: [{ id: 'claude-haiku-5-5', label: 'H' }], defaultModel: 'claude-haiku-5-5' } });
    expect(() => taggingModel(onlyHaiku, 'default')).toThrow();
  });
});
