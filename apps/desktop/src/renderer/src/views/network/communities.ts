/**
 * Groups of the whole paper network (D-600, D-620): Louvain with a resolution (local moving, then aggregation, repeated) on the weighted edges,
 * deterministic (fixed order, ties to the lower group). Each group is named by the shared concepts that hold it together.
 */
export interface WEdge {
  a: string;
  b: string;
  w: number;
}

type Adj = Array<Map<number, number>>;

/** One local-moving phase: every node joins the neighbouring group with the best modularity gain, until nothing moves. */
function moveNodes(adj: Adj, k: Float64Array, m2: number, gamma: number): Int32Array {
  const n = adj.length;
  const comm = Int32Array.from({ length: n }, (_, i) => i);
  const tot = Float64Array.from(k);
  for (let pass = 0; pass < 100; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const ci = comm[i]!;
      const links = new Map<number, number>();
      for (const [j, w] of adj[i]!) if (j !== i) links.set(comm[j]!, (links.get(comm[j]!) ?? 0) + w);
      tot[ci]! -= k[i]!;
      const gain = (c: number): number => (links.get(c) ?? 0) - (gamma * tot[c]! * k[i]!) / m2;
      let best = ci;
      let bestGain = gain(ci);
      for (const c of [...links.keys()].sort((x, y) => x - y)) {
        const g = gain(c);
        if (g > bestGain + 1e-12) {
          best = c;
          bestGain = g;
        }
      }
      tot[best]! += k[i]!;
      if (best !== ci) {
        comm[i] = best;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return comm;
}

/** Group of each id (0 = the largest group; ties by first id). Ids without edges are groups of one. */
/**
 * `gamma` is the resolution: 1 is plain modularity, higher values give smaller, tighter groups (a pair of papers that share a
 * topic is not swallowed by a big neighbouring group). Nothing is assigned by hand: the groups come from the edges alone.
 */
export function communities(ids: readonly string[], edges: readonly WEdge[], gamma = 1): Map<string, number> {
  const order = [...new Set(ids)].sort();
  const at = new Map(order.map((id, i) => [id, i]));
  let adj: Adj = order.map(() => new Map());
  for (const e of edges) {
    const i = at.get(e.a);
    const j = at.get(e.b);
    if (i === undefined || j === undefined || i === j || !(e.w > 0)) continue;
    adj[i]!.set(j, (adj[i]!.get(j) ?? 0) + e.w);
    adj[j]!.set(i, (adj[j]!.get(i) ?? 0) + e.w);
  }
  const label = Int32Array.from({ length: order.length }, (_, i) => i);
  for (let level = 0; level < 20; level++) {
    const k = Float64Array.from(adj, (m) => [...m.values()].reduce((s, w) => s + w, 0));
    const m2 = k.reduce((s, x) => s + x, 0);
    if (m2 === 0) break;
    const comm = moveNodes(adj, k, m2, gamma);
    const renum = new Map<number, number>();
    for (const c of comm) if (!renum.has(c)) renum.set(c, renum.size);
    if (renum.size === adj.length) break;
    for (let i = 0; i < label.length; i++) label[i] = renum.get(comm[label[i]!]!)!;
    const next: Adj = Array.from({ length: renum.size }, () => new Map());
    adj.forEach((m, i) => {
      const ci = renum.get(comm[i]!)!;
      for (const [j, w] of m) {
        const cj = renum.get(comm[j]!)!;
        next[ci]!.set(cj, (next[ci]!.get(cj) ?? 0) + w);
      }
    });
    adj = next;
  }
  const members = new Map<number, number[]>();
  label.forEach((c, i) => (members.get(c) ?? members.set(c, []).get(c)!).push(i));
  const ranked = [...members.values()].sort((x, y) => y.length - x.length || x[0]! - y[0]!);
  const out = new Map<string, number>();
  ranked.forEach((m, g) => m.forEach((i) => out.set(order[i]!, g)));
  return out;
}

/** Values that say "nothing here" (empty, "No value", "N/A", "none", "-", …), in English and Italian. */
const PLACEHOLDERS = new Set(['', 'no value', 'no values', 'none', 'null', 'undefined', 'n/a', 'na', 'not applicable', 'unknown', 'unspecified', 'not specified', 'senza valore', 'nessun valore', 'nessuno', 'non specificato', '?']);

/** Whether a tag value or concept name is a placeholder: it never names a group or a block (D-622). */
export const isPlaceholderName = (name: string | null | undefined): boolean =>
  PLACEHOLDERS.has((name ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/^[\s([\-–—.]+|[\s)\]\-–—.]+$/g, ''));

/**
 * A group or block name without its placeholder parts ("A · No value" is "A"), or `fallback` when nothing is left. Names of two
 * concepts are joined by " · " (the families of the main process, `groupNames` here).
 */
export const nameWithout = (label: string, fallback: string): string => label.split(' · ').filter((x) => !isPlaceholderName(x)).join(' · ') || fallback;

export interface ReasonEdge {
  source: string;
  target: string;
  reasons: ReadonlyArray<{ name: string; anchor: boolean; relevance: readonly [number, number] }>;
}

/**
 * Names of each group: the concepts its inner edges share, weighted by the lower relevance (twice for an anchor), times how
 * rare the concept is among the groups (a concept in every group names none). At most `top` names, strongest first.
 */
export function groupNames(group: ReadonlyMap<string, number>, edges: readonly ReasonEdge[], top = 2): Map<number, string[]> {
  const score = new Map<number, Map<string, number>>();
  for (const e of edges) {
    const g = group.get(e.source);
    if (g === undefined || g !== group.get(e.target)) continue;
    const s = score.get(g) ?? score.set(g, new Map()).get(g)!;
    for (const r of e.reasons) if (!isPlaceholderName(r.name)) s.set(r.name, (s.get(r.name) ?? 0) + (r.anchor ? 2 : 1) * Math.min(r.relevance[0], r.relevance[1]));
  }
  const df = new Map<string, number>();
  for (const s of score.values()) for (const name of s.keys()) df.set(name, (df.get(name) ?? 0) + 1);
  const out = new Map<number, string[]>();
  for (const [g, s] of score) {
    const ranked = [...s].map(([name, v]) => [name, v * Math.log(1 + score.size / df.get(name)!)] as const).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    out.set(g, ranked.slice(0, top).map(([name]) => name));
  }
  return out;
}

/**
 * Stable group slots while the edges change (D-644): each new group of at least `minSize` papers takes the slot (colour) of the
 * previous group it shares the most papers with, greedily from the largest overlap; the others take the lowest free slots. Smaller
 * groups get slots past all of these. `prev` is paper id -> slot of the last picture (only papers of named groups count).
 */
export function stableSlots(prev: ReadonlyMap<string, number>, group: ReadonlyMap<string, number>, minSize: number): Map<string, number> {
  const members = new Map<number, string[]>();
  for (const [id, g] of group) (members.get(g) ?? members.set(g, []).get(g)!).push(id);
  const big = [...members].filter(([, m]) => m.length >= minSize).map(([g]) => g).sort((a, b) => a - b);
  const pairs: Array<{ g: number; slot: number; n: number }> = [];
  for (const g of big) {
    const count = new Map<number, number>();
    for (const id of members.get(g)!) {
      const s = prev.get(id);
      if (s !== undefined) count.set(s, (count.get(s) ?? 0) + 1);
    }
    for (const [slot, n] of count) pairs.push({ g, slot, n });
  }
  pairs.sort((x, y) => y.n - x.n || x.g - y.g || x.slot - y.slot);
  const slotOf = new Map<number, number>();
  const taken = new Set<number>();
  for (const p of pairs) if (!slotOf.has(p.g) && !taken.has(p.slot)) (slotOf.set(p.g, p.slot), taken.add(p.slot));
  let free = 0;
  for (const g of big) {
    if (slotOf.has(g)) continue;
    while (taken.has(free)) free++;
    slotOf.set(g, free);
    taken.add(free);
  }
  let next = Math.max(-1, ...taken) + 1;
  for (const g of [...members.keys()].sort((a, b) => a - b)) if (!slotOf.has(g)) slotOf.set(g, next++);
  return new Map([...group].map(([id, g]) => [id, slotOf.get(g)!]));
}
