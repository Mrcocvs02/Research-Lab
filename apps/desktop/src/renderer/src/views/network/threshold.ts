/**
 * The link threshold of the whole network (D-640, D-641): the candidate pairs carry a weight in [0, 1] (score / the library's best
 * score); the slider keeps those with weight >= t, from MIN up to the largest t at which the papers linked at MIN keep their
 * connected components (the weakest edge of the maximum spanning forest). When that range is degenerate (max < DEGENERATE), the top
 * is the largest t at which the biggest component still holds GIANT_SHARE of the papers linked at MIN.
 */
export interface WeightedLink {
  source: string;
  target: string;
  weight: number;
}

export const MIN = 0.1;
const DEGENERATE = 0.15;
const GIANT_SHARE = 0.8;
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
  /** Weakest edge of the maximum spanning forest of the MIN graph (components unchanged up to it). */
  spanning: number;
  /** Largest t whose biggest component holds GIANT_SHARE of the papers linked at MIN (0: none). */
  giant: number;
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
  let giant = 0;
  let biggest = at.size > 0 ? 1 : 0;
  for (const l of kept) {
    const a = find(at.get(l.source)!);
    const b = find(at.get(l.target)!);
    if (a === b) continue;
    // A forest edge: the last one taken is the weakest.
    spanning = l.weight;
    const [big, small] = size[a]! >= size[b]! ? [a, b] : [b, a];
    parent[small] = big;
    size[big]! += size[small]!;
    biggest = Math.max(biggest, size[big]!);
    if (giant === 0 && biggest >= GIANT_SHARE * at.size) giant = l.weight;
  }
  const top = spanning >= DEGENERATE || giant === 0 ? spanning : giant;
  return { min, max: Math.max(min, down(top)), spanning, giant, linked: at.size };
}

/** The slider position whose count of shown links (`count(t)`) is closest to `target`; ties to the higher threshold. */
export function thresholdFor(range: Pick<ThresholdRange, 'min' | 'max'>, count: (t: number) => number, target: number): number {
  let best = range.min;
  let gap = Infinity;
  const step = stepOf(range);
  for (let t = range.min; t <= range.max + 1e-9; t += step) {
    const d = Math.abs(count(t) - target);
    if (d <= gap) {
      gap = d;
      best = snap(t);
    }
  }
  return best;
}
