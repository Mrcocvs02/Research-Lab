/**
 * Paper network v3 (D-582, D-583): personalised PageRank over relevance-weighted concepts, a port of the reference
 * `network_ppr.py` line by line.
 *
 * 1. weight w(p, c) = relevance x idf(c), idf = ln((N+1)/(df+1)) when df >= 2, else 0 (a concept of one paper links nothing);
 * 2. random walk paper -> concept -> paper (never staying on the same paper) with restart; score(a, b) = sqrt(PPR_a(b) PPR_b(a));
 * 3. chance floor: the quantile 1 - chanceEdges/N of the scores of libraries where concept occurrences are shuffled among papers;
 * 4. anchor gate: an edge needs one shared concept central in both papers (relevance >= anchorRel) held by at most anchorDf of the library
 *    (or listed in `anchorAlways`, D-650);
 * 5. candidates are anchored pairs above the floor or within `relative` of the paper's best anchored neighbour; each paper
 *    endorses its top K, the edges are the union;
 * 6. strength from the worse of the two mutual ranks (strong: top 2, moderate: top K, else weak); at or below the floor at most weak,
 *    and at most weak when the pair shares only `anchorAlways` concepts held by more than anchorDf of the library (D-652);
 * 7. links (D-640, D-644, D-651, D-655): pairs sharing a concept with idf > 0, whatever the gate or K, with weight = score / the
 *    LINK_QUANTILE quantile of their scores (the best score below 10 candidates; above 1 for the best pairs), kept from MIN_LINK_WEIGHT up and only among the best
 *    LINKS_PER_PAPER of either paper (the threshold slider of the whole network filters them).
 *
 * Pure: no Electron, no files. The dense part (I - (1-restart) T)^-1 is solved per connected component of the concept graph.
 */
import { connectedComponents, luFactor, luInverse, quantileSorted } from './network-solve.js';
import { makeRandom, shuffledRange } from './random.js';
import { abortError } from './types.js';

export interface PprParams {
  /** Neighbours a paper endorses. */
  K: number;
  /** Expected chance edges per paper (python `null`). */
  chanceEdges: number;
  /** Relevance from which a tag is central to its paper. */
  anchorRel: number;
  /** Restart probability of the walk. */
  restart: number;
  /** An anchor is held by at most this share of the library. */
  anchorDf: number;
  /** A candidate below the floor is kept when within this factor of the paper's best anchored neighbour. */
  relative: number;
  /** Optional degree cap (best neighbour exempt); null = motivated hubs allowed. */
  cap: number | null;
  /** Shuffles for the floor (reduced for large libraries, see `shufflesFor`). */
  shuffles: number;
  seed: number;
  maxReasons: number;
}

export const PPR_DEFAULTS: PprParams = { K: 5, chanceEdges: 1, anchorRel: 0.6, restart: 0.5, anchorDf: 0.25, relative: 0.5, cap: null, shuffles: 3, seed: 0, maxReasons: 4 };
export const DISPLAY_WEIGHT = { strong: 0.9, moderate: 0.65, weak: 0.4 } as const;
export type NetworkStrength = keyof typeof DISPLAY_WEIGHT;
/** Lowest weight a link is kept at: the bottom of the threshold slider (D-640). */
export const MIN_LINK_WEIGHT = 0.1;
/** A link's weight is its score over this quantile of the candidate scores (D-644): one outlier pair does not squeeze the rest. Not capped
 * at 1 (D-655): the best pairs stay apart, so the slider can still thin them. */
export const LINK_QUANTILE = 0.9;
/** Each paper keeps its best this many candidate links (by score); the links are the union over both ends (D-651). */
export const LINKS_PER_PAPER = 20;

export interface NetworkInput {
  /** paper id -> concept id -> relevance in (0, 1]. */
  papers: Record<string, Record<string, number>>;
  /** concept id -> display name. */
  names?: Record<string, string>;
  /** Concepts that anchor whatever share of the library holds them (idf > 0 still needed): the user's own grouping, e.g. folders (D-650). */
  anchorAlways?: readonly string[];
}
export interface NetworkReason { conceptId: string; name: string; relevance: [number, number]; papersWithIt: number; anchor: boolean }
export interface NetworkEdge {
  source: string;
  target: string;
  score: number;
  strength: NetworkStrength;
  displayWeight: number;
  belowFloor: boolean;
  sharedConcepts: number;
  reasons: NetworkReason[];
}
/** A candidate pair (D-640): shares a concept with idf > 0; `weight` = score / LINK_QUANTILE quantile of the candidate scores (D-644, D-655). */
export interface NetworkLink { source: string; target: string; score: number; weight: number; sharedConcepts: number; reasons: NetworkReason[] }
export interface Network { edges: NetworkEdge[]; links: NetworkLink[]; isolated: string[]; floor: number; params: PprParams }
export interface NetworkOptions {
  /** Forces the chance floor (no shuffles). */
  floor?: number;
  signal?: AbortSignal;
  onProgress?: (p: { phase: string; done: number; total: number }) => void;
}

