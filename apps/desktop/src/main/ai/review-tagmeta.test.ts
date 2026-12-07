import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channels, createDispatcher, createMemoryLogger, documentRecordSchema, tagWeightOf, taxonomyFileSchema, type IpcEnvelope } from '@rl/core';
import { createLibraryStore, createOrganizer, type FileLibraryStore } from '@rl/data';
import { buildHandlers, type MainServices } from '../ipc/handlers/index.js';

const NOW = '2026-01-02T03:04:05.000Z';
const hex = (n: number) => n.toString(16).padStart(16, '0');
const field = (value: unknown) => ({ value, meta: { model: 'claude-sonnet-5-5', provider: 'mock', date: NOW, source: 'job:tagging' }, review: { status: 'proposed' } });
const detail = (aspect: string) => ({ aspect, role: 'method_used', model: 'claude-sonnet-5-5', at: NOW, evidence: { section: 'Intro', quote: 'a quote' } });

let root: string;
let store: FileLibraryStore;
let org: ReturnType<typeof createOrganizer>;

function harness() {
  const log = createMemoryLogger();
  const rt = { libraryId: 'lib-1', store, organizer: (org = createOrganizer({ store, deviceId: 'device-12345678' })), search: async () => ({ total: 0, hits: [] }), reindexDocuments: async () => {} };
  const services = {
    log,
    emit: () => {},
    runtime: { sync: async () => {}, hold: () => () => {}, status: () => ({}), require: async () => rt },
    settings: { get: async () => ({ deviceId: 'device-12345678', ai: { claudeCodePath: null, tokenCap: { monthlyTokens: null, warnAtPct: 80 } } }) },
    localDataDir: os.tmpdir(),
  } as unknown as MainServices;
  const dispatch = createDispatcher(channels, buildHandlers(services), log);
  return async (c: string, p: unknown = {}) => dispatch(c, p);
}
const ok = (r: IpcEnvelope) => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data as Record<string, any>;
};

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rl-revmeta-'));
  store = createLibraryStore({ rootPath: root, deviceId: 'device-12345678' });
  await store.init();
  await store.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'tn', label: 'Tensor networks' }, { id: 'hand', label: 'By hand' }] }));
  await store.documents.put(
    documentRecordSchema.parse({
      id: hex(1), hash: 'ab'.repeat(32), path: 'open/p1.pdf', size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, tags: ['hand'],
      ai: {
        suggestedTags: field(['tn', 'hand']),
        suggestedTagScores: field([
          { id: 'tn', weight: 0.8, meta: detail('theoretical_framework'), broaderLabel: 'Quantum physics' },
          { id: 'hand', weight: 0.2, meta: detail('methodology') },
        ]),
        suggestedNewTags: field([
          { label: 'Canonical form', parentId: null, parentLabel: 'Matrix product unitary', aliases: [], weight: 0.4, meta: detail('methodology'), definition: 'A normal form.' },
          { label: 'Matrix product unitary', parentId: 'tn', aliases: ['MPU'], weight: 1, meta: detail('object_of_study') },
          { label: 'Quantum physics', parentId: null, aliases: [], meta: detail('macro_area') },
        ]),
      },
    }),
  );
});
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

describe('review writes tagMeta on acceptance', () => {
  it('scores of existing tags, then new tags with parentLabel and broader resolved to the nodes created', async () => {
    const call = harness();
    ok(await call('review:decide', { docId: hex(1), field: 'tags', decision: 'accept' }));
    let r = (await store.documents.get(hex(1) as never))!;
    expect(r.tagMeta?.['tn']).toMatchObject({ relevance: 0.8, aspect: 'theoretical_framework', role: 'method_used', evidence: { quote: 'a quote' } });
    expect(r.tagMeta?.['tn']?.broader).toBeUndefined();
    // A tag the user had set by hand is not touched: it keeps weighing 1.0.
    expect(r.tagMeta?.['hand']).toBeUndefined();
    expect(tagWeightOf(r, 'hand')).toBe(1);

    const d = ok(await call('review:decide', { docId: hex(1), field: 'newTags', decision: 'accept' }));
    const tax = await store.readTaxonomy();
    const id = (label: string) => tax.nodes.find((n) => n.label === label)!.id;
    expect(d.createdNodeIds).toHaveLength(3);
    expect(tax.nodes.find((n) => n.label === 'Canonical form')).toMatchObject({ parents: [id('Matrix product unitary')], origin: 'ai', definition: 'A normal form.' });
    r = (await store.documents.get(hex(1) as never))!;
    expect(r.tagMeta?.[id('Matrix product unitary')]).toMatchObject({ relevance: 1, aspect: 'object_of_study', broader: 'tn' });
    expect(r.tagMeta?.[id('Canonical form')]).toMatchObject({ relevance: 0.4, broader: id('Matrix product unitary') });
    expect(r.tagMeta?.[id('Quantum physics')]?.relevance).toBe(0.6);
    // The broader label of an existing tag, accepted earlier, is resolved once that tag exists.
    expect(r.tagMeta?.['tn']?.broader).toBe(id('Quantum physics'));
    expect(tagWeightOf(r, id('Canonical form'))).toBe(0.4);

    // Undo of the last acceptance takes its weights and provenance back with its tags.
    await org.undo(d.changeId);
    r = (await store.documents.get(hex(1) as never))!;
    expect(r.tagMeta?.[id('Canonical form')]).toBeUndefined();
    expect(r.tagOrigin?.[id('Canonical form')]).toBeUndefined();
    expect(r.tagMeta?.['tn']?.broader).toBeUndefined();
    expect(r.tagMeta?.['tn']?.relevance).toBe(0.8);
  });
});
