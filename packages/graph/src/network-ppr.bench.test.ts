/** Heavy (RL_HEAVY_TESTS=1): paper network v3 on synthetic libraries with ~30 tags a paper (design 4: N=400 < 5 s, N=2000 < 60 s). */
import { describe, expect, it } from 'vitest';
import { buildNetwork, type NetworkInput } from './network-ppr.js';
import { makeRandom } from './random.js';

const SCALE = [0.2, 0.4, 0.6, 0.8, 1] as const;

/** Papers in topics: ~25 concepts of their topic (frequent ones more likely), ~5 field-wide concepts. */
function library(n: number, seed: number): NetworkInput {
  const rnd = makeRandom(seed);
  const topics = Math.max(8, Math.round(n / 25));
  const papers: NetworkInput['papers'] = {};
  for (let p = 0; p < n; p++) {
    const topic = Math.floor(rnd() * topics);
    const tags: Record<string, number> = {};
    while (Object.keys(tags).length < 25) tags[`t${topic}-${Math.floor(rnd() ** 2 * 120)}`] = SCALE[Math.floor(rnd() * 5)]!;
    while (Object.keys(tags).length < 30) tags[`g-${Math.floor(rnd() ** 3 * 300)}`] = SCALE[Math.floor(rnd() * 3)]!;
    papers[`paper-${p}`] = tags;
  }
  return { papers };
}

describe.skipIf(!process.env['RL_HEAVY_TESTS'])('paper network v3 benchmark', () => {
  for (const [n, limitMs] of [[400, 5_000], [2000, 60_000]] as const) {
    it(`builds the network of ${n} papers within ${limitMs / 1000} s`, () => {
      const input = library(n, n);
      let progress = 0;
      const t0 = performance.now();
      const net = buildNetwork(input, {}, { onProgress: () => { progress++; } });
      const ms = performance.now() - t0;
      console.log(`network v3 N=${n}: ${Math.round(ms)} ms, ${net.edges.length} edges, floor ${net.floor.toExponential(3)}, ${net.isolated.length} isolated`);
      expect(progress).toBeGreaterThan(0);
      expect(net.edges.length).toBeGreaterThan(n / 2);
      expect(ms).toBeLessThan(limitMs);
    }, 180_000);
  }
});
