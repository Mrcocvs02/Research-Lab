import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { documentRecordSchema, projectSchema, taxonomyFileSchema, tagWeightOf, type DocumentRecord } from '@rl/core';
import { createLibraryStore, type FileLibraryStore } from '../store.js';
import { hex, removeDir, tempDir } from '../test-utils.js';
import { createOrganizer, type Organizer } from './organizer.js';
import { foldersOf } from './folder-sync.js';

const NOW = '2026-01-02T03:04:05.000Z';
const doc = (n: number, path: string, over: Record<string, unknown> = {}): DocumentRecord => documentRecordSchema.parse({ id: hex(n), hash: 'a'.repeat(64), path, size: 10, mtimeMs: 1, addedAt: NOW, updatedAt: NOW, ...over });

let root: string;
let store: FileLibraryStore;
let org: Organizer;

async function seed(docs: DocumentRecord[]) {
  await store.init();
  await store.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'topic', label: 'Topic' }] }));
  for (const d of docs) await store.documents.put(d);
}
const move = async (n: number, path: string) => store.documents.update(hex(n), (c) => ({ ...(c as DocumentRecord), path }));
const read = async (n: number) => (await store.documents.get(hex(n))) as DocumentRecord;
const labels = async (n: number) => {
  const tax = await store.readTaxonomy();
  const d = await read(n);
  return d.tags.flatMap((t) => {
    const node = tax.nodes.find((x) => x.id === t);
    return node?.origin === 'folder' ? [`${node.label}=${tagWeightOf(d, t)}`] : [];
  });
};
const folderProjects = async () => (await store.projects.list()).filter((p) => p.origin === 'folder').sort((a, b) => (a.folder! < b.folder! ? -1 : 1));

beforeEach(async () => {
  root = await tempDir();
  store = createLibraryStore({ rootPath: root, deviceId: 'dev-1' });
  org = createOrganizer({ store, deviceId: 'dev-1', cacheTtlMs: 0 });
});
afterEach(() => removeDir(root));

describe('foldersOf', () => {
  it('lists the folders of a path, outermost first, none in the root', () => {
    expect(foldersOf('a/b/x.pdf')).toEqual(['a', 'a/b']);
    expect(foldersOf('x.pdf')).toEqual([]);
  });
});