/** Code-point order, as python `sorted` (not `localeCompare`). */
const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Shuffles actually run: 3 up to 500 papers, 2 up to 1000, 1 beyond (one shuffle of 2000 papers already gives 2 million pairs). */
export function shufflesFor(n: number, wanted: number): number {
  return Math.min(wanted, n <= 500 ? 3 : n <= 1000 ? 2 : 1);
}

/** Sparse paper x concept matrix: per paper its concepts (ascending column) and relevances. */
interface Sparse { rows: Int32Array[]; vals: Float64Array[] }

function sparseOf(rows: Array<Map<number, number>>): Sparse {
  const outRows: Int32Array[] = [];
  const outVals: Float64Array[] = [];
  for (const m of rows) {
    const cols = Int32Array.from([...m.keys()].sort((a, b) => a - b));
    outRows.push(cols);
    outVals.push(Float64Array.from(cols, (c) => m.get(c)!));
  }
  return { rows: outRows, vals: outVals };
}

function idfOf(R: Sparse, n: number, nc: number): { idf: Float64Array; df: Int32Array } {
  const df = new Int32Array(nc);
  for (let i = 0; i < n; i++) {
    const cols = R.rows[i]!;
    const vals = R.vals[i]!;
    for (let k = 0; k < cols.length; k++) if (vals[k]! > 0) df[cols[k]!]!++;
  }
  const idf = new Float64Array(nc);
  for (let c = 0; c < nc; c++) idf[c] = df[c]! >= 2 ? Math.log((n + 1) / (df[c]! + 1)) : 0;
  return { idf, df };
}

interface Ctx { signal?: AbortSignal | undefined; onProgress?: NetworkOptions['onProgress']; phase: string }

/**
 * G = sqrt(Pi o Pi^T) with Pi = restart (I - (1-restart) T)^-1, zero diagonal, as a dense n x n Float64Array.
 * T is block diagonal over the components of papers sharing a concept with idf > 0: each block is inverted alone.
 */
function scores(R: Sparse, n: number, nc: number, restart: number, ctx: Ctx): Float64Array {
  const { idf } = idfOf(R, n, nc);
  // Holders of each linking concept with W = R idf; row sums of W (paper -> concept) and column sums (concept -> paper).
  const holders: number[][] = Array.from({ length: nc }, () => []);
  const wOf: number[][] = Array.from({ length: nc }, () => []);
  const rowSum = new Float64Array(n);
  const colSum = new Float64Array(nc);
  for (let i = 0; i < n; i++) {
    const cols = R.rows[i]!;
    const vals = R.vals[i]!;
    for (let k = 0; k < cols.length; k++) {
      const c = cols[k]!;
      const w = vals[k]! * idf[c]!;
      if (w === 0) continue;
      holders[c]!.push(i);
      wOf[c]!.push(w);
      rowSum[i] = rowSum[i]! + w;
      colSum[c] = colSum[c]! + w;
    }
  }
  const G = new Float64Array(n * n);
  const { label, count } = connectedComponents(n, holders.filter((h) => h.length >= 2));
  const members: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < n; i++) members[label[i]!]!.push(i);
  const local = new Int32Array(n);
  const conceptsOf: number[][] = Array.from({ length: count }, () => []);
  for (let c = 0; c < nc; c++) if (holders[c]!.length >= 2) conceptsOf[label[holders[c]![0]!]!]!.push(c);
  const totalWork = members.reduce((s, m) => s + (m.length >= 2 ? m.length : 0), 0);
  let doneWork = 0;
  for (let comp = 0; comp < count; comp++) {
    const mem = members[comp]!;
    const m = mem.length;
    if (m < 2) continue;
    if (ctx.signal?.aborted) throw abortError();
    for (let a = 0; a < m; a++) local[mem[a]!] = a;
    // T = Pp Pc without diagonal, row-normalised; then A = I - (1-restart) T.
    const A = new Float64Array(m * m);
    for (const c of conceptsOf[comp]!) {
      const h = holders[c]!;
      const w = wOf[c]!;
      const sc = Math.max(colSum[c]!, 1e-12);
      for (let x = 0; x < h.length; x++) {
        const i = h[x]!;
        const pi = w[x]! / Math.max(rowSum[i]!, 1e-12);
        const ri = local[i]! * m;
        for (let y = 0; y < h.length; y++) {
          if (y === x) continue;
          A[ri + local[h[y]!]!] = A[ri + local[h[y]!]!]! + pi * (w[y]! / sc);
        }
      }
    }
    const damp = 1 - restart;
    for (let a = 0; a < m; a++) {
      const ra = a * m;
      let s = 0;
      for (let b = 0; b < m; b++) s += A[ra + b]!;
      const f = -damp / Math.max(s, 1e-12);
      for (let b = 0; b < m; b++) A[ra + b] = A[ra + b]! * f;
      A[ra + a] = 1;
    }
    const perm = luFactor(A, m);
    const inv = new Float64Array(m * m);
    luInverse(A, perm, m, inv, 64, (done) => {
      if (ctx.signal?.aborted) throw abortError();
      ctx.onProgress?.({ phase: ctx.phase, done: doneWork + done, total: totalWork });
    });
    doneWork += m;
    for (let a = 0; a < m; a++) {
      const ga = mem[a]! * n;
      for (let b = a + 1; b < m; b++) {
        const v = Math.sqrt(Math.max(0, restart * inv[a * m + b]! * restart * inv[b * m + a]!));
        G[ga + mem[b]!] = v;
        G[mem[b]! * n + mem[a]!] = v;
      }
    }
  }
  return G;
}

