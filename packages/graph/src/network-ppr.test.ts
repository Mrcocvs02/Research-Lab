import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LINKS_PER_PAPER, MIN_LINK_WEIGHT, buildNetwork, relatedPapers, type PprParams } from './network-ppr.js';

interface FixtureEdge { source: string; target: string; score: number; strength: string; below_floor: boolean; reasons: string[] }
interface Fixture {
  papers: Record<string, Record<string, number>>;
  names: Record<string, string>;
  params: { K: number; null: number; anchor_rel: number; restart: number; anchor_df: number; relative: number; cap: number | null; shuffles: number; seed: number; max_reasons: number };
  floor: number;
  isolated: string[];
  edges: FixtureEdge[];
}

const fx = JSON.parse(readFileSync(new URL('../test-fixtures/network_v3_parity.json', import.meta.url), 'utf8')) as Fixture;
const params: PprParams = {
  K: fx.params.K, chanceEdges: fx.params.null, anchorRel: fx.params.anchor_rel, restart: fx.params.restart, anchorDf: fx.params.anchor_df,
  relative: fx.params.relative, cap: fx.params.cap, shuffles: fx.params.shuffles, seed: fx.params.seed, maxReasons: fx.params.max_reasons,
};
const pair = (e: { source: string; target: string }): string => `${e.source}|${e.target}`;

describe('paper network v3: parity with the reference', () => {
  it('gives the same edges, strengths, scores and reasons with the reference floor', () => {
    const net = buildNetwork({ papers: fx.papers, names: fx.names }, params, { floor: fx.floor });
    expect(net.edges.map(pair).sort()).toEqual(fx.edges.map(pair).sort());
    const mine = new Map(net.edges.map((e) => [pair(e), e]));
    for (const want of fx.edges) {
      const got = mine.get(pair(want))!;
      expect(got.strength, pair(want)).toBe(want.strength);
      expect(got.belowFloor, pair(want)).toBe(want.below_floor);
      expect(Math.abs(got.score - want.score) / want.score, pair(want)).toBeLessThanOrEqual(1e-6);
      expect(got.reasons.map((r) => r.conceptId), pair(want)).toEqual(want.reasons);
    }
    expect(net.isolated).toEqual(fx.isolated);
  });

  it('finds its own floor within 15% of the reference', () => {
    const net = buildNetwork({ papers: fx.papers, names: fx.names }, params);
    expect(Math.abs(net.floor - fx.floor) / fx.floor).toBeLessThanOrEqual(0.15);
  });

  it('is deterministic and lists the neighbours of a paper strongest first', () => {
    const a = buildNetwork({ papers: fx.papers, names: fx.names }, params);
    const b = buildNetwork({ papers: fx.papers, names: fx.names }, params);
    expect(a).toEqual(b);
    const id = a.edges[0]!.source;
    const rel = relatedPapers(a, id, 3);
    expect(rel.length).toBeGreaterThan(0);
    expect(rel.every((e) => e.source === id || e.target === id)).toBe(true);
    for (let k = 1; k < rel.length; k++) expect(rel[k - 1]!.score).toBeGreaterThanOrEqual(rel[k]!.score);
  });

  it('has no edges below two papers and isolates papers without shared concepts', () => {
    expect(buildNetwork({ papers: { a: { x: 1 } } })).toMatchObject({ edges: [], isolated: ['a'], floor: 0 });
    const net = buildNetwork({ papers: { a: { x: 1, y: 0.8 }, b: { x: 1, y: 0.6 }, c: { z: 1 }, d: { x: 0.2 } } }, {}, { floor: 0 });
    expect(net.isolated).toContain('c');
    expect(net.edges.some((e) => e.source === 'a' && e.target === 'b')).toBe(true);
  });

  it('weighs the pairs sharing a linking concept, whatever the anchor gate or K (D-640)', () => {
    const net = buildNetwork({ papers: fx.papers, names: fx.names }, params);
    expect(net.links.length).toBeGreaterThan(net.edges.length);
    // Weights are in units of the 90th percentile of the candidates, not capped (D-655): the best pairs stay apart above 1.
    expect(net.links[0]!.weight).toBeGreaterThan(1);
    expect(net.links.filter((l) => l.weight >= 1).length).toBeGreaterThan(1);
    expect(net.links.every((l) => l.weight >= MIN_LINK_WEIGHT && l.sharedConcepts > 0)).toBe(true);
    for (let k = 1; k < net.links.length; k++) expect(net.links[k - 1]!.weight).toBeGreaterThanOrEqual(net.links[k]!.weight);
    for (let k = 1; k < net.links.length; k++) expect(net.links[k - 1]!.score).toBeGreaterThanOrEqual(net.links[k]!.score);
    // Every curated edge above the cut is a link with the same score and reasons.
    const top = net.links[0]!.score / net.links[0]!.weight;
    const links = new Map(net.links.map((l) => [pair(l), l]));
    for (const e of net.edges.filter((x) => x.score >= MIN_LINK_WEIGHT * top * (1 + 1e-9))) expect(links.get(pair(e))).toMatchObject({ score: e.score, reasons: e.reasons });
    // No anchor needed: two papers sharing a minor concept (relevance 0.2, below anchorRel) are still a candidate.
    const small = buildNetwork({ papers: { a: { x: 1, y: 0.3 }, b: { x: 1 }, c: { y: 0.3, w: 1 }, d: { w: 1 }, e: { v: 1 } } }, {}, { floor: 0 });
    expect(small.links.map(pair)).toContain('a|c');
    expect(small.edges.map(pair)).not.toContain('a|c');
  });

  it('stops when aborted', () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(() => buildNetwork({ papers: fx.papers }, params, { signal: ctl.signal })).toThrow(/aborted/);
  });
});

