import { describe, expect, it } from 'vitest';
import { linksAt, stepOf, thresholdRange } from './threshold';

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
  it('tops where the network is still whole when that shows few links: the weakest edge of the maximum spanning forest', () => {
    // a-b 0.9, b-c 0.5, c-x 0.4 span the four papers; a-c 0.2 closes a cycle (not in the forest).
    const r = thresholdRange([L('a', 'b', 0.9), L('b', 'c', 0.5), L('a', 'c', 0.2), L('c', 'x', 0.4), L('p', 'q', 0.05)]);
    expect(r.spanning).toBeCloseTo(0.4);
    expect(r.share).toBe(1);
    expect(r.max).toBeCloseTo(0.4);
    expect(r.linked).toBe(4);
    expect(r.coverage.map((c) => c.links)).toEqual([3, 3, 3, 3]);
  });

  it('takes a smaller share of the papers when the whole network needs too many links', () => {
    // A clique of 40 papers on strong links (780 links) and one paper reachable only by a weak link: keeping it whole means
    // showing the 780 links down to 0.2, and so does 80% (the clique alone): the last share is used.
    const clique = [];
    for (let i = 0; i < 40; i++) for (let j = i + 1; j < 40; j++) clique.push(L(`n${i}`, `n${j}`, 0.9));
    const r = thresholdRange([...clique, L('n0', 'z', 0.2)]);
    expect(r.coverage[0]).toMatchObject({ share: 1, links: 781 });
    expect(r.coverage[0]!.t).toBeCloseTo(0.2);
    expect(r.share).toBe(0.8);
    expect(r.max).toBeCloseTo(0.9);
    // A chain: each share is reached at its own link, and 100% fits under 150 links.
    const chain = Array.from({ length: 19 }, (_, i) => L(`c${i}`, `c${i + 1}`, 0.95 - i * 0.04));
    const c = thresholdRange(chain);
    expect(c.coverage.map((x) => x.links)).toEqual([19, 18, 17, 15]);
    expect(c.share).toBe(1);
    expect(c.max).toBeCloseTo(0.23);
  });

  it('is the minimum when nothing is linked', () => {
    expect(thresholdRange([L('a', 'b', 0.05)])).toMatchObject({ min: 0.1, max: 0.1, linked: 0 });
  });
});

describe('stepOf', () => {
  it('steps by hundredths, by thousandths only on a narrow range', () => {
    expect(stepOf({ min: 0.1, max: 0.13 })).toBe(0.001);
    expect(stepOf({ min: 0.1, max: 0.4 })).toBe(0.01);
  });
});
