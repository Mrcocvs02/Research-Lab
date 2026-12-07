import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAiProvider, type MockScript } from '@rl/ai';
import { channels, createDispatcher, createMemoryLogger, defaultLibraryConfig, documentRecordSchema, taxonomyFileSchema, type IpcEnvelope, type LibraryConfig } from '@rl/core';
import { createLibraryStore, createOrganizer, type FileLibraryStore } from '@rl/data';
import { buildHandlers, type MainServices } from '../../ipc/handlers/index.js';
import { abortAllTagging, whenTaggingIdle } from './run.js';

const NOW = '2026-01-02T03:04:05.000Z';
const hex = (n: number) => n.toString(16).padStart(16, '0');
const doc = (n: number, p: string, extra: Record<string, unknown> = {}) =>
  documentRecordSchema.parse({ id: hex(n), hash: `${n}`.padStart(64, 'a'), path: p, size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, title: `Paper ${n}`, arxivId: `2406.1019${n}`, ...extra });
const HTML = (n: number) =>
  `<!DOCTYPE html><html><body><article><h1>Paper ${n}</h1><section><h2>1 Introduction</h2><p>Matrix-product unitaries are 1D tensor networks describing the time evolution of quantum systems.</p><p>We prove that staircase circuits cannot express every matrix-product unitary.</p><p>${'Filler sentence about the paper. '.repeat(10)}</p></section></article></body></html>`;

let root: string;
let local: string;
let store: FileLibraryStore;
let script: MockScript;
let progress: any[];
let fetched: string[];
let prompts: string[];

const config = (over: Partial<LibraryConfig['ai']> = {}): LibraryConfig => {
  const base = defaultLibraryConfig();
  return { ...base, aiEnabledFolders: ['open'], ai: { ...base.ai, confirmBeforeSend: false, ...over } } as LibraryConfig;
};