describe('folder tags as concepts (D-645)', () => {
  it('two papers alone in a small folder get a strong link anchored on it; a folder holding more than anchorDf of the library is no anchor', () => {
    const papers: Record<string, Record<string, number>> = {};
    // 12 papers: `small` holds 2 (direct folder 1.0), `big` holds the other 10 (4 of them also share a concept); `root` is everyone's ancestor (0.4).
    for (let i = 0; i < 12; i++) papers[`p${i}`] = { root: 0.4, ...(i < 2 ? { small: 1 } : { big: 1 }), ...(i >= 2 && i < 6 ? { topic: 0.8 } : {}) };
    const net = buildNetwork({ papers, names: { small: 'a › small', big: 'a › big', root: 'a' } }, {}, { floor: 0 });
    const e = net.edges.find((x) => pair(x) === 'p0|p1')!;
    expect(e.strength).toBe('strong');
    expect(e.reasons[0]).toMatchObject({ conceptId: 'small', anchor: true });
    for (const x of net.edges) expect(x.reasons.some((r) => r.conceptId === 'big' && r.anchor)).toBe(false);
  });

  it('a concept in anchorAlways anchors whatever its share of the library (D-650)', () => {
    const papers: Record<string, Record<string, number>> = {};
    for (let i = 0; i < 12; i++) papers[`p${i}`] = { ...(i < 2 ? { small: 1 } : { big: 1 }) };
    const net = buildNetwork({ papers, anchorAlways: ['big', 'small'] }, {}, { floor: 0 });
    expect(net.edges.some((x) => x.reasons.some((r) => r.conceptId === 'big' && r.anchor))).toBe(true);
    for (const x of net.edges) expect(pair(x) === 'p0|p1' || (x.source !== 'p0' && x.source !== 'p1' && x.target !== 'p0' && x.target !== 'p1')).toBe(true);
  });

  it('a pair sharing only a folder above anchorDf is at most weak; a small folder alone may be strong (D-652)', () => {
    const papers: Record<string, Record<string, number>> = {};
    // `big` holds p2..p11 (10 of 12 > anchorDf); p2..p4 also share `topic`.
    const topic = (i: number): boolean => i >= 2 && i < 5;
    for (let i = 0; i < 12; i++) papers[`p${i}`] = { ...(i < 2 ? { small: 1 } : { big: 1 }), ...(topic(i) ? { topic: 0.8 } : { [`own${i}`]: 1 }) };
    const net = buildNetwork({ papers, anchorAlways: ['big', 'small'] }, {}, { floor: 0 });
    expect(net.edges.find((x) => pair(x) === 'p0|p1')!.strength).toBe('strong');
    const bigOnly = net.edges.filter((x) => x.source !== 'p0' && !(topic(Number(x.source.slice(1))) && topic(Number(x.target.slice(1)))));
    expect(bigOnly.length).toBeGreaterThan(0);
    for (const x of bigOnly) expect(x.strength, pair(x)).toBe('weak');
    expect(net.edges.some((x) => x.reasons.some((r) => r.conceptId === 'topic') && x.strength !== 'weak')).toBe(true);
  });
});

describe('links per paper (D-651)', () => {
  it('keeps only the best links of each paper (union over both ends) and every curated edge', () => {
    const papers: Record<string, Record<string, number>> = {};
    // 60 papers in 3 groups of 20 sharing a concept, all 60 sharing a broad one: every pair is a candidate.
    for (let i = 0; i < 60; i++) papers[`p${String(i).padStart(2, '0')}`] = { broad: 0.4, [`g${i % 3}`]: 1, [`s${i % 7}`]: 0.6 };
    papers.zz = { other: 1 };
    papers.zy = { other: 1 };
    const net = buildNetwork({ papers }, {}, { floor: 0 });
    const N = 62;
    expect(net.links.length).toBeLessThan(1770);
    // Each link is among the LINKS_PER_PAPER best of one end: the union has at most N x LINKS_PER_PAPER links.
    expect(net.links.length).toBeLessThanOrEqual(N * LINKS_PER_PAPER);
    const links = new Set(net.links.map(pair));
    for (const e of net.edges.filter((x) => x.score >= MIN_LINK_WEIGHT * (net.links[0]!.score / net.links[0]!.weight))) expect(links.has(pair(e))).toBe(true);
  });
});
