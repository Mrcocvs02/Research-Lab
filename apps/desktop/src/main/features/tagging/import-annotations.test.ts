import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channels, createDispatcher, createMemoryLogger, documentRecordSchema, tagWeightOf, taxonomyFileSchema, type DocumentRecord, type IpcEnvelope } from '@rl/core';
import { createLibraryStore, createOrganizer, type FileLibraryStore } from '@rl/data';
import { buildHandlers, type MainServices } from '../../ipc/handlers/index.js';

const NOW = '2026-01-02T03:04:05.000Z';
const hex = (n: number) => n.toString(16).padStart(16, '0');
const doc = (n: number, extra: Record<string, unknown>) => documentRecordSchema.parse({ id: hex(n), hash: 'ab'.repeat(32), path: `open/p${n}.pdf`, size: 1, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, ...extra });
const tag = (label: string, relevance: number, extra: Record<string, unknown> = {}) => ({
  label, aspect: 'methodology', facet_id: 'method', definition: `${label} means this.`, synonyms: [], broader: '', relevance, role: 'method_used', in_abstract: false, existing_concept_id: '',
  evidence: [{ section: 'Intro', quote: `a quote about ${label}` }, { section: 'Later', quote: 'second quote' }], ...extra,
});

let root: string;
let dir: string;
let store: FileLibraryStore;
let org: ReturnType<typeof createOrganizer>;

