import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AppError, tagWeightOf, type PaperNetworkMode, type PaperNetworkResult } from '@rl/core';
import { atomicWriteFile } from '@rl/core/node';
import { MIN_TAGS_FOR_NETWORK, PPR_DEFAULTS, type Network, type NetworkInput } from '@rl/graph';
import type { MainServices } from '../ipc/handlers/services.js';
import type { LibraryRuntime } from '../library/library-runtime.js';
import type { NetworkProgress } from './engine.js';
import { graphPaths } from './paths.js';
import { engineOf } from './service.js';
import { keywordTagIds, loadView, scopeIds, type LibraryView } from './view.js';

/**
 * The paper network v3 of the active library (D-582, D-583), loaded on first use as its own chunk. Built over the whole library
 * from the weighted tags in the graph worker, kept in memory and in the local app data (never synced) under a hash of the weighted
 * tags: the same tags give the network back without any computation.
 */
type Scope = { folder?: string | undefined; projectId?: string | undefined; tagId?: string | undefined } | undefined;

/** A new value when the network or its input change meaning: older cache files are then ignored. */
const CACHE_VERSION = 3;
/** Largest cache file read (about 1 KB per edge; 2000 papers give some 10,000 edges). */
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
/** `auto` uses the network when at least this share of the papers in view have `MIN_TAGS_FOR_NETWORK` tags. */
export const AUTO_TAGGED_SHARE = 0.7;
const PROGRESS_GAP_MS = 250;

export interface PreparedNetwork {
  input: NetworkInput & { names: Record<string, string> };
  /** SHA-256 of the weighted tags of every paper and of the parameters. */
  key: string;
  /** Papers with at least `MIN_TAGS_FOR_NETWORK` tags in the network (folder tags not counted). */
  tagged: Set<string>;
  /** The folder tags (D-645): a concept like any other, named "same folder" in the reasons. */
  folders: Set<string>;
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Input of the network (design 4, "Alimentazione"): per paper its own taxonomy tags (not the keywords family, not deprecated nodes;
 * group tags are not nodes) with their weight, no closure over the ancestors; names are the labels. Papers without such a tag are
 * left out: they would only change the library size the idf and the floor are read from. The paper's own folder tag (D-645, 1.0) is a
 * concept like the others, but it does not count for `tagged` nor keep a paper in; ancestor folders (0.4) stay out (D-651).
 */
export async function networkInput(view: Pick<LibraryView, 'records' | 'tax'>): Promise<PreparedNetwork> {
  const nodes = new Map((view.tax?.nodes ?? []).map((n) => [n.id, n]));
  const keywords = keywordTagIds(view.tax);
  const papers: Record<string, Record<string, number>> = {};
  const names: Record<string, string> = {};
  const tagged = new Set<string>();
  const folders = new Set<string>();
  for (const [i, rec] of view.records.entries()) {
    // A breath for the event loop now and then: 2000 papers of 30 tags take a few hundred ms on a slow machine.
    if (i % 250 === 249) await new Promise((r) => setImmediate(r));
    const tags: Record<string, number> = {};
    let count = 0;
    for (const id of rec.tags) {
      const n = nodes.get(id);
      if (!n || n.status === 'deprecated' || keywords.has(id) || tags[id] !== undefined) continue;
      const w = tagWeightOf(rec, id, n.mergedFrom);
      // Only the paper's own folder (relevance 1): an ancestor folder (0.4) would link nearly every pair of the library (D-651).
      if (n.origin === 'folder' && w < 1) continue;
      tags[id] = w;
      names[id] = n.label;
      if (n.origin === 'folder') folders.add(id);
      else count++;
    }
    // Folder tags alone say nothing about the content: such a paper stays out, as before D-645 (D-651).
    if (count === 0) continue;
    papers[rec.id] = tags;
    if (count >= MIN_TAGS_FOR_NETWORK) tagged.add(rec.id);
  }
  // A folder is the user's own grouping: it anchors a link whatever its size (D-650).
  const anchorAlways = [...folders].sort(byCodePoint);
  const h = createHash('sha256').update(JSON.stringify([CACHE_VERSION, PPR_DEFAULTS, anchorAlways]));
  for (const id of Object.keys(papers).sort(byCodePoint)) {
    const tags = papers[id] as Record<string, number>;
    h.update(JSON.stringify([id, Object.keys(tags).sort(byCodePoint).map((t) => [t, tags[t]])]));
  }
  return { input: { papers, names, anchorAlways }, key: h.digest('hex'), tagged, folders };
}

const prepared = new WeakMap<object, Promise<PreparedNetwork>>();
/** The input of a view, computed once per view (a view is rebuilt when a document or the taxonomy changes). */
function preparedOf(view: LibraryView): Promise<PreparedNetwork> {
  let p = prepared.get(view);
  if (!p) prepared.set(view, (p = networkInput(view)));
  return p;
}

/** `tags` or `text` for the papers in view: `auto` asks that 70 % of them have 3 tags or more. */
export function resolveMode(setting: PaperNetworkMode, tagged: ReadonlySet<string>, ids: readonly string[]): 'tags' | 'text' {
  if (setting !== 'auto') return setting;
  if (ids.length === 0) return 'text';
  let n = 0;
  for (const id of ids) if (tagged.has(id)) n++;
  return n / ids.length >= AUTO_TAGGED_SHARE ? 'tags' : 'text';
}

interface State {
  mem: { key: string; net: Network } | null;
  running: { key: string; controller: AbortController; promise: Promise<Network> } | null;
}
const states = new WeakMap<object, State>();
const stateOf = (rt: LibraryRuntime): State => {
  let st = states.get(rt);
  if (!st) states.set(rt, (st = { mem: null, running: null }));
  return st;
};
const cacheFile = (s: MainServices, rt: LibraryRuntime): string => path.join(graphPaths(s.localDataDir, rt.libraryId).dir, 'network.json');

async function readCache(file: string): Promise<{ key: string; net: Network } | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_CACHE_BYTES) return null;
    const raw = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown; key?: unknown; net?: Partial<Network> };
    if (raw.version !== CACHE_VERSION || typeof raw.key !== 'string' || !Array.isArray(raw.net?.edges) || !Array.isArray(raw.net?.links) || !Array.isArray(raw.net?.isolated)) return null;
    return { key: raw.key, net: raw.net as Network };
  } catch {
    return null;
  }
}

