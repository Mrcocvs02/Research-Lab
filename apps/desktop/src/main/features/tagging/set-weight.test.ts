import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channels, createDispatcher, createMemoryLogger, documentRecordSchema, tagWeightOf, taxonomyFileSchema, type DocumentRecord, type IpcEnvelope } from '@rl/core';
import { createLibraryStore, createOrganizer, type FileLibraryStore } from '@rl/data';
import { buildHandlers, type MainServices } from '../../ipc/handlers/index.js';

const NOW = '2026-01-02T03:04:05.000Z';
const hex = (n: number) => n.toString(16).padStart(16, '0');
const doc = (n: number, extra: Record<string, unknown>) => documentRecordSchema.parse({ id: hex(n), hash: 'ab'.repeat(32), path: `open/p${n}.pdf`, size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, ...extra });
const meta = (relevance: number, extra: Record<string, unknown> = {}) => ({ relevance, model: 'model-a', at: NOW, ...extra });

let root: string;
let store: FileLibraryStore;
let org: ReturnType<typeof createOrganizer>;

function harness() {
  const log = createMemoryLogger();
  const rt = { libraryId: 'lib-1', store, organizer: org, reindexDocuments: async () => {} };
  const services = {
    log,
    emit: () => {},
    runtime: { sync: async () => {}, hold: () => () => {}, status: () => ({}), require: async () => rt },
    settings: { get: async () => ({ deviceId: 'device-12345678' }) },
    localDataDir: os.tmpdir(),
  } as unknown as MainServices;
  const dispatch = createDispatcher(channels, buildHandlers(services), log);
  return async (c: string, p: unknown = {}) => dispatch(c, p);
}
const get = async (n: number) => (await store.documents.get(hex(n) as never))!;
const content = (d: DocumentRecord) => JSON.stringify({ ...d, revision: 0, updatedAt: '' });
const code = (r: IpcEnvelope) => (r.ok ? 'ok' : r.error.code);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rl-weight-'));
  store = createLibraryStore({ rootPath: root, deviceId: 'device-12345678' });
  await store.init();
  org = createOrganizer({ store, deviceId: 'device-12345678' });
  // `old` was merged into `tn`: the record still carries the old id, with the heavier detail.
  await store.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'tn', label: 'Tensor networks', mergedFrom: ['old'] }, { id: 'qit', label: 'Quantum information' }, { id: 'far', label: 'Elsewhere' }] }));
  await store.documents.put(
    doc(1, {
      tags: ['old', 'tn', 'qit'],
      tagOrigin: { old: 'ai', tn: 'ai' },
      tagMeta: { old: meta(1, { aspect: 'methodology', role: 'method_used', evidence: { section: 'Intro', quote: 'a quote' } }), tn: meta(0.4), qit: meta(0.6) },
    }),
  );
  await store.documents.put(doc(2, { tags: ['qit'] }));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('tagging:setWeight (D-591)', () => {
  it('writes model "user" from the best detail, drops the merged keys, keeps tagOrigin; one change that undo restores exactly', async () => {
    const call = harness();
    const before = content(await get(1));
    const r = await call('tagging:setWeight', { docId: hex(1), tagId: 'tn', relevance: 0.2 });
    expect(code(r)).toBe('ok');
    const changeId = (r as { data: { changeId: string } }).data.changeId;
    const d = await get(1);
    // The detail of the merged id (the heavier one) is kept; its key goes, so the old 1.0 no longer wins.
    expect(d.tagMeta?.['tn']).toMatchObject({ relevance: 0.2, model: 'user', aspect: 'methodology', role: 'method_used', evidence: { section: 'Intro', quote: 'a quote' } });
    expect(d.tagMeta?.['tn']?.at).not.toBe(NOW);
    expect(d.tagMeta?.['old']).toBeUndefined();
    expect(d.tagMeta?.['qit']).toEqual(meta(0.6));
    expect(tagWeightOf(d, 'tn', ['old'])).toBe(0.2);
    expect(d.tagOrigin).toEqual({ old: 'ai', tn: 'ai' });
    expect(d.tags).toEqual(['old', 'tn', 'qit']);
    // One change in the history, and its undo gives back the record byte for byte (revision and time aside).
    expect((await org.listHistory()).filter((h) => h.changeId === changeId)).toHaveLength(1);
    await org.undo(changeId);
    expect(content(await get(1))).toBe(before);
  });

  it('gives a tag set by hand, without detail, a weight of its own', async () => {
    const call = harness();
    expect(code(await call('tagging:setWeight', { docId: hex(2), tagId: 'qit', relevance: 0.8 }))).toBe('ok');
    const d = await get(2);
    expect(d.tagMeta).toEqual({ qit: { relevance: 0.8, model: 'user', at: d.tagMeta!['qit']!.at } });
    expect(d.tagOrigin).toBeUndefined();
  });

  it('refuses a value off the scale, a tag the paper does not carry, an unknown paper', async () => {
    const call = harness();
    const before = content(await get(1));
    expect(code(await call('tagging:setWeight', { docId: hex(1), tagId: 'tn', relevance: 0.5 }))).toBe('INVALID_REQUEST');
    expect(code(await call('tagging:setWeight', { docId: hex(1), tagId: 'tn', relevance: 1.2 }))).toBe('INVALID_REQUEST');
    expect(code(await call('tagging:setWeight', { docId: hex(1), tagId: 'far', relevance: 0.4 }))).toBe('INVALID_REQUEST');
    expect(code(await call('tagging:setWeight', { docId: hex(9), tagId: 'tn', relevance: 0.4 }))).toBe('NOT_FOUND');
    expect(content(await get(1))).toBe(before);
  });
});
