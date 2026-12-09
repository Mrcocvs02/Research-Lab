import { describe, expect, it } from 'vitest';
import { communities, groupNames } from './communities';

const clique = (p: string, n: number, w = 1) => {
  const out: Array<{ a: string; b: string; w: number }> = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.push({ a: `${p}${i}`, b: `${p}${j}`, w });
  return out;
};

describe('communities', () => {
  it('finds two cliques joined by one weak bridge, the larger first, and leaves a loner alone', () => {
    const edges = [...clique('a', 5), ...clique('b', 4), { a: 'a0', b: 'b0', w: 0.1 }];
    const ids = [...edges.flatMap((e) => [e.a, e.b]), 'z'];
    const g = communities(ids, edges);
    expect(new Set(['a0', 'a1', 'a2', 'a3', 'a4'].map((x) => g.get(x)))).toEqual(new Set([0]));
    expect(new Set(['b0', 'b1', 'b2', 'b3'].map((x) => g.get(x)))).toEqual(new Set([1]));
    expect(g.get('z')).toBe(2);
  });

  it('is deterministic whatever the input order', () => {
    const edges = [...clique('a', 4), ...clique('b', 4), { a: 'a1', b: 'b2', w: 0.2 }, { a: 'a3', b: 'b0', w: 0.2 }];
    const ids = edges.flatMap((e) => [e.a, e.b]);
    const one = communities(ids, edges);
    const two = communities([...ids].reverse(), [...edges].reverse());
    expect([...two].sort()).toEqual([...one].sort());
  });

  it('puts a paper in the group it has the most direct weight to, not where its partner went', () => {
    // q is tied strongly to p only; p leans on group A, q leans (in total) on group B.
    const edges = [...clique('a', 4), ...clique('b', 4), { a: 'p', b: 'q', w: 1 }, { a: 'p', b: 'a0', w: 0.6 }, { a: 'p', b: 'a1', w: 0.6 }, { a: 'p', b: 'a2', w: 0.6 }, { a: 'q', b: 'b0', w: 0.6 }, { a: 'q', b: 'b1', w: 0.25 }, { a: 'q', b: 'b2', w: 0.25 }];
    const g = communities(edges.flatMap((e) => [e.a, e.b]), edges);
    expect(g.get('p')).toBe(g.get('a0'));
    expect(g.get('q')).toBe(g.get('b0'));
  });

  it('copes with no edges', () => {
    expect([...communities(['x', 'y'], []).values()].sort()).toEqual([0, 1]);
  });
});

describe('groupNames', () => {
  it('names a group by its distinctive shared concepts, anchors first', () => {
    const g = new Map([
      ['a', 0],
      ['b', 0],
      ['c', 1],
      ['d', 1],
    ]);
    const r = (name: string, anchor: boolean, rel = 0.8) => ({ name, anchor, relevance: [rel, rel] as const });
    const names = groupNames(g, [
      { source: 'a', target: 'b', reasons: [r('Ising model', true), r('Monte Carlo', false), r('physics', false)] },
      { source: 'c', target: 'd', reasons: [r('compression', true), r('physics', false)] },
      { source: 'a', target: 'c', reasons: [r('bridge', true)] },
    ]);
    expect(names.get(0)).toEqual(['Ising model', 'Monte Carlo']);
    expect(names.get(1)).toEqual(['compression', 'physics']);
  });
});