function harness() {
  const log = createMemoryLogger();
  const rt = { libraryId: 'lib-1', store, organizer: createOrganizer({ store, deviceId: 'device-12345678' }), search: async () => ({ total: 0, hits: [] }), reindexDocuments: async () => {} };
  const services = {
    log,
    localDataDir: local,
    emit: (e: string, p: any) => e === 'tagging:progress' && progress.push(structuredClone(p)),
    runtime: { sync: async () => {}, hold: () => () => {}, status: () => ({}), require: async () => rt },
    libraries: { profile: async () => ({ rootPath: root, id: 'lib-1' }), dataDir: async () => store.dataDir },
    settings: { get: async () => ({ deviceId: 'device-12345678', ai: { claudeCodePath: null, tokenCap: { monthlyTokens: null, warnAtPct: 80 } } }) },
    secrets: { get: async () => null },
    aiProvider: (cfg: { models: any }) => createMockAiProvider({ models: cfg.models, ...script }),
    isOnline: () => true,
    fetch: (async (url: string) => {
      fetched.push(url);
      const n = /2406\.1019(\d)$/.exec(url)?.[1];
      return n ? new Response(HTML(Number(n)), { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('no', { status: 404 });
    }) as unknown as typeof fetch,
  } as unknown as MainServices;
  const dispatch = createDispatcher(channels, buildHandlers(services), log);
  return async (c: string, p: unknown = {}) => dispatch(c, p);
}
const ok = (r: IpcEnvelope) => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data as Record<string, any>;
};
const fail = (r: IpcEnvelope) => {
  if (r.ok) throw new Error('expected an error');
  return r.error;
};
const get = async (n: number) => (await store.documents.get(hex(n) as never))!;

const answer = {
  summary: 'A paper on matrix-product unitaries.',
  tags: [
    { label: 'Matrix product unitary', aspect: 'object_of_study', definition: 'A unitary written as an MPO.', synonyms: ['MPU'], broader: 'Tensor networks', relevance: 1, role: 'central_object', evidence: [{ section: '1 Introduction', quote: 'Matrix-product unitaries are 1D tensor   networks describing the time evolution' }] },
    { label: 'tensor networks', aspect: 'theoretical_framework', definition: 'Networks of tensors.', synonyms: [], broader: '', relevance: 0.75, role: 'background', evidence: [{ section: '1 Introduction', quote: 'This sentence is not in the paper at all' }] },
    { label: 'Staircase circuit', aspect: 'specific_model', definition: 'A circuit of two-site gates.', synonyms: [], broader: 'Not a tag of this answer', relevance: 0.2, role: 'comparator', evidence: [{ section: '1 Introduction', quote: 'staircase circuits cannot express every matrix-product unitary' }] },
  ],
};

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rl-tag-'));
  local = await mkdtemp(path.join(os.tmpdir(), 'rl-tag-local-'));
  store = createLibraryStore({ rootPath: root, deviceId: 'device-12345678' });
  await store.init();
  await store.writeConfig(config());
  await store.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'tn', label: 'Tensor networks', aliases: ['TN'] }] }));
  for (const n of [1, 2, 3]) await store.documents.put(doc(n, n === 3 ? 'closed/p3.pdf' : `open/p${n}.pdf`));
  script = { structuredFn: (r) => (prompts.push(r.prompt), answer) };
  progress = [];
  fetched = [];
  prompts = [];
});
afterEach(async () => {
  abortAllTagging();
  await whenTaggingIdle();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  await rm(local, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('tagging:estimate', () => {
  it('uses Sonnet, counts what would be sent and refused, and sends nothing', async () => {
    const e = ok(await harness()('tagging:estimate', { docIds: [hex(1), hex(2), hex(3)] }));
    expect(e).toMatchObject({ toSend: 2, refused: [{ docId: hex(3), reason: 'folder-not-enabled' }], jobCapUsd: 2, exact: 0 });
    expect(e.model).toMatch(/sonnet/);
    expect(e.approxInputTokens).toBeGreaterThanOrEqual(40_000);
    expect(e.estimatedUsd).toBeGreaterThan(0);
    expect(fetched).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it('refuses a Haiku tagging model', async () => {
    await store.writeConfig(config({ tagging: { model: 'claude-haiku-5-5', reasoning: 'medium', jobCapUsd: 2 } }));
    expect(fail(await harness()('tagging:estimate', { docIds: [hex(1)] })).details).toMatchObject({ reason: 'haiku-not-for-tags' });
  });
});

describe('tagging:start', () => {
  it('needs confirmation, then tags from the arXiv HTML: literal quotes only, valid broader only, reuse first', async () => {
    const call = harness();
    expect(fail(await call('tagging:start', { docIds: [hex(1)], confirmed: false })).details).toMatchObject({ reason: 'needs-confirmation' });
    ok(await call('tagging:start', { docIds: [hex(1)], confirmed: true }));
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'done', done: 1, failed: 0, total: 1 });
    expect(fetched).toEqual(['https://arxiv.org/html/2406.10191']);
    expect(prompts[0]).toContain('<<<DATA paper');
    expect(prompts[0]).toContain('- Tensor networks |');
    const r = await get(1);
    expect(r.tagging).toMatchObject({ source: 'arxiv-html', url: 'https://arxiv.org/html/2406.10191', promptVersion: 'tagging-v2' });
    expect(r.tagging?.model).toMatch(/sonnet/);
    // "tensor networks" is the existing node (label = label), with its relevance snapped to the scale and its fake quote dropped.
    expect(r.ai.suggestedTags?.value).toEqual(['tn']);
    const score = r.ai.suggestedTagScores?.value[0];
    expect(score).toMatchObject({ id: 'tn', weight: 0.8, meta: { aspect: 'theoretical_framework', role: 'background' } });
    expect(score?.meta?.evidence).toBeUndefined();
    const newTags = r.ai.suggestedNewTags?.value ?? [];
    expect(newTags.map((t) => t.label)).toEqual(['Matrix product unitary', 'Staircase circuit']);
    expect(newTags[0]).toMatchObject({ parentId: 'tn', aliases: ['MPU'], weight: 1, definition: 'A unitary written as an MPO.' });
    expect(newTags[0]!.meta?.evidence?.quote).toContain('Matrix-product unitaries are 1D tensor networks');
    // A broader label that is not a tag of the answer is dropped; the low-relevance tag is kept.
    expect(newTags[1]).toMatchObject({ parentId: null, weight: 0.2 });
    expect(newTags[1]!.parentLabel).toBeUndefined();
    expect(r.tagMeta).toBeUndefined();
    // The estimate of the same paper, redone, is now exact (its text is cached).
    expect(ok(await call('tagging:estimate', { docIds: [hex(1)], regenerate: true })).exact).toBe(1);
  });

  it('skips the papers already tagged from the full text unless regenerating', async () => {
    const call = harness();
    ok(await call('tagging:start', { docIds: [hex(1)], confirmed: true }));
    await whenTaggingIdle();
    expect(ok(await call('tagging:estimate', { docIds: [hex(1), hex(2), hex(3)] }))).toMatchObject({ toSend: 1, skipped: 1, refused: [{ docId: hex(3) }] });
    expect(ok(await call('tagging:estimate', { docIds: [hex(1), hex(2)], regenerate: true }))).toMatchObject({ toSend: 2, skipped: 0 });
    expect(fail(await call('tagging:start', { docIds: [hex(1)], confirmed: true })).details).toMatchObject({ reason: 'nothing-to-send' });
    ok(await call('tagging:start', { docIds: [hex(1), hex(2)], confirmed: true }));
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'done', done: 1, total: 1 });
    expect(prompts).toHaveLength(2);
    ok(await call('tagging:start', { docIds: [hex(1), hex(2)], confirmed: true, regenerate: true }));
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'done', done: 2, total: 2 });
  });

  it('the default mock answers the tagging schema: 44 tags, the candidate reused, the rest new, quotes from the text', async () => {
    script = {};
    ok(await harness()('tagging:start', { docIds: [hex(1)], confirmed: true }));
    await whenTaggingIdle();
    const r = await get(1);
    expect(r.ai.suggestedTags?.value).toContain('tn');
    const newTags = r.ai.suggestedNewTags?.value ?? [];
    expect(newTags.length).toBeGreaterThan(20);
    expect(newTags.every((t) => t.meta?.evidence?.quote)).toBe(true);
    expect(new Set(newTags.map((t) => t.weight)).size).toBe(5);
  });

  it('refuses an answer out of schema and writes nothing', async () => {
    script = { structuredFn: () => ({ summary: 's', tags: [{ label: 'x' }] }) };
    ok(await harness()('tagging:start', { docIds: [hex(1)], confirmed: true }));
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'done', done: 0, failed: 1 });
    expect((await get(1)).ai.suggestedTags).toBeUndefined();
  });

  it('refuses a run above the job cap before sending anything', async () => {
    await store.writeConfig(config({ tagging: { reasoning: 'medium', jobCapUsd: 0.0001 } }));
    expect(fail(await harness()('tagging:start', { docIds: [hex(1)], confirmed: true })).code).toBe('AI_BUDGET_EXCEEDED');
    expect(prompts).toEqual([]);
  });

  it('cancels after the paper in progress and keeps what is written', async () => {
    const call = harness();
    let runId = '';
    script = {
      structuredFn: (r) => {
        prompts.push(r.prompt);
        void call('tagging:cancel', { runId });
        return answer;
      },
    };
    runId = ok(await call('tagging:start', { docIds: [hex(1), hex(2)], confirmed: true })).runId;
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'cancelled' });
    expect(prompts).toHaveLength(1);
    expect((await get(2)).ai.suggestedTags).toBeUndefined();
  });
});

describe('tagging:deepen', () => {
  it('runs Opus on one paper; its proposals replace the pending ones and accepted tags are not proposed again', async () => {
    const call = harness();
    ok(await call('tagging:start', { docIds: [hex(1)], confirmed: true }));
    await whenTaggingIdle();
    await store.documents.update(hex(1) as never, (c) => ({ ...c!, tags: ['tn'] }));
    expect(fail(await call('tagging:estimate', { docIds: [hex(1), hex(2)], deep: true })).code).toBe('INVALID_REQUEST');
    expect(ok(await call('tagging:estimate', { docIds: [hex(1)], deep: true })).model).toMatch(/opus/);
    ok(await call('tagging:deepen', { docId: hex(1), confirmed: true }));
    await whenTaggingIdle();
    expect(progress.at(-1)).toMatchObject({ state: 'done', deep: true });
    const r = await get(1);
    expect(r.ai.suggestedTags).toBeUndefined();
    expect(r.ai.suggestedNewTags?.value).toHaveLength(2);
    expect(r.ai.suggestedNewTags?.meta.model).toMatch(/opus/);
    expect(r.tagging?.model).toMatch(/opus/);
  });
});