/** The network for `p` from memory, else from the cache file; null when neither has it (nothing is computed). */
async function storedNetwork(s: MainServices, rt: LibraryRuntime, p: PreparedNetwork): Promise<Network | null> {
  const st = stateOf(rt);
  if (st.mem?.key === p.key) return st.mem.net;
  const disk = await readCache(cacheFile(s, rt));
  if (disk?.key !== p.key) return null;
  st.mem = disk;
  return disk.net;
}

/** The network for `p`: from memory, else from the cache file, else computed in the worker (one computation per library at a time). */
async function networkOf(s: MainServices, rt: LibraryRuntime, p: PreparedNetwork): Promise<{ net: Network; cached: boolean }> {
  const st = stateOf(rt);
  const stored = await storedNetwork(s, rt, p);
  if (stored) return { net: stored, cached: true };
  const file = cacheFile(s, rt);
  let run = st.running;
  if (run?.key !== p.key) {
    // The tags changed while an older network was being computed: that one is of no use any more.
    run?.controller.abort();
    const controller = new AbortController();
    let last = 0;
    const onProgress = (e: NetworkProgress) => {
      const now = Date.now();
      if (e.done < e.total && now - last < PROGRESS_GAP_MS) return;
      last = now;
      s.emit('graph:networkProgress', { phase: e.phase.slice(0, 40), done: Math.max(0, Math.round(e.done)), total: Math.max(0, Math.round(e.total)) });
    };
    const mine: NonNullable<State['running']> = {
      key: p.key,
      controller,
      promise: engineOf(s)
        .network({ input: p.input }, { signal: controller.signal, onProgress })
        .then(async (net) => {
          st.mem = { key: p.key, net };
          const text = JSON.stringify({ version: CACHE_VERSION, key: p.key, net });
          // A file never read back is not written (D-651).
          if (text.length <= MAX_CACHE_BYTES) await atomicWriteFile(file, text).catch((e: unknown) => s.log.warn('the paper network could not be cached', { error: e }));
          return net;
        })
        .finally(() => {
          if (st.running === mine) st.running = null;
        }),
    };
    mine.promise.catch(() => {});
    st.running = run = mine;
  }
  try {
    return { net: await run.promise, cached: false };
  } catch (e) {
    if (run.controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) throw new AppError('CANCELLED', 'Cancelled');
    throw e;
  }
}

