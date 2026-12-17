/**
 * The link threshold of the whole network (D-640, D-641, D-644, D-649, D-653): the candidate pairs carry a weight (1 = the 90th percentile); the slider
 * keeps those with weight >= t, from MIN up to a top. The top is the largest t at which the biggest component keeps a share of the
 * papers linked at MIN, for the largest share of COVERAGES whose top shows at most maxEdges(linked) links (the user cares about wrong
 * links more than about missing ones). When no share fits, the cap decides: the lowest t showing at most maxEdges(linked) links.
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
  /** The share the top was taken from; null when the cap on the links decided it. */
  share: number | null;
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
  const cap = maxEdges(at.size);
  const pick = coverage.find((c) => c.t > 0 && c.links <= cap);
  // The cap as a constraint (D-653): just above the weight of the first link beyond it, never above the best link.
  const beyond = kept[Math.floor(cap)];
  const capped = beyond ? Math.min((Math.floor(beyond.weight / GRAIN + 1e-9) + 1) * GRAIN, down(kept[0]!.weight)) : min;
  const top = pick ? pick.t : capped;
  return { min, max: Math.max(min, snap(top)), spanning, coverage, share: pick?.share ?? null, linked: at.size };
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The links that can be drawn (D-654): all with "Weak links" on; else only the curated edges the network calls moderate or strong
 * (a candidate pair the network did not keep is hidden, like a weak edge).
 */
export function drawableLinks<T extends WeightedLink>(links: readonly T[], curated: ReadonlyMap<string, { strength: string }>, showWeak: boolean): T[] {
  return links.filter((l) => showWeak || (curated.get(pairKey(l.source, l.target))?.strength ?? 'weak') !== 'weak');
}

/** The threshold kept as a share of the range (D-655): 1 is the top, whatever the library makes of the range. */
export const thresholdAt = (r: Pick<ThresholdRange, 'min' | 'max'>, share: number): number => r.min + Math.min(1, Math.max(0, share)) * (r.max - r.min);

/** The share of a slider value; the top is rarely on the step grid, so the last step reaches it. */
export const shareOf = (r: Pick<ThresholdRange, 'min' | 'max'>, value: number, step: number): number => (r.max - value < step / 2 ? 1 : (value - r.min) / (r.max - r.min));