function harness(allowed = dir) {
  const log = createMemoryLogger();
  const rt = { libraryId: 'lib-1', store, organizer: org, search: async () => ({ total: 0, hits: [] }), reindexDocuments: async () => {} };
  const services = {
    log,
    emit: () => {},
    runtime: { sync: async () => {}, hold: () => () => {}, status: () => ({}), require: async () => rt },
    settings: { get: async () => ({ deviceId: 'device-12345678' }) },
    approved: { resolve: (p: string) => (p.startsWith(allowed) ? p : null) },
    localDataDir: os.tmpdir(),
  } as unknown as MainServices;
  const dispatch = createDispatcher(channels, buildHandlers(services), log);
  return async (c: string, p: unknown = {}) => dispatch(c, p);
}
const ok = (r: IpcEnvelope) => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data as Record<string, any>;
};
const get = async (n: number) => (await store.documents.get(hex(n) as never))!;
const content = (d: DocumentRecord) => JSON.stringify({ ...d, revision: 0, updatedAt: '' });
const taxonomyText = async () => (await readFile(path.join(store.dataDir, 'taxonomy.json'), 'utf8')).replace(/"revision":\s*\d+/, '"revision": 0');
const put = (name: string, v: unknown) => writeFile(path.join(dir, name), typeof v === 'string' ? v : JSON.stringify(v));

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rl-imp-'));
  dir = await mkdtemp(path.join(os.tmpdir(), 'rl-imp-files-'));
  store = createLibraryStore({ rootPath: root, deviceId: 'device-12345678' });
  await store.init();
  org = createOrganizer({ store, deviceId: 'device-12345678' });
  await store.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'tn', label: 'Tensor networks' }, { id: 'qit', label: 'Quantum information theory', aliases: ['QIT'] }] }));
  await store.documents.put(doc(1, { arxivId: 'arXiv:2406.10195v1', tags: ['tn'] }));
  await store.documents.put(doc(2, { doi: 'https://doi.org/10.1103/PhysRevLett.118.090501' }));
  await store.documents.put(doc(3, { doi: '10.1000/twin' }));
  await store.documents.put(doc(4, { doi: '10.1000/TWIN' }));
  await put('arxiv_2406.10195.json', {
    paper_id: 'arxiv:2406.10195', arxiv_id: '2406.10195', source: 'arxiv-html', summary: 'ignored',
    tags: [
      tag('tensor networks', 0.8),
      tag('QIT', 0.6, { aspect: 'macro_area' }),
      tag('Canonical form', 0.4, { broader: 'Matrix product unitary' }),
      tag('Matrix product unitary', 1, { aspect: 'object_of_study', synonyms: ['MPU'], broader: 'Tensor networks' }),
      tag('Passing mention', 0.2),
    ],
  });
  await put('doi_10_1103_physrevlett_118_090501.json', { paper_id: 'doi:10.1103/PhysRevLett.118.090501', arxiv_id: '', tags: [tag('MPU', 0.8), tag('Stabilizer formalism', 0.6)] });
  await put('nowhere.json', { paper_id: 'arxiv:9999.99999', tags: [tag('Lost', 1)] });
  await put('twin.json', { paper_id: 'doi:10.1000/twin', tags: [tag('Twin', 1)] });
  await put('bad-relevance.json', { paper_id: 'arxiv:2406.10195', tags: [tag('Low', 0.1)] });
  await put('no-id.json', { tags: [] });
  await put('taxonomy_labels.json', { tags: [] });
  await put('notes.md', '# not read');
  await mkdir(path.join(dir, 'sub'));
  await writeFile(path.join(dir, 'sub', 'arxiv_x.json'), JSON.stringify({ paper_id: 'arxiv:2406.10195', tags: [tag('Hidden', 1)] }));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('annotation import', () => {
  it('matches a document named by its library id (doc:<id>, D-637), and an unknown id matches nothing', async () => {
    const only = await mkdtemp(path.join(os.tmpdir(), 'rl-imp-doc-'));
    try {
      await writeFile(path.join(only, 'a.json'), JSON.stringify({ paper_id: `doc:${hex(3)}`, tags: [tag('Lecture notes', 1)] }));
      await writeFile(path.join(only, 'b.json'), JSON.stringify({ paper_id: 'doc:ffffffffffffffff', tags: [tag('Lost', 1)] }));
      // The id wins over an arXiv id held by two records (which alone would be ambiguous), whatever its case.
      await store.documents.put(doc(10, { arxivId: '2406.10195' }));
      await writeFile(path.join(only, 'c.json'), JSON.stringify({ paper_id: `doc:${hex(10).toUpperCase()}`, arxiv_id: '2406.10195', tags: [tag('Own', 1)] }));
      const call = harness(only);
      const p = ok(await call('tagging:importPreview', { paths: [only] }));
      expect(p).toMatchObject({ files: 3, matched: 2 });
      expect(p.unmatched).toEqual([{ file: 'b.json', paperId: 'doc:ffffffffffffffff', reason: 'none' }]);
    } finally {
      await rm(only, { recursive: true, force: true });
    }
  });

  it('never reuses a folder tag (D-658): a label equal to a folder name becomes a tag of its own', async () => {
    const only = await mkdtemp(path.join(os.tmpdir(), 'rl-imp-fold-'));
    try {
      const tax = await store.readTaxonomy();
      await store.writeTaxonomy({ ...tax, nodes: [...tax.nodes, { id: 'fam', label: 'Folders', parents: [], aliases: [], implies: [], status: 'active', origin: 'folder', family: 'many' }, { id: 'fold', label: 'Clustering', parents: ['fam'], aliases: [], implies: [], status: 'active', origin: 'folder', folder: 'Clustering' }] });
      await writeFile(path.join(only, 'a.json'), JSON.stringify({ paper_id: `doc:${hex(3)}`, tags: [tag('Clustering', 1)] }));
      ok(await harness(only)('tagging:import', { paths: [only] }));
      const made = (await store.readTaxonomy()).nodes.filter((n) => n.label === 'Clustering');
      expect(made.map((n) => n.origin).sort()).toEqual(['folder', 'import']);
      expect((await get(3)).tags).toEqual([made.find((n) => n.origin === 'import')!.id]);
    } finally {
      await rm(only, { recursive: true, force: true });
    }
  });

  it('previews without writing: papers matched by arXiv id and DOI, never guessed, files skipped or refused', async () => {
    const call = harness();
    const before = await taxonomyText();
    const p = ok(await call('tagging:importPreview', { paths: [dir] }));
    expect(p).toMatchObject({ files: 6, matched: 2, newTags: 5, reusedTags: 1, alreadyPresent: 1, nodesToCreate: 4 });
    expect(p.invalid.map((i: any) => `${i.file} ${i.reason}`).sort()).toEqual(['bad-relevance.json schema', 'no-id.json schema']);
    expect(p.unmatched).toEqual([
      { file: 'nowhere.json', paperId: 'arxiv:9999.99999', reason: 'none' },
      { file: 'twin.json', paperId: 'doi:10.1000/twin', reason: 'ambiguous' },
    ]);
    expect(await taxonomyText()).toBe(before);
    expect((await get(1)).tagMeta).toBeUndefined();
    expect((await harness()('tagging:importPreview', { paths: ['/elsewhere'] })).ok).toBe(false);
  });

  it('imports as one change: reuse by label and alias, new nodes under their broader tag, tagMeta with the first quote; idempotent; undo restores', async () => {
    const call = harness();
    const before = { d1: content(await get(1)), d2: content(await get(2)), tax: await taxonomyText() };
    const r = ok(await call('tagging:import', { paths: [dir] }));
    expect(r.changeId).toBeTruthy();
    expect(r).toMatchObject({ documentsChanged: 2 });
    const tax = await store.readTaxonomy();
    const id = (label: string) => tax.nodes.find((n) => n.label === label)!.id;
    expect(tax.nodes.find((n) => n.label === 'Matrix product unitary')).toMatchObject({ parents: ['tn'], aliases: ['MPU'], origin: 'import', definition: 'Matrix product unitary means this.' });
    expect(tax.nodes.find((n) => n.label === 'Canonical form')!.parents).toEqual([id('Matrix product unitary')]);
    expect(tax.nodes.find((n) => n.label === 'Passing mention')!.parents).toEqual([]);

    const d1 = await get(1);
    // The tag set by hand stays as it was (weight 1.0); the others are tagged `import` with their detail.
    expect(d1.tagOrigin?.['tn']).toBeUndefined();
    expect(d1.tagMeta?.['tn']).toBeUndefined();
    expect(tagWeightOf(d1, 'tn')).toBe(1);
    expect(d1.tags).toEqual(['tn', 'qit', id('Canonical form'), id('Matrix product unitary'), id('Passing mention')]);
    expect(d1.tagOrigin?.['qit']).toBe('import');
    expect(d1.tagMeta?.['qit']).toMatchObject({ relevance: 0.6, aspect: 'macro_area', role: 'method_used', model: 'import', evidence: { section: 'Intro', quote: 'a quote about QIT' } });
    expect(d1.tagMeta?.[id('Canonical form')]).toMatchObject({ relevance: 0.4, broader: id('Matrix product unitary') });
    expect(d1.tagMeta?.[id('Matrix product unitary')]?.broader).toBe('tn');
    expect(tagWeightOf(d1, id('Passing mention'))).toBe(0.2);
    expect(d1.tagging).toMatchObject({ source: 'import', model: 'import', url: 'https://arxiv.org/html/2406.10195' });
    // The second paper reuses the node created by the first one through its alias.
    expect((await get(2)).tags).toEqual([id('Matrix product unitary'), id('Stabilizer formalism')]);

    const again = ok(await call('tagging:import', { paths: [dir] }));
    expect(again).toMatchObject({ changeId: null, documentsChanged: 0, newTags: 0, reusedTags: 0, nodesToCreate: 0 });
    expect(again.alreadyPresent).toBe(7);

    await org.undo(r.changeId);
    expect(content(await get(1))).toBe(before.d1);
    expect(content(await get(2))).toBe(before.d2);
    expect(await taxonomyText()).toBe(before.tax);
  });
});