/** `graph:networkCancel`: stops the computation in progress, if any. */
export async function cancelNetwork(s: MainServices): Promise<{ cancelled: boolean }> {
  const run = stateOf(await s.runtime.require()).running;
  run?.controller.abort();
  return { cancelled: run !== null };
}

export interface ScopedNetwork {
  result: PaperNetworkResult;
  tagged: Set<string>;
}

/**
 * The network restricted to a scope, with the mode the evidence of that scope uses; reason names follow the current labels. With
 * `onlyForTags` nothing is computed (null) when the scope uses the textual similarity. With `paper` nothing is ever computed: only
 * the edges touching that paper, from memory or the cache, else an empty result with `pending` (D-588).
 */
export async function scopedNetwork(s: MainServices, scope: Scope, onlyForTags = false, paper?: string): Promise<ScopedNetwork | null> {
  const rt = await s.runtime.require();
  const view = await loadView(rt);
  const p = await preparedOf(view);
  const wanted = await scopeIds(rt, view, scope);
  const inScope = (id: string): boolean => !wanted || wanted.has(id);
  const setting = (await rt.store.readConfig().catch(() => null))?.graph?.paperNetwork ?? 'auto';
  const mode = resolveMode(setting, p.tagged, view.records.map((r) => r.id).filter(inScope));
  if (onlyForTags && mode === 'text') return null;
  const papers = Object.keys(p.input.papers).length;
  const stored = paper === undefined ? null : await storedNetwork(s, rt, p);
  if (paper !== undefined && !stored) return { result: { mode, edges: [], isolated: [], floor: 0, papers, cached: false, pending: true }, tagged: p.tagged };
  const { net, cached } = stored ? { net: stored, cached: true } : await networkOf(s, rt, p);
  type Pair = Pick<Network['links'][number], 'source' | 'target' | 'reasons'>;
  const touches = (e: Pair): boolean => paper === undefined || e.source === paper || e.target === paper;
  // In the scope, with the reasons named by the current labels; a folder reason is marked as such (D-647).
  const pick = <E extends Pair>(list: readonly E[]): E[] =>
    list
      .filter((e) => touches(e) && inScope(e.source) && inScope(e.target))
      .map((e) => (e.reasons.every((r) => (p.input.names[r.conceptId] ?? r.name) === r.name && !p.folders.has(r.conceptId)) ? e : { ...e, reasons: e.reasons.map((r) => ({ ...r, name: p.input.names[r.conceptId] ?? r.name, ...(p.folders.has(r.conceptId) ? { folder: true } : {}) })) }));
  const result: PaperNetworkResult = {
    mode,
    edges: pick(net.edges),
    links: pick(net.links),
    isolated: net.isolated.filter((id) => inScope(id) && (paper === undefined || id === paper)),
    floor: net.floor,
    papers,
    cached,
  };
  return { result, tagged: p.tagged };
}

/** `graph:network`. */
export async function runNetwork(s: MainServices, req: { scope?: Scope; paper?: string | undefined }): Promise<PaperNetworkResult> {
  return ((await scopedNetwork(s, req.scope, false, req.paper)) as ScopedNetwork).result;
}
