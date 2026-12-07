import { describe, expect, it } from 'vitest';
import { adjacency, bundleEdges, filterKinds, focusEdges, overviewEdges, selectEdges, weakOnly, type EvEdge } from './edges';

const e = (a: string, b: string, w: number, kinds: EvEdge['kinds'] = ['similar']): EvEdge => ({ a, b, e: kinds.includes('similar') && kinds.length === 1 ? w : 1, kinds, w });

describe('evidence edges of the Map', () => {
  const edges = [e('a', 'b', 0.9), e('a', 'c', 0.8), e('a', 'd', 0.7), e('a', 'f', 0.6), e('b', 'c', 0.5), e('a', 'g', 0.4), e('a', 'h', 0.3), e('x', 'y', 0.5, ['cites'])];

  it('draws at most 5 edges for the selected paper', () => {
    const picked = selectEdges('selected', adjacency(edges), ['a', null]);
    expect(picked).toHaveLength(5);
    expect(picked.every((p) => p.a === 'a' || p.b === 'a')).toBe(true);
    expect(selectEdges('none', adjacency(edges), ['a'])).toEqual([]);
  });

  it('keeps an edge in the strong mode only when it is among the first 2 of both ends', () => {
    const picked = selectEdges('strong', adjacency(edges), []);
    const degree = new Map<string, number>();
    for (const p of picked) for (const id of [p.a, p.b]) degree.set(id, (degree.get(id) ?? 0) + 1);
    expect(Math.max(...degree.values())).toBeLessThanOrEqual(2);
    expect(picked.map((p) => `${p.a}${p.b}`).sort()).toEqual(['ab', 'ac', 'bc', 'xy']);
  });

  it('drops an edge whose kinds are all off', () => {
    const out = filterKinds([e('a', 'b', 0.9), e('a', 'c', 1, ['cites', 'similar'])], { cites: false, linked: true, similar: false });
    expect(out).toEqual([]);
    expect(filterKinds([e('a', 'c', 1, ['cites', 'similar'])], { cites: true, linked: true, similar: false })[0]!.kinds).toEqual(['cites']);
  });

  it('bundles two or more pairs between the same blocks, leaves a lone pair alone', () => {
    const block: Record<string, number> = { a: 0, b: 0, c: 1, d: 1, f: 2 };
    const r = bundleEdges([e('a', 'c', 0.5), e('b', 'd', 0.5), e('a', 'f', 0.5), e('a', 'b', 0.5)], (id) => block[id] ?? -1);
    expect(r.bundles).toHaveLength(1);
    expect(r.bundles[0]!.pairs).toHaveLength(2);
    expect(r.single).toHaveLength(2);
  });

  const tag = (a: string, b: string, e: number, strength: 'strong' | 'moderate' | 'weak', kinds: EvEdge['kinds'] = ['tags']): EvEdge => ({ a, b, e, kinds, weak: strength === 'weak', strength });
  const key = (list: EvEdge[]) => list.map((p) => `${p.a}${p.b}`).sort();

  it('overview: drops a weak tags-only edge, keeps a weak citation, keeps the top-2 rule for the other edges', () => {
    const net = [tag('a', 'b', 0.9, 'strong'), tag('a', 'c', 0.6, 'moderate'), tag('a', 'd', 0.3, 'weak'), tag('a', 'f', 1, 'weak', ['cites', 'tags'])];
    const text = [e('x', 'y', 0.9), e('x', 'z', 0.8), e('x', 'w', 0.7), e('y', 'z', 0.6)];
    const picked = overviewEdges(adjacency([...net, ...text]));
    expect(key(picked)).toEqual(['ab', 'ac', 'af', 'xy', 'xz', 'yz']);
    expect(picked.some(weakOnly)).toBe(false);
    expect(weakOnly(net[3]!)).toBe(false);
  });

  it('focus: every tags edge of the paper in focus, weak included and without a cap; the top 5 for the others', () => {
    const net = Array.from({ length: 9 }, (_, i) => tag('a', `n${i}`, 0.2, i % 2 ? 'weak' : 'moderate'));
    const picked = focusEdges(adjacency([...edges, ...net]), ['a', null]);
    for (const n of net) expect(picked).toContain(n);
    expect(picked.filter((p) => !p.kinds.includes('tags'))).toHaveLength(5);
    // Without tags edges the focus is today's rule: the 5 strongest.
    expect(focusEdges(adjacency(edges), ['a'])).toEqual(selectEdges('selected', adjacency(edges), ['a']));
  });
});
