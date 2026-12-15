import { describe, expect, it } from 'vitest';
import { linksAt, stepOf, thresholdFor, thresholdRange } from './threshold';

const L = (source: string, target: string, weight: number) => ({ source, target, weight });

describe('linksAt', () => {
  it('keeps the links at or above the threshold, at the slider grain', () => {
    const links = [L('a', 'b', 1), L('b', 'c', 0.3), L('c', 'd', 0.2999999999), L('d', 'e', 0.29)];
    expect(linksAt(links, 0.3).map((l) => l.target)).toEqual(['b', 'c', 'd']);
    expect(linksAt(links, 0.1)).toHaveLength(4);
    expect(linksAt(links, 1)).toHaveLength(1);
  });
});

describe('thresholdRange', () => {
  it('tops at the weakest edge of the maximum spanning forest: two components stay two', () => {
    // Component 1: a-b 0.9, b-c 0.5, a-c 0.2 (cycle: 0.2 is not in the forest). Component 2: x-y 0.4.
    const r = thresholdRange([L('a', 'b', 0.9), L('b', 'c', 0.5), L('a', 'c', 0.2), L('x', 'y', 0.4), L('p', 'q', 0.05)]);
    expect(r.spanning).toBeCloseTo(0.4);
    expect(r.max).toBeCloseTo(0.4);
    expect(r.linked).toBe(5);
    // At the top the same components hold; one step above, x-y falls apart.
    const comps = (t: number) => new Set(linksAt([L('a', 'b', 0.9), L('b', 'c', 0.5), L('x', 'y', 0.4)], t).flatMap((l) => [l.source, l.target])).size;
    expect(comps(r.max)).toBe(5);
    expect(comps(r.max + 0.01)).toBe(3);
  });

  it('falls back to the giant component when the forest range is degenerate', () => {
    // A chain of 10 strong links plus one weak pendant (0.12): spanning = 0.12 < 0.15.
    const chain = Array.from({ length: 9 }, (_, i) => L(`n${i}`, `n${i + 1}`, 0.9 - i * 0.05));
    const r = thresholdRange([...chain, L('n9', 'z', 0.12)]);
    expect(r.spanning).toBeCloseTo(0.12);
    // 11 papers linked: 80% is 8.8, so 9 papers in one piece, reached by the 8th chain link (0.9 - 7 x 0.05 = 0.55).
    expect(r.giant).toBeCloseTo(0.55);
    expect(r.max).toBeCloseTo(0.55);
  });

  it('is the minimum when nothing is linked', () => {
    expect(thresholdRange([L('a', 'b', 0.05)])).toMatchObject({ min: 0.1, max: 0.1, linked: 0 });
  });
});

describe('thresholdFor', () => {
  it('picks the position whose link count is closest to the target, the higher one on ties', () => {
    const links = [L('a', 'b', 0.8), L('b', 'c', 0.6), L('c', 'd', 0.4), L('d', 'e', 0.2)];
    const count = (t: number) => linksAt(links, t).length;
    expect(thresholdFor({ min: 0.1, max: 0.8 }, count, 2)).toBeCloseTo(0.6);
    expect(thresholdFor({ min: 0.1, max: 0.8 }, count, 10)).toBeCloseTo(0.2);
    expect(thresholdFor({ min: 0.1, max: 0.5 }, count, 1)).toBeCloseTo(0.5);
  });

  it('steps by thousandths on a narrow range', () => {
    expect(stepOf({ min: 0.1, max: 0.13 })).toBe(0.001);
    expect(stepOf({ min: 0.1, max: 0.4 })).toBe(0.01);
    const links = [L('a', 'b', 0.125), L('b', 'c', 0.112), L('c', 'd', 0.105)];
    expect(thresholdFor({ min: 0.1, max: 0.13 }, (t) => linksAt(links, t).length, 2)).toBeCloseTo(0.112);
  });
});
