/**
 * Evidence with the paper network v3 (design 4, "coexistence"): citations and links stay as they are, the textual `similar`
 * edges between two tagged papers give way to the `tags` edges of the network, and stay for the other pairs (an untagged
 * library keeps today's evidence). Pure.
 */
import type { EvidenceEdge, EvidenceKind } from './evidence.js';
import type { Network } from './network-ppr.js';

export type ComposedKind = EvidenceKind | 'tags';
export interface ComposedEdge extends Omit<EvidenceEdge, 'kinds'> {
  kinds: ComposedKind[];
  /** Set on a `tags` edge: true when the network calls it weak (shown only around the selected paper). */
  weak?: boolean;
  /** Set on a `tags` edge: the network's strength (drawn by thickness and dash, D-587). */
  strength?: 'strong' | 'moderate' | 'weak';
}

/** Papers need this many tags for the tag network to replace their textual similarity. */
export const MIN_TAGS_FOR_NETWORK = 3;

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
const round = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Composes the evidence edges with the network. `tagged` = papers with at least `MIN_TAGS_FOR_NETWORK` tags: a `similar`
 * edge between two of them is dropped (the network speaks for the pair); a `tags` edge counts its display weight.
 * Without network edges the base comes back unchanged.
 */
export function composeEvidence(base: readonly EvidenceEdge[], net: Pick<Network, 'edges'>, tagged: ReadonlySet<string>): ComposedEdge[] {
  if (net.edges.length === 0) return [...base];
  const out = new Map<string, ComposedEdge>();
  for (const e of base) {
    if (tagged.has(e.a) && tagged.has(e.b) && e.kinds.includes('similar')) {
      const kinds = e.kinds.filter((k) => k !== 'similar');
      if (kinds.length === 0) continue;
      out.set(pairKey(e.a, e.b), { a: e.a, b: e.b, e: Math.min(1, kinds.length), kinds });
    } else out.set(pairKey(e.a, e.b), { ...e, kinds: [...e.kinds] });
  }
  for (const t of net.edges) {
    const k = pairKey(t.source, t.target);
    const weak = t.strength === 'weak';
    const prev = out.get(k);
    if (prev) {
      prev.kinds.push('tags');
      prev.e = round(Math.min(1, prev.e + t.displayWeight));
      prev.weak = weak;
      prev.strength = t.strength;
    } else {
      const [a, b] = t.source < t.target ? [t.source, t.target] : [t.target, t.source];
      out.set(k, { a, b, e: t.displayWeight, kinds: ['tags'], weak, strength: t.strength });
    }
  }
  return [...out.values()];
}
