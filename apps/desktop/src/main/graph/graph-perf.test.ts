import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMemoryLogger, defaultLibraryConfig, documentRecordSchema, taxonomyFileSchema, type DocumentRecord } from '@rl/core';
import { createLibraryStore, createScanner, createTextExtractor } from '@rl/data';
import { makeRandom } from '@rl/graph';
import { generateCorpus } from '@rl/testkit';
import type { MainServices } from '../ipc/handlers/services.js';
import { createGraphEngine } from './engine.js';
import { spawnGraphWorker } from './host.js';
import { runNetwork } from './network-run.js';

/**
 * Heavy (RL_HEAVY_TESTS=1, see `npm run test:heavy`): the graph build on a 1000-document corpus against the scan's own
 * work on the same files (walk, hash, write the records, extract and cache the text). The build must cost a fraction of it.
 */
describe.skipIf(!process.env['RL_HEAVY_TESTS'])('graph build on 1000 documents', () => {
  it('takes well under the scan time of the same corpus, with a model of bounded size', async () => {
    const corpus = await generateCorpus(1000, { seed: 4, pdfShare: 0 });
    const local = await mkdtemp(path.join(os.tmpdir(), 'rl-graph-perf-'));
    try {
      const store = createLibraryStore({ rootPath: corpus.root, deviceId: 'device-perf' });
      await store.init();
      const config = defaultLibraryConfig();
      config.scan.extensions = ['md', 'txt'];
      const cacheDir = path.join(local, 'cache');

      const t0 = performance.now();
      await createScanner().scan(corpus.root, { config, store });
      const extractor = createTextExtractor({ cacheDir });
      const records = await store.documents.list();
      for (const r of records) await extractor.extract(corpus.root, r.path, { hash: r.hash });
      const scanMs = performance.now() - t0;
      expect(records.length).toBeGreaterThan(950); // files with the very same content are one document

      const modelFile = path.join(local, 'graph', 'model.json');
      const t1 = performance.now();
      const summary = await createGraphEngine({ createStore: () => store }).build({ rootPath: corpus.root, dataDir: store.dataDir, deviceId: 'device-perf', cacheDir, modelFile, seed: 1 });
      const buildMs = performance.now() - t1;
      const { size } = await (await import('node:fs/promises')).stat(modelFile);
      console.log(`graph perf: scan+extract ${Math.round(scanMs)} ms, build ${Math.round(buildMs)} ms (${(buildMs / scanMs).toFixed(2)} of the scan), model ${Math.round(size / 1024)} KiB, heap ${Math.round(process.memoryUsage().heapUsed / 1048576)} MiB`);
      expect(summary.documents).toBe(records.length);
      expect(buildMs).toBeLessThan(scanMs * 0.5);
      expect(size).toBeLessThan(8 * 1024 * 1024);
    } finally {
      await corpus.cleanup();
      await rm(local, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }, 120_000);
});

/** The built worker (`npm run build`): the network runs in a real thread, as in the app. */
const WORKER = path.resolve(import.meta.dirname, '../../../out/main/graph-worker.js');

/**
 * Heavy (RL_HEAVY_TESTS=1, after `npm run build`): the paper network of 2000 papers with ~30 weighted tags each, through `graph:network`'s
 * code and the real graph worker: under 60 s, the main thread never blocked (event-loop delay < 100 ms), the second call from the cache.
 */
describe.skipIf(!process.env['RL_HEAVY_TESTS'] || !existsSync(WORKER))('paper network of 2000 papers in the graph worker', () => {
  it('computes in the worker without blocking the main thread, then answers from the cache at once', async () => {
    const N = 2000;
    const rnd = makeRandom(7);
    const NOW = '2026-01-02T03:04:05.000Z';
    const SCALE = [0.2, 0.4, 0.6, 0.8, 1];
    const topics = 80;
    const concepts = new Set<string>();
    const records: DocumentRecord[] = [];
    for (let p = 0; p < N; p++) {
      const topic = Math.floor(rnd() * topics);
      const tagMeta: Record<string, { relevance: number; model: string; at: string }> = {};
      while (Object.keys(tagMeta).length < 25) tagMeta[`t${topic}-${Math.floor(rnd() ** 2 * 120)}`] = { relevance: SCALE[Math.floor(rnd() * 5)]!, model: 'import', at: NOW };
      while (Object.keys(tagMeta).length < 30) tagMeta[`g-${Math.floor(rnd() ** 3 * 300)}`] = { relevance: SCALE[Math.floor(rnd() * 3)]!, model: 'import', at: NOW };
      for (const c of Object.keys(tagMeta)) concepts.add(c);
      const id = p.toString(16).padStart(16, '0');
      records.push(documentRecordSchema.parse({ id, hash: id.repeat(4), path: `p${p}.pdf`, size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, tags: Object.keys(tagMeta), tagMeta }));
    }
    const tax = taxonomyFileSchema.parse({ nodes: [...concepts].map((id) => ({ id, label: `Concept ${id}` })) });
    const local = await mkdtemp(path.join(os.tmpdir(), 'rl-network-perf-'));
    const host = spawnGraphWorker(WORKER, { idleCloseMs: 0 });
    const progress: unknown[] = [];
    const rt = { libraryId: 'lib-perf', organizer: { generation: 1 }, store: { documents: { list: async () => records }, readTaxonomy: async () => tax, readConfig: async () => defaultLibraryConfig() } };
    const s = { log: createMemoryLogger(), localDataDir: local, emit: (_c: string, p: unknown) => progress.push(p), runtime: { require: async () => rt }, graphEngine: () => host } as unknown as MainServices;
    let lag = 0;
    let last = performance.now();
    const tick = setInterval(() => {
      const now = performance.now();
      lag = Math.max(lag, now - last - 10);
      last = now;
    }, 10);
    try {
      const t0 = performance.now();
      const first = await runNetwork(s, {});
      const ms = performance.now() - t0;
      clearInterval(tick);
      const t1 = performance.now();
      const second = await runNetwork(s, {});
      const cachedMs = performance.now() - t1;
      const strengths = new Set(first.edges.map((e) => e.strength));
      console.log(`network v3 in the worker, N=${N}: ${Math.round(ms)} ms, ${first.edges.length} edges (${[...strengths].join('/')}), max event-loop delay ${Math.round(lag)} ms, cached ${Math.round(cachedMs)} ms, ${progress.length} progress events`);
      expect(first.cached).toBe(false);
      expect(first.edges.length).toBeGreaterThan(N / 2);
      expect(ms).toBeLessThan(60_000);
      expect(lag).toBeLessThan(100);
      expect(progress.length).toBeGreaterThan(0);
      expect(second.cached).toBe(true);
      expect(second.edges.length).toBe(first.edges.length);
      expect(cachedMs).toBeLessThan(1_000);
    } finally {
      clearInterval(tick);
      await host.terminate();
      await rm(local, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }, 180_000);
});
