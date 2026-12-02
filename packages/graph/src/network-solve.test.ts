import { describe, expect, it } from 'vitest';
import { connectedComponents, luFactor, luInverse, quantileSorted } from './network-solve.js';

describe('network solve', () => {
  it('inverts a small matrix that needs pivoting', () => {
    // A = [[0, 2, 1], [1, 1, 0], [3, 0, 1]], det -5, inverse = adjugate / det.
    const a = Float64Array.from([0, 2, 1, 1, 1, 0, 3, 0, 1]);
    const orig = Float64Array.from(a);
    const perm = luFactor(a, 3);
    const inv = new Float64Array(9);
    luInverse(a, perm, 3, inv, 2);
    const want = [1, -2, -1, -1, -3, 1, -3, 6, -2].map((x) => x / -5);
    for (let k = 0; k < 9; k++) expect(inv[k]).toBeCloseTo(want[k]!, 12);
    // A * inv = I.
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += orig[i * 3 + k]! * inv[k * 3 + j]!;
      expect(s).toBeCloseTo(i === j ? 1 : 0, 12);
    }
  });

  it('inverts a random diagonally dominant matrix across several blocks', () => {
    const n = 70;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const a = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) a[i * n + j] = i === j ? n : rnd() - 0.5;
    const orig = Float64Array.from(a);
    const inv = new Float64Array(n * n);
    const blocks: number[] = [];
    luInverse(a, luFactor(a, n), n, inv, 64, (done) => blocks.push(done));
    expect(blocks).toEqual([64, 70]);
    let err = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      let s = 0;
      for (let k = 0; k < n; k++) s += orig[i * n + k]! * inv[k * n + j]!;
      err = Math.max(err, Math.abs(s - (i === j ? 1 : 0)));
    }
    expect(err).toBeLessThan(1e-12);
  });

  it('rejects a singular matrix', () => {
    expect(() => luFactor(Float64Array.from([1, 2, 2, 4]), 2)).toThrow(/singular/);
  });

  it('labels connected components in order of the first node', () => {
    const { label, count } = connectedComponents(6, [[4, 1], [5], [2, 0], [0, 4]]);
    expect(count).toBe(3);
    expect([...label]).toEqual([0, 0, 0, 1, 0, 2]);
  });

  it('matches numpy linear quantiles', () => {
    const s = Float64Array.from([1, 2, 4, 8]);
    expect(quantileSorted(s, 0)).toBe(1);
    expect(quantileSorted(s, 1)).toBe(8);
    expect(quantileSorted(s, 0.5)).toBe(3);
    expect(quantileSorted(s, 0.9)).toBeCloseTo(6.8, 12);
    expect(quantileSorted(new Float64Array(0), 0.5)).toBe(0);
  });
});
