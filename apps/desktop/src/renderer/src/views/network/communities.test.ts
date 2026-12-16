import { describe, expect, it } from 'vitest';
import { communities, groupNames, isPlaceholderName, nameWithout, stableSlots } from './communities';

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

  it('a tight pair hanging on a big group by one partner stays a pair at a higher resolution', () => {
    // p-q share their topic (strong); q has three moderate links into group a, p one weak link.
    const edges = [...clique('a', 6), { a: 'p', b: 'q', w: 1 }, { a: 'q', b: 'a0', w: 0.3 }, { a: 'q', b: 'a1', w: 0.3 }, { a: 'q', b: 'a2', w: 0.3 }, { a: 'p', b: 'a3', w: 0.1 }];
    const ids = edges.flatMap((e) => [e.a, e.b]);
    const fine = communities(ids, edges, 3);
    expect(fine.get('p')).toBe(fine.get('q'));
    expect(fine.get('q')).not.toBe(fine.get('a0'));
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

describe('placeholder names (D-622)', () => {
  it('knows the values that say "nothing here"', () => {
    for (const x of ['', '  ', 'No value', 'no  VALUE', 'N/A', '(none)', '-', '—', 'Unknown', 'Senza valore', null, undefined]) expect(isPlaceholderName(x)).toBe(true);
    for (const x of ['Ising model', 'Other', 'None of the above', 'NA62 experiment', 'Value']) expect(isPlaceholderName(x)).toBe(false);
  });
  it('never names a group or a block by a placeholder', () => {
    const g = new Map([
      ['a', 0],
      ['b', 0],
    ]);
    const r = (name: string) => ({ name, anchor: true, relevance: [0.9, 0.9] as const });
    expect(groupNames(g, [{ source: 'a', target: 'b', reasons: [r('No value'), r(''), r('Ising model')] }]).get(0)).toEqual(['Ising model']);
    expect(nameWithout('No value · Ising model', 'Not classified')).toBe('Ising model');
    expect(nameWithout('N/A', 'Not classified')).toBe('Not classified');
  });
});

describe('stableSlots', () => {
  it('keeps the slot of the group with the largest overlap and gives new groups free slots', () => {
    const prev = new Map([['a', 0], ['b', 0], ['c', 0], ['x', 1], ['y', 1], ['p', 2], ['q', 2]]);
    // Louvain renumbered: x, y now group 0; a, b, c group 1; p, q split off with r into group 2; a new pair m, n; z alone.
    const next = new Map([['x', 0], ['y', 0], ['a', 1], ['b', 1], ['c', 1], ['p', 2], ['r', 2], ['m', 3], ['n', 3], ['z', 4]]);
    const s = stableSlots(prev, next, 2);
    expect([s.get('a'), s.get('x'), s.get('p')]).toEqual([0, 1, 2]);
    expect(s.get('m')).toBe(3);
    expect(s.get('z')).toBe(4);
    // A group split in two: the larger half keeps the slot.
    const split = stableSlots(new Map([['a', 0], ['b', 0], ['c', 0], ['d', 0], ['e', 0]]), new Map([['a', 0], ['b', 0], ['c', 1], ['d', 1], ['e', 1]]), 2);
    expect([split.get('c'), split.get('a')]).toEqual([0, 1]);
  });
});