describe('syncFolders', () => {
  it('adds one tag per folder (own 1.0, ancestors 0.4) under one family root, and a nested project per folder', async () => {
    await seed([doc(1, 'a/b/x.pdf', { tags: ['topic'] }), doc(2, 'a/y.pdf'), doc(3, 'z.pdf')]);
    const r = await org.syncFolders();
    expect(r.changeId).not.toBeNull();
    expect(await labels(1)).toEqual(['a=0.4', 'a › b=1']);
    expect((await read(1)).tags[0]).toBe('topic');
    expect(await labels(2)).toEqual(['a=1']);
    expect((await read(3)).tags).toEqual([]);
    const tax = await store.readTaxonomy();
    const fam = tax.nodes.find((n) => n.origin === 'folder' && n.parents.length === 0)!;
    expect(fam.family).toBe('many');
    const a = tax.nodes.find((n) => n.label === 'a')!;
    expect(a.parents).toEqual([fam.id]);
    expect(tax.nodes.find((n) => n.label === 'a › b')!.parents).toEqual([a.id]);
    const [pa, pb] = await folderProjects();
    expect(pa!.members.map((m) => m.docId).sort()).toEqual([hex(1), hex(2)]);
    expect(pa!.parentId).toBeUndefined();
    expect(pb!.members.map((m) => m.docId)).toEqual([hex(1)]);
    expect(pb!.parentId).toBe(pa!.id);
    expect(pb!.name).toBe('b');
    // A second sync changes nothing.
    expect((await org.syncFolders()).changeId).toBeNull();
  });

  it('a moved document takes its new folder tags and project', async () => {
    await seed([doc(1, 'a/x.pdf'), doc(2, 'a/y.pdf'), doc(3, 'c/z.pdf')]);
    await org.syncFolders();
    await move(1, 'c/x.pdf');
    await org.syncFolders();
    expect(await labels(1)).toEqual(['c=1']);
    const [pa, pc] = await folderProjects();
    expect(pa!.members.map((m) => m.docId)).toEqual([hex(2)]);
    expect(pc!.members.map((m) => m.docId).sort()).toEqual([hex(1), hex(3)]);
  });

  it('a renamed folder renames its tag and project instead of making new ones', async () => {
    await seed([doc(1, 'a/b/x.pdf'), doc(2, 'a/b/y.pdf'), doc(3, 'a/w.pdf')]);
    await org.syncFolders();
    const before = await store.readTaxonomy();
    const idB = before.nodes.find((n) => n.label === 'a › b')!.id;
    const projB = (await folderProjects())[1]!;
    await move(1, 'a/c/x.pdf');
    await move(2, 'a/c/y.pdf');
    const r = await org.syncFolders();
    expect(r.renamed).toEqual([{ from: 'a/b', to: 'a/c' }]);
    const after = await store.readTaxonomy();
    expect(after.nodes.find((n) => n.id === idB)!.label).toBe('a › c');
    expect(after.nodes.filter((n) => n.origin === 'folder')).toHaveLength(before.nodes.filter((n) => n.origin === 'folder').length);
    const projC = (await store.projects.get(projB.id))!;
    expect(projC.folder).toBe('a/c');
    expect(projC.name).toBe('c');
    expect(projC.members).toHaveLength(2);
  });

  it('a file in the root gets no folder tag and makes no project', async () => {
    await seed([doc(1, 'x.pdf', { tags: ['topic'] })]);
    expect((await org.syncFolders()).changeId).toBeNull();
    expect((await read(1)).tags).toEqual(['topic']);
    expect(await folderProjects()).toEqual([]);
  });

  it('an archived folder project is not made again nor filled, and user projects keep their members', async () => {
    await seed([doc(1, 'a/x.pdf'), doc(2, 'a/y.pdf')]);
    await store.projects.put(projectSchema.parse({ id: 'mine', name: 'Mine', members: [{ docId: hex(1), addedAt: NOW }], createdAt: NOW, updatedAt: NOW }));
    await org.syncFolders();
    const [pa] = await folderProjects();
    await org.archiveProject(pa!.id);
    await store.documents.put(doc(3, 'a/z.pdf'));
    await org.syncFolders();
    const all = await folderProjects();
    expect(all).toHaveLength(1);
    expect(all[0]!.status).toBe('archived');
    expect(all[0]!.members).toHaveLength(2);
    expect((await store.projects.get('mine'))!.members.map((m) => m.docId)).toEqual([hex(1)]);
  });

  it('a document the scan no longer finds holds no folder up, and stays in its folder project as missing', async () => {
    await seed([doc(1, 'a/x.pdf'), doc(2, 'a/y.pdf'), doc(3, 'b/z.pdf')]);
    await org.syncFolders();
    await store.documents.update(hex(1), (c) => ({ ...(c as DocumentRecord), missing: true }));
    await store.documents.update(hex(3), (c) => ({ ...(c as DocumentRecord), missing: true }));
    await org.syncFolders();
    expect(await labels(1)).toEqual(['a=1']);
    expect(await labels(3)).toEqual([]);
    const [pa, pb] = await folderProjects();
    expect(pa!.members.map((m) => m.docId).sort()).toEqual([hex(1), hex(2)]);
    expect(pb!.status).toBe('archived');
    expect((await store.readTaxonomy()).nodes.some((n) => n.label === 'b')).toBe(false);
  });

  it('A6: is logged as the app\'s own change, shown in the History but not undoable (the next scan would redo it)', async () => {
    await seed([doc(1, 'a/x.pdf', { tags: ['topic'] }), doc(2, 'a/y.pdf')]);
    const r = await org.syncFolders();
    const item = (await org.listHistory()).find((i) => i.changeId === r.changeId)!;
    expect(item.actor).toBe('system');
    expect(item.undoable).toBe(false);
    await expect(org.undo(r.changeId!)).rejects.toMatchObject({ details: { conflict: 'by-sync' } });
    expect((await org.syncFolders()).changeId).toBeNull();
  });
});

