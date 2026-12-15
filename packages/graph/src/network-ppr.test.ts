import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildNetwork, relatedPapers, type PprParams } from './network-ppr.js';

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
});