describe('annotation import with a field vocabulary in use', () => {
  it('maps a tag named like a concept (any language, label or alias) onto its tag, or makes that tag under the pack ancestor; never on a shared alias only', async () => {
    const { planImport } = await import('./import-annotations.js');
    const { parseAnnotationFile } = await import('@rl/ai/tagging');
    const tax = taxonomyFileSchema.parse({
      nodes: [
        { id: 'topic', label: 'Topic', family: 'many' },
        { id: 'ml-ai', label: 'Apprendimento automatico e IA', parents: ['topic'], pack: 'p/topic.ml-ai' },
        { id: 'other', label: 'Other', aliases: ['NN'] },
      ],
    });
    const pack = {
      packId: 'p',
      concepts: [
        { id: 'topic.ml-ai', family: 'topic', label: 'Machine learning and AI', aliases: [] },
        { id: 'topic.ml', family: 'topic', label: 'Machine learning', labelIt: 'Apprendimento automatico', aliases: ['ML'], parent: 'topic.ml-ai' },
        { id: 'topic.nets', family: 'topic', label: 'Neural networks', aliases: ['NN'], parent: 'topic.ml-ai' },
      ],
      rootOf: (f: string) => (f === 'topic' ? 'topic' : null),
    };
    const file = parseAnnotationFile({ paper_id: 'arxiv:2406.10195', tags: [tag('machine learning and ai', 1), tag('APPRENDIMENTO AUTOMATICO', 0.8), tag('ml', 0.6), tag('deep nets', 0.4, { synonyms: ['NN'] })] });
    if (!file.ok) throw new Error(file.reason);
    const plan = planImport([{ file: 'a.json', data: file.file }], [], [doc(1, { arxivId: '2406.10195' })], tax, pack);
    const add = plan.docs[0]!.add.map((a) => a.id);
    // The macro-area by its English label; "Machine learning" once (Italian label and alias), as a new tag linked to the concept under it.
    expect(add[0]).toBe('ml-ai');
    expect(plan.nodes.find((n) => n.label === 'APPRENDIMENTO AUTOMATICO')).toMatchObject({ parent: 'ml-ai', pack: 'p/topic.ml' });
    expect(plan.counts.alreadyPresent).toBe(1);
    // A synonym equal to an alias only (D-580): a new node, not the concept "Neural networks".
    expect(plan.nodes.find((n) => n.label === 'deep nets')).toMatchObject({ parent: null });
    expect(plan.nodes.find((n) => n.label === 'deep nets')!.pack).toBeUndefined();
    // Without a pack, the same file makes stray roots.
    expect(planImport([{ file: 'a.json', data: file.file }], [], [doc(1, { arxivId: '2406.10195' })], tax).nodes.map((n) => n.parent)).toEqual([null, null, null, null]);
  });
});