// The cases of the W3 adversarial review (A1..A7), now fixed.
describe('syncFolders after the W3 review', () => {
  const setMissing = (n: number, missing: boolean) => store.documents.update(hex(n), (c) => ({ ...(c as DocumentRecord), missing }));

  it('A1: a project archived because its folder was gone comes back with the folder; one archived by the user never does', async () => {
    await seed([doc(1, 'a/x.pdf'), doc(2, 'b/y.pdf')]);
    await org.syncFolders();
    const pb = (await folderProjects())[1]!;
    await org.archiveProject(pb.id);
    for (const n of [1, 2]) await setMissing(n, true);
    await org.syncFolders();
    const [gone] = await folderProjects();
    expect(gone!.status).toBe('archived');
    expect(gone!.archivedReason).toBe('folder-gone');
    for (const n of [1, 2]) await setMissing(n, false);
    await org.syncFolders();
    const [pa, pb2] = await folderProjects();
    expect(pa!.status).toBe('active');
    expect(pa!.archivedReason).toBeUndefined();
    expect(pa!.archivedFrom).toBeUndefined();
    expect(pa!.members.map((m) => m.docId)).toEqual([hex(1)]);
    expect(pb2!.status).toBe('archived');
    expect(pb2!.archivedReason).toBeUndefined();
    expect(await folderProjects()).toHaveLength(2);
  });

  it('A2: a folder tag relabelled outside the app gets its label back and keeps its id, aliases and definition', async () => {
    await seed([doc(1, 'a/b/x.pdf'), doc(2, 'a/b/y.pdf')]);
    await org.syncFolders();
    const t0 = await store.readTaxonomy();
    const nb = t0.nodes.find((n) => n.label === 'a › b')!;
    expect(nb.folder).toBe('a/b');
    await store.writeTaxonomy({ ...t0, nodes: t0.nodes.map((n) => (n.id === nb.id ? { ...n, label: 'My reading list', aliases: ['mine'], definition: 'hand-written' } : n)) });
    await org.syncFolders();
    const back = (await store.readTaxonomy()).nodes.find((n) => n.id === nb.id)!;
    expect(back).toMatchObject({ label: 'a › b', aliases: ['mine'], definition: 'hand-written' });
    expect((await read(1)).tags).toContain(nb.id);
  });

  it('A3: a folder tag put by hand on a document of another folder stays', async () => {
    await seed([doc(1, 'a/x.pdf'), doc(2, 'a/y.pdf'), doc(3, 'c/z.pdf')]);
    await org.syncFolders();
    const na = (await store.readTaxonomy()).nodes.find((n) => n.label === 'a')!;
    await store.documents.update(hex(3), (c) => ({ ...(c as DocumentRecord), tags: [...(c as DocumentRecord).tags, na.id] }));
    expect((await org.syncFolders()).changeId).toBeNull();
    expect((await read(3)).tags).toContain(na.id);
  });

  it('A4: a copy in another folder (aliasPaths) gives that folder tag too and membership of its project', async () => {
    await seed([doc(1, 'a/x.pdf', { aliasPaths: ['b/x.pdf'] }), doc(2, 'b/y.pdf')]);
    await org.syncFolders();
    expect(await labels(1)).toEqual(['a=1', 'b=1']);
    const [pa, pb] = await folderProjects();
    expect(pa!.members.map((m) => m.docId)).toEqual([hex(1)]);
    expect(pb!.members.map((m) => m.docId).sort()).toEqual([hex(1), hex(2)]);
  });

  it('A5: a folder moved to another depth keeps its tag id and its project (notes and name)', async () => {
    await seed([doc(1, 'a/b/x.pdf'), doc(2, 'a/b/y.pdf'), doc(3, 'a/z.pdf')]);
    await org.syncFolders();
    const idB = (await store.readTaxonomy()).nodes.find((n) => n.label === 'a › b')!.id;
    const pb = (await folderProjects()).find((p) => p.folder === 'a/b')!;
    await store.projects.put({ ...pb, notes: 'my notes', name: 'Chapter 2' });
    for (const n of [1, 2]) await move(n, `b/${(await read(n)).path.split('/').pop()}`);
    const r = await org.syncFolders();
    expect(r.renamed).toEqual([{ from: 'a/b', to: 'b' }]);
    const node = (await store.readTaxonomy()).nodes.find((n) => n.id === idB)!;
    expect(node).toMatchObject({ label: 'b', folder: 'b' });
    expect(await labels(1)).toEqual(['b=1']);
    const ps = await folderProjects();
    expect(ps).toHaveLength(2);
    const moved = (await store.projects.get(pb.id))!;
    expect(moved).toMatchObject({ folder: 'b', status: 'active', notes: 'my notes', name: 'Chapter 2' });
    expect(moved.parentId).toBeUndefined();
  });

  it('A5b: a parent folder moved deeper carries its sub-folder along', async () => {
    await seed([doc(1, 'a/b/x.pdf'), doc(2, 'a/y.pdf')]);
    await org.syncFolders();
    const before = (await store.readTaxonomy()).nodes.filter((n) => n.origin === 'folder' && n.folder);
    await move(1, 'u/a/b/x.pdf');
    await move(2, 'u/a/y.pdf');
    const r = await org.syncFolders();
    expect(r.renamed).toEqual([{ from: 'a', to: 'u/a' }, { from: 'a/b', to: 'u/a/b' }]);
    const after = (await store.readTaxonomy()).nodes;
    for (const n of before) expect(after.find((m) => m.id === n.id)!.folder).toBe(`u/${n.folder}`);
  });

  it('A7: a folder whose name contains " › " keeps its tag id, and a second sync changes nothing', async () => {
    await seed([doc(1, 'A › B/x.pdf'), doc(2, 'A › B/y.pdf')]);
    await org.syncFolders();
    const id1 = (await store.readTaxonomy()).nodes.find((n) => n.label === 'A › B')!.id;
    expect((await org.syncFolders()).changeId).toBeNull();
    expect((await store.readTaxonomy()).nodes.find((n) => n.label === 'A › B')!.id).toBe(id1);
  });

  it('M8: two devices syncing the same library at different times write the same bytes', async () => {
    const bytes = async (at: string, device: string) => {
      const dir = await tempDir();
      try {
        const s = createLibraryStore({ rootPath: dir, deviceId: device });
        const o = createOrganizer({ store: s, deviceId: device, cacheTtlMs: 0, now: () => new Date(at) });
        await s.init();
        await s.writeTaxonomy(taxonomyFileSchema.parse({ nodes: [{ id: 'topic', label: 'Topic' }] }));
        for (const d of [doc(1, 'a/b/x.pdf'), doc(2, 'a/y.pdf', { aliasPaths: ['c/y.pdf'] })]) await s.documents.put(d);
        await o.syncFolders();
        return JSON.stringify([await s.readTaxonomy(), await s.documents.list(), await s.projects.list()]);
      } finally {
        await removeDir(dir);
      }
    };
    expect(await bytes('2027-05-05T00:00:00.000Z', 'dev-2')).toBe(await bytes('2026-03-03T00:00:00.000Z', 'dev-1'));
  });
});
