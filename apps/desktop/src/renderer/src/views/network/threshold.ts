/**
 * The link threshold of the whole network (D-640, D-641, D-644, D-645): the candidate pairs carry a weight in [0, 1]; the slider
 * keeps those with weight >= t, from MIN up to a top where the network still holds together: the largest t at which the biggest
 * component keeps a share of the papers linked at MIN. The share is the largest of COVERAGES whose top still shows at most
 * maxEdges(linked) links (the user cares about wrong links more than about missing ones); else the last share.
 */
export interface WeightedLink {
  source: string;
  target: string;
  weight: number;
}

export const MIN = 0.1;
/** Shares of the papers linked at MIN the biggest component must keep at the top of the slider, the first that fits wins. */
export const COVERAGES = [1, 0.95, 0.9, 0.8] as const;
/** Most links shown at the top: 150, or 2.5 per linked paper in a larger library. */
const maxEdges = (linked: number): number => Math.max(150, 2.5 * linked);
/** Weights are compared at this grain (three decimals), so a slider value never hides a link it shows. */
const GRAIN = 0.001;
const snap = (x: number): number => Math.round(x / GRAIN) * GRAIN;
const down = (x: number): number => Math.floor(x / GRAIN + 1e-9) * GRAIN;
/** Slider step: hundredths, thousandths on a narrow range (a library whose best pair stands far above the rest). */
export const stepOf = (r: Pick<ThresholdRange, 'min' | 'max'>): number => (r.max - r.min >= 0.1 ? 0.01 : GRAIN);

/** The links kept at threshold `t`. */
export function linksAt<T extends WeightedLink>(links: readonly T[], t: number): T[] {
  const cut = snap(t) - 1e-9;
  return links.filter((l) => l.weight >= cut);
}

export interface ThresholdRange {
  min: number;
  max: number;
  /** Weakest edge of the maximum spanning forest of the MIN graph: above it the network starts to split. */
  spanning: number;
  /** Per share of COVERAGES: the largest t keeping it (0: never) and the links shown there. */
  coverage: Array<{ share: number; t: number; links: number }>;
  /** The share the top was taken from. */
  share: number;
  /** Papers linked at MIN. */
  linked: number;
}

/** Slider range for `links` (Kruskal from the strongest link down, union-find). */
export function thresholdRange(links: readonly WeightedLink[], min = MIN): ThresholdRange {
  const kept = linksAt(links, min).sort((a, b) => b.weight - a.weight);
  const at = new Map<string, number>();
  for (const l of kept) for (const id of [l.source, l.target]) if (!at.has(id)) at.set(id, at.size);
  const parent = Int32Array.from({ length: at.size }, (_, i) => i);
  const size = new Int32Array(at.size).fill(1);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  let spanning = min;
  const reached = COVERAGES.map(() => 0);
  for (const l of kept) {
    const a = find(at.get(l.source)!);
    const b = find(at.get(l.target)!);
    if (a === b) continue;
    // A forest edge: the last one taken is the weakest.
    spanning = l.weight;
    const [big, small] = size[a]! >= size[b]! ? [a, b] : [b, a];
    parent[small] = big;
    size[big]! += size[small]!;
    COVERAGES.forEach((c, k) => {
      if (reached[k] === 0 && size[big]! >= c * at.size - 1e-9) reached[k] = l.weight;
    });
  }
  const coverage = COVERAGES.map((share, k) => ({ share, t: down(reached[k]!), links: reached[k]! > 0 ? linksAt(kept, down(reached[k]!)).length : 0 }));
  const pick = coverage.find((c) => c.t > 0 && c.links <= maxEdges(at.size)) ?? coverage[coverage.length - 1]!;
  const top = pick.t > 0 ? pick.t : down(spanning);
  return { min, max: Math.max(min, top), spanning, coverage, share: pick.share, linked: at.size };
}
