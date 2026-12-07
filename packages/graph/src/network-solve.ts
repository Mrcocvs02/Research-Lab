/**
 * Dense linear algebra for the paper network (D-583): LU with partial pivoting in a Float64Array, the inverse in blocks of columns,
 * connected components and a numpy-style quantile. Pure, no allocation inside the hot loops.
 */

/** Pivots below this magnitude make the matrix singular. */
const SINGULAR = 1e-300;

/**
 * In-place LU of the n x n row-major matrix `a` with partial pivoting: L (unit diagonal) below, U on and above the diagonal.
 * Returns `perm`, where row i of the factored matrix is row perm[i] of the original. Throws on a singular matrix.
 */
export function luFactor(a: Float64Array, n: number): Int32Array {
  const perm = new Int32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(a[k * n + k]!);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i * n + k]!);
      if (v > best) { best = v; p = i; }
    }
    if (best < SINGULAR) throw new Error('singular matrix');
    if (p !== k) {
      const ro = p * n;
      const rk = k * n;
      for (let j = 0; j < n; j++) { const t = a[rk + j]!; a[rk + j] = a[ro + j]!; a[ro + j] = t; }
      const t = perm[k]!; perm[k] = perm[p]!; perm[p] = t;
    }
    const rk = k * n;
    const inv = 1 / a[rk + k]!;
    for (let i = k + 1; i < n; i++) {
      const ri = i * n;
      const l = a[ri + k]! * inv;
      a[ri + k] = l;
      if (l === 0) continue;
      for (let j = k + 1; j < n; j++) a[ri + j] = a[ri + j]! - l * a[rk + j]!;
    }
  }
  return perm;
}

/**
 * Inverse of the matrix factored by `luFactor`, written into `out` (n x n, row-major), by blocks of `block` columns of the identity.
 * `onBlock(done, total)` runs after every block (progress and cancellation).
 */
export function luInverse(lu: Float64Array, perm: Int32Array, n: number, out: Float64Array, block = 64, onBlock?: (done: number, total: number) => void): void {
  const x = new Float64Array(n * block);
  const inv = new Int32Array(n); // inv[perm[i]] = i: row of the factored system that holds identity row r
  for (let i = 0; i < n; i++) inv[perm[i]!] = i;
  for (let j0 = 0; j0 < n; j0 += block) {
    const b = Math.min(block, n - j0);
    x.fill(0, 0, n * b);
    // P * e_j: column j of the identity lands in the row i with perm[i] = j.
    for (let c = 0; c < b; c++) x[inv[j0 + c]! * b + c] = 1;
    // Forward: L y = P e.
    for (let i = 1; i < n; i++) {
      const xi = i * b;
      const li = i * n;
      for (let k = 0; k < i; k++) {
        const l = lu[li + k]!;
        if (l === 0) continue;
        const xk = k * b;
        for (let c = 0; c < b; c++) x[xi + c] = x[xi + c]! - l * x[xk + c]!;
      }
    }
    // Backward: U z = y.
    for (let i = n - 1; i >= 0; i--) {
      const xi = i * b;
      const ui = i * n;
      for (let k = i + 1; k < n; k++) {
        const u = lu[ui + k]!;
        if (u === 0) continue;
        const xk = k * b;
        for (let c = 0; c < b; c++) x[xi + c] = x[xi + c]! - u * x[xk + c]!;
      }
      const d = 1 / lu[ui + i]!;
      for (let c = 0; c < b; c++) x[xi + c] = x[xi + c]! * d;
    }
    for (let i = 0; i < n; i++) for (let c = 0; c < b; c++) out[i * n + j0 + c] = x[i * b + c]!;
    onBlock?.(Math.min(j0 + b, n), n);
  }
}

/** Connected components by union-find: `groups` lists sets of nodes that are all connected. Returns the label (0..k-1, in order of first node) of each node, and k. */
export function connectedComponents(n: number, groups: Iterable<ArrayLike<number>>): { label: Int32Array; count: number } {
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; }
    return x;
  };
  for (const g of groups) {
    if (g.length < 2) continue;
    for (let i = 1; i < g.length; i++) {
      const r = find(g[0]!);
      const s = find(g[i]!);
      if (r !== s) parent[Math.max(r, s)] = Math.min(r, s); // the smaller index is the root: labels follow the first node
    }
  }
  const label = new Int32Array(n).fill(-1);
  let count = 0;
  const of = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (of[r] === -1) of[r] = count++;
    label[i] = of[r]!;
  }
  return { label, count };
}

/** numpy.quantile (linear interpolation) of an ascending array. */
export function quantileSorted(sorted: Float64Array, q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const at = q * (n - 1);
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, n - 1);
  const t = at - lo;
  const a = sorted[lo]!;
  const b = sorted[hi]!;
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}