/** Chance floor: quantile 1 - chanceEdges/N of the i<j scores of libraries where the concept columns of the occurrences are shuffled. */
function chanceFloor(R: Sparse, n: number, nc: number, p: PprParams, opts: NetworkOptions): number {
  const rowsOf: number[] = [];
  const colsOf: number[] = [];
  const valsOf: number[] = [];
  for (let i = 0; i < n; i++) {
    const cols = R.rows[i]!;
    const vals = R.vals[i]!;
    for (let k = 0; k < cols.length; k++) if (vals[k]! !== 0) { rowsOf.push(i); colsOf.push(cols[k]!); valsOf.push(vals[k]!); }
  }
  const rnd = makeRandom(p.seed);
  const runs = shufflesFor(n, p.shuffles);
  const pairs = (n * (n - 1)) / 2;
  const all = new Float64Array(pairs * runs);
  let at = 0;
  for (let s = 0; s < runs; s++) {
    const perm = shuffledRange(colsOf.length, rnd);
    const rows: Array<Map<number, number>> = Array.from({ length: n }, () => new Map());
    for (let k = 0; k < rowsOf.length; k++) {
      const row = rows[rowsOf[k]!]!;
      const c = colsOf[perm[k]!]!;
      row.set(c, Math.max(row.get(c) ?? 0, valsOf[k]!));
    }
    const G = scores(sparseOf(rows), n, nc, p.restart, { signal: opts.signal, onProgress: opts.onProgress, phase: `floor ${s + 1}/${runs}` });
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) all[at++] = G[i * n + j]!;
  }
  all.sort();
  const q = Math.min(Math.max(1 - p.chanceEdges / n, 0), 1);
  return quantileSorted(all, q);
}

