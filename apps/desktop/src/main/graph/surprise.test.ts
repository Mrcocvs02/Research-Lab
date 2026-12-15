import { describe, expect, it } from 'vitest';
import { knownPairs, novelPairs, pairKeyOf, workKeys } from './surprise.js';

const ids = ['d0', 'd1', 'd2', 'd3', 'd4'];
const base = (over: Partial<Parameters<typeof novelPairs>[1]> = {}) => ({
  known: new Set<string>(),
  authorsOf: (id: string) => [`Author ${id}`],
  clusterOf: (i: number) => i,
  idOf: (i: number) => ids[i] as string,
  termsOf: () => ['alpha', 'beta', 'gamma'],
  ...over,
});
const pair = (a: number, b: number, text = 0.5) => ({ a, b, text });

describe('novelPairs', () => {
  it('drops pairs already cited either way, linked, dismissed', () => {
    const known = knownPairs([{ docId: 'd0', others: ['d1'] }, { docId: 'd3', others: ['d2'] }], [{ a: 'd0', b: 'd4' }]);
    const out = novelPairs([pair(0, 1), pair(2, 3), pair(0, 4), pair(1, 2)], base({ known }));
    expect(out.map((p) => pairKeyOf(ids[p.a]!, ids[p.b]!))).toEqual(['d1|d2']);
  });
  it('drops shared authors and weak evidence, and says nothing when nothing passes', () => {
    expect(novelPairs([pair(0, 1)], base({ authorsOf: () => [' Same Author '] }))).toEqual([]);
    expect(novelPairs([pair(0, 1)], base({ termsOf: () => ['one'] }))).toEqual([]);
    expect(novelPairs([], base())).toEqual([]);
  });
  it('ranks pairs across clusters first', () => {
    const out = novelPairs([pair(0, 1, 0.6), pair(2, 3, 0.4)], base({ clusterOf: (i) => (i < 2 ? 0 : i) }));
    expect(out.map((p) => p.a)).toEqual([2, 0]);
  });
});

describe('copies of one paper (D-623)', () => {
  const recs: Record<string, { title?: string | null; doi?: string | null; arxivId?: string | null }> = {
    d0: { title: 'Zipping many-body quantum states', arxivId: '2401.01234v2' },
    d1: { title: 'Zipping  Many-Body Quantum States.' },
    d2: { title: 'Another paper', arxivId: 'arXiv:2401.01234' },
    d3: { title: 'A third one', doi: 'https://doi.org/10.1000/XYZ' },
    d4: { title: 'A fourth one', doi: '10.1000/xyz' },
  };
  const workOf = (id: string) => workKeys(recs[id]!);
  it('never pairs a document with a copy: same title, same arXiv id or same DOI', () => {
    expect(novelPairs([pair(0, 1), pair(0, 2), pair(3, 4)], base({ workOf }))).toEqual([]);
  });
  it('keeps pairs of different works', () => {
    expect(novelPairs([pair(1, 3), pair(2, 4)], base({ workOf })).map((p) => [p.a, p.b])).toEqual([
      [1, 3],
      [2, 4],
    ]);
  });
  it('keys a work by arXiv id, DOI and title; nothing for an empty record', () => {
    expect(workKeys({ arxivId: 'arXiv:2401.01234v3', doi: '10.48550/arXiv.2401.01234', title: 'T' })).toEqual(['arxiv:2401.01234', 'doi:10.48550/arxiv.2401.01234', 'title:t']);
    expect(workKeys({})).toEqual([]);
  });
});
