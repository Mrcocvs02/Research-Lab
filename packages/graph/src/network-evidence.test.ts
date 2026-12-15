import { describe, expect, it } from 'vitest';
import type { EvidenceEdge } from './evidence.js';
import { composeEvidence } from './network-evidence.js';
import { DISPLAY_WEIGHT, PPR_DEFAULTS, type Network, type NetworkEdge } from './network-ppr.js';

const tagEdge = (source: string, target: string, strength: NetworkEdge['strength']): NetworkEdge =>
  ({ source, target, score: 0.1, strength, displayWeight: DISPLAY_WEIGHT[strength], belowFloor: false, sharedConcepts: 2, reasons: [] });
const net = (edges: NetworkEdge[]): Network => ({ edges, links: [], isolated: [], floor: 0.05, params: PPR_DEFAULTS });

const base: EvidenceEdge[] = [
  { a: 'p1', b: 'p2', e: 0.4, kinds: ['similar'], w: 0.4 },
  { a: 'p1', b: 'p3', e: 1, kinds: ['cites', 'similar'], w: 0.3 },
  { a: 'p2', b: 'p4', e: 0.5, kinds: ['similar'], w: 0.5 },
  { a: 'p3', b: 'p4', e: 1, kinds: ['linked'] },
];

describe('composeEvidence', () => {
  it('leaves the evidence unchanged without tag edges', () => {
    expect(composeEvidence(base, net([]), new Set(['p1', 'p2', 'p3', 'p4']))).toEqual(base);
  });

  it('replaces textual similarity between tagged papers and keeps it for the others', () => {
    const tagged = new Set(['p1', 'p2', 'p3']);
    const out = composeEvidence(base, net([tagEdge('p1', 'p2', 'strong'), tagEdge('p2', 'p3', 'weak')]), tagged);
    const by = new Map(out.map((e) => [`${e.a}|${e.b}`, e]));
    expect(by.get('p1|p2')).toMatchObject({ kinds: ['tags'], e: 0.9, weak: false, strength: 'strong' });
    expect(by.get('p1|p3')).toEqual({ a: 'p1', b: 'p3', e: 1, kinds: ['cites'] });
    expect(by.get('p2|p4')).toEqual(base[2]);
    expect(by.get('p3|p4')).toEqual(base[3]);
    expect(by.get('p2|p3')).toMatchObject({ kinds: ['tags'], e: 0.4, weak: true, strength: 'weak' });
  });

  it('adds the tag weight to an explicit edge', () => {
    const out = composeEvidence(base, net([tagEdge('p3', 'p4', 'moderate')]), new Set(['p3', 'p4']));
    expect(out.find((e) => e.a === 'p3' && e.b === 'p4')).toMatchObject({ kinds: ['linked', 'tags'], e: 1, weak: false, strength: 'moderate' });
  });
});