/** The paper network of the library. `opts.floor` forces the chance floor (parity tests, cached floors). */
export function buildNetwork(input: NetworkInput, params: Partial<PprParams> = {}, opts: NetworkOptions = {}): Network {
  const p: PprParams = { ...PPR_DEFAULTS, ...params };
  const names = input.names ?? {};
  const ids = Object.keys(input.papers).sort(byCodePoint);
  const cidSet = new Set<string>();
  for (const id of ids) for (const c of Object.keys(input.papers[id]!)) cidSet.add(c);
  const cids = [...cidSet].sort(byCodePoint);
  const col = new Map(cids.map((c, k) => [c, k] as const));
  const N = ids.length;
  const nc = cids.length;
  if (N < 2) return { edges: [], links: [], isolated: ids, floor: 0, params: p };
  const rowMaps = ids.map((id) => {
    const m = new Map<number, number>();
    for (const [c, r] of Object.entries(input.papers[id]!)) {
      const k = col.get(c)!;
      m.set(k, Math.max(m.get(k) ?? 0, Math.min(Number(r), 1)));
    }
    return m;
  });
  const R = sparseOf(rowMaps);
  const Rget = (i: number, c: number): number => rowMaps[i]!.get(c) ?? 0;
  const { idf, df } = idfOf(R, N, nc);
  const G = scores(R, N, nc, p.restart, { signal: opts.signal, onProgress: opts.onProgress, phase: 'scores' });
  const floor = opts.floor ?? chanceFloor(R, N, nc, p, opts);
  if (opts.signal?.aborted) throw abortError();

  // Anchors: central concepts (relevance >= anchorRel, df <= max(2, anchorDf N), idf > 0); anchored pairs share one.
  const dfMax = Math.max(2, p.anchorDf * N);
  const always = new Set((input.anchorAlways ?? []).map((c) => col.get(c)).filter((k) => k !== undefined));
  const centralConcept = (c: number): boolean => (df[c]! <= dfMax || always.has(c)) && idf[c]! > 0;
  const isCentral = (i: number, c: number): boolean => Rget(i, c) >= p.anchorRel && centralConcept(c);
  const centralHolders: number[][] = Array.from({ length: nc }, () => []);
  for (let i = 0; i < N; i++) for (const [c, r] of rowMaps[i]!) if (r >= p.anchorRel && centralConcept(c)) centralHolders[c]!.push(i);
  const anch = new Uint8Array(N * N);
  for (const h of centralHolders) for (const i of h) for (const j of h) if (i !== j) anch[i * N + j] = 1;

  // Candidates: anchored, G > 0, and above the floor or within `relative` of the paper's best anchored neighbour.
  const Gc = new Float64Array(N * N);
  for (let i = 0; i < N; i++) {
    const ri = i * N;
    let best = 0;
    for (let j = 0; j < N; j++) if (anch[ri + j] && G[ri + j]! > best) best = G[ri + j]!;
    for (let j = 0; j < N; j++) {
      const g = G[ri + j]!;
      if (anch[ri + j] && g > 0 && (g > floor || g >= p.relative * best)) Gc[ri + j] = g;
    }
  }
  // Stable descending order of each row (numpy argsort(-Gc, kind="stable")): positives by value then index, zeros by index.
  const order: Int32Array[] = [];
  const npos = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const ri = i * N;
    const pos: number[] = [];
    for (let j = 0; j < N; j++) if (Gc[ri + j]! > 0) pos.push(j);
    pos.sort((a, b) => Gc[ri + b]! - Gc[ri + a]! || a - b);
    npos[i] = pos.length;
    order.push(Int32Array.from(pos));
  }
  const rank = (i: number, j: number): number => {
    const ri = i * N;
    if (Gc[ri + j]! > 0) return order[i]!.indexOf(j);
    let zeros = 0;
    for (let k = 0; k < j; k++) if (!(Gc[ri + k]! > 0)) zeros++;
    return npos[i]! + zeros;
  };

  const key = (i: number, j: number): number => (i < j ? i * N + j : j * N + i);
  const endorsed = new Set<number>();
  const keep = new Set<number>();
  for (let i = 0; i < N; i++) {
    const o = order[i]!;
    for (let k = 0; k < Math.min(p.K, o.length); k++) endorsed.add(key(i, o[k]!));
    if (o.length > 0) keep.add(key(i, o[0]!));
  }
  const byScore = (a: number, b: number): number => G[b]! - G[a]! || a - b;
  const deg = new Int32Array(N);
  for (const e of keep) { deg[Math.floor(e / N)]!++; deg[e % N]!++; }
  for (const e of [...endorsed].filter((e) => !keep.has(e)).sort(byScore)) {
    const i = Math.floor(e / N);
    const j = e % N;
    if (p.cap === null || (deg[i]! < p.cap && deg[j]! < p.cap)) { keep.add(e); deg[i]!++; deg[j]!++; }
  }

  const stemOf = (name: string): Set<string> => new Set(name.toLowerCase().split(/\s+/).filter(Boolean).map((w) => Array.from(w).slice(0, 6).join('')));
  const sameSet = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
  /** The shared linking concepts of a pair and the reasons shown for it. */
  const explain = (i: number, j: number): { shared: number; reasons: NetworkReason[] } => {
    const shared: number[] = [];
    for (const c of R.rows[i]!) if (Rget(i, c) > 0 && Rget(j, c) > 0 && idf[c]! > 0) shared.push(c);
    const both = (c: number): boolean => isCentral(i, c) && isCentral(j, c);
    const ranked = shared
      .map((c, at) => ({ c, at, anchor: both(c), w: Math.min(Rget(i, c), Rget(j, c)) * idf[c]! }))
      .sort((x, y) => Number(!x.anchor) - Number(!y.anchor) || y.w - x.w || x.at - y.at);
    const reasons: NetworkReason[] = [];
    const stems: Array<Set<string>> = [];
    for (const r of ranked) {
      if (!r.anchor && df[r.c]! > dfMax) continue; // names the field, not the link
      const cid = cids[r.c]!;
      const name = names[cid] ?? cid;
      const stem = stemOf(name);
      if (stems.some((s) => sameSet(s, stem))) continue;
      stems.push(stem);
      reasons.push({ conceptId: cid, name, relevance: [Rget(i, r.c), Rget(j, r.c)], papersWithIt: df[r.c]!, anchor: r.anchor });
      if (reasons.length === p.maxReasons) break;
    }
    return { shared: shared.length, reasons };
  };
  /**
   * A pair whose only shared linking concepts are `anchorAlways` ones held by more than anchorDf of the library (D-652): a big folder
   * anchors, but without a shared content concept the edge is at most weak. A small folder alone may still be strong.
   */
  const bigFolderOnly = (i: number, j: number): boolean => {
    if (always.size === 0) return false;
    for (const c of R.rows[i]!) {
      if (!(Rget(j, c) > 0 && idf[c]! > 0)) continue;
      if (!always.has(c) || (df[c]! <= dfMax && isCentral(i, c) && isCentral(j, c))) return false;
    }
    return true;
  };
  const edges: NetworkEdge[] = [];
  for (const e of [...keep].sort(byScore)) {
    const i = Math.floor(e / N);
    const j = e % N;
    const g = G[e]!;
    const m = Math.max(rank(i, j), rank(j, i));
    let strength: NetworkStrength = m < 2 ? 'strong' : m < p.K ? 'moderate' : 'weak';
    if (g <= floor || bigFolderOnly(i, j)) strength = 'weak';
    const { shared, reasons } = explain(i, j);
    edges.push({ source: ids[i]!, target: ids[j]!, score: g, strength, displayWeight: DISPLAY_WEIGHT[strength], belowFloor: g <= floor, sharedConcepts: shared, reasons });
  }
  // Links (D-640, D-644, D-651): pairs sharing a concept with idf > 0, weighted by a high quantile of their scores. Each paper keeps
  // its best LINKS_PER_PAPER partners and the links are the union over both ends (plus the curated edges), so they grow about
  // linearly with the library.
  const holders: number[][] = Array.from({ length: nc }, () => []);
  for (let i = 0; i < N; i++) for (const c of R.rows[i]!) if (idf[c]! > 0 && Rget(i, c) > 0) holders[c]!.push(i);
  const all: number[] = [];
  const pairs = new Set<number>();
  const seen = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    const ri = i * N;
    const mine: number[] = [];
    // ponytail: O(sum of df^2) over the concepts; a sparse holder index if libraries grow past ~5000 papers.
    for (const c of R.rows[i]!) {
      for (const j of holders[c]!) {
        if (j === i || seen[j] === i) continue;
        seen[j] = i;
        mine.push(j);
        if (j > i) all.push(G[ri + j]!);
      }
    }
    mine.sort((a, b) => G[ri + b]! - G[ri + a]! || a - b);
    for (let k = 0; k < Math.min(LINKS_PER_PAPER, mine.length); k++) pairs.add(key(i, mine[k]!));
  }
  // The curated edges are links whatever their rank, so the slider never drops one for the cap.
  for (const e of keep) pairs.add(e);
  const cand = Float64Array.from(all).sort();
  const top = cand.length >= 10 ? quantileSorted(cand, LINK_QUANTILE) : (cand[cand.length - 1] ?? 0);
  const links: NetworkLink[] = [];
  for (const e of [...pairs].filter((e) => top > 0 && G[e]! >= MIN_LINK_WEIGHT * top).sort(byScore)) {
    const i = Math.floor(e / N);
    const j = e % N;
    const { shared, reasons } = explain(i, j);
    links.push({ source: ids[i]!, target: ids[j]!, score: G[e]!, weight: G[e]! / top, sharedConcepts: shared, reasons });
  }
  const linked = new Set<string>();
  for (const e of edges) { linked.add(e.source); linked.add(e.target); }
  return { edges, links, isolated: ids.filter((x) => !linked.has(x)), floor, params: p };
}

/** Neighbours of one paper in the network, strongest first. */
export function relatedPapers(net: Network, paperId: string, limit = 10): NetworkEdge[] {
  return net.edges.filter((e) => e.source === paperId || e.target === paperId).sort((a, b) => b.score - a.score).slice(0, limit);
}
