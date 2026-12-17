import { createHash } from 'node:crypto';
import { AppError, PROJECT_LIMITS, type DocumentRecord, type Project, type TaxonomyFile, type TaxonomyNode } from '@rl/core';
import { canonical } from '../store.js';
import { inChunks, type OrgCtx } from './common.js';

/**
 * Folders as tags and projects (D-645, D-646), a lazy chunk of the organizer. Each scan brings them in step with the paths of the documents:
 * - every document carries one tag per folder of its path and of its copies (`aliasPaths`): its own folders with relevance 1.0, each
 *   ancestor with 0.4 (the root none);
 * - a folder tag is a taxonomy node with origin `folder` that stores its folder (`folder`) and shows it joined by " › ", under one family
 *   root; the taxonomy service refuses to rename, merge or move it (D-657);
 * - every folder that holds documents (at any depth) has a project with origin `folder`, whose members are the documents of the folder
 *   and its sub-folders, hanging under the project of the parent folder. One archived by the user is left alone and never made again;
 *   one archived because its folder was gone comes back with the folder (D-656).
 * A folder that disappears while one that did not exist appears, holding most of its documents, is a rename or a move (at any depth):
 * tag and project keep their id.
 */

export const FOLDER_SEP = ' › ';
export const FOLDER_DIRECT = 1;
export const FOLDER_ANCESTOR = 0.4;
/** Label of the family root of the folder tags. */
export const FOLDER_ROOT_LABEL = 'Cartelle';

export const folderLabel = (folder: string): string => folder.split('/').join(FOLDER_SEP);
export const folderOfLabel = (label: string): string => label.split(FOLDER_SEP).join('/');

/** The folders of a document path, outermost first (`a/b/x.pdf` -> `a`, `a/b`); none for a file in the root. */
export function foldersOf(docPath: string): string[] {
  const parts = docPath.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

const parentOf = (folder: string): string | null => (folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null);
const depthOf = (folder: string): number => folder.split('/').length;
const lastPart = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);
const hashId = (prefix: string, text: string): string => `${prefix}-${createHash('sha256').update(text).digest('hex').slice(0, 10)}`;
const fresh = (base: string, taken: Set<string>): string => {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
};
const later = (a: string, b: string): string => (a < b ? b : a);

type Doc = Pick<DocumentRecord, 'id' | 'path' | 'addedAt' | 'tags' | 'tagMeta' | 'missing'> & { aliasPaths?: readonly string[] | undefined };

/** The folder chains of a document: its path and each copy of it elsewhere (`aliasPaths`, D-658), outermost folder first. */
const chainsOf = (d: Doc): string[][] => [d.path, ...(d.aliasPaths ?? [])].map(foldersOf);

/** Every folder of a document, true when it is a direct folder (of the file or of one of its copies). */
function foldersOfDoc(d: Doc): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const c of chainsOf(d)) c.forEach((f, i) => out.set(f, out.get(f) === true || i === c.length - 1));
  return out;
}

/** The folder a folder tag stands for: its own field (D-657); older nodes fall back to their label. */
export const folderOfNode = (n: Pick<TaxonomyNode, 'label' | 'folder'>): string => n.folder ?? folderOfLabel(n.label);

export interface FolderPlan {
  taxonomy: TaxonomyFile | null;
  /** Documents whose folder tags change: the next tags and weights. */
  docs: Map<string, { tags: string[]; tagMeta: DocumentRecord['tagMeta'] }>;
  /** Projects to write (new or changed). */
  projects: Project[];
  renamed: Array<{ from: string; to: string }>;
}

/**
 * What one sync changes. Pure and deterministic (D-660): every stamp comes from the documents (`addedAt`), never from the clock, so two
 * devices that sync the same library write the same bytes. Only the documents the scan finds hold a folder up; a missing one keeps the
 * tags of the folders that still exist and stays in its folder projects (shown there as missing), so a file that is away for a while
 * loses nothing.
 */
export function planFolderSync(tax: TaxonomyFile, docs: readonly Doc[], projects: readonly Project[]): FolderPlan {
  const live = docs.filter((d) => !d.missing);
  const wanted = new Set<string>();
  for (const d of live) for (const f of foldersOfDoc(d).keys()) wanted.add(f);

  // 1. Tags: the family root, the folder nodes by path, renames and moves, new and gone folders.
  const nodes = tax.nodes.map((n) => ({ ...n }));
  const folderNodes = nodes.filter((n) => n.origin === 'folder' && n.status !== 'deprecated');
  let root = folderNodes.find((n) => n.parents.length === 0);
  const byPath = new Map<string, TaxonomyNode>();
  for (const n of folderNodes) if (n !== root && !byPath.has(folderOfNode(n))) byPath.set(folderOfNode(n), n);
  const oldPath = new Map([...byPath].map(([p, n]) => [n.id, p]));
  const allFolderIds = new Set(nodes.filter((n) => n.origin === 'folder').map((n) => n.id));
  const takenIds = new Set(nodes.map((n) => n.id));
  const renamed: Array<{ from: string; to: string }> = [];
  const gone = [...byPath.keys()].filter((p) => !wanted.has(p)).sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : 1));
  const open = new Set([...wanted].filter((p) => !byPath.has(p)));
  for (const p of gone) {
    // A gone folder went where most of its documents went (D-656): each document's own folder sat `up` levels below it, so the new
    // place is `up` levels above the document's own folder now, at whatever depth that is.
    const node = byPath.get(p)!;
    const votes = new Map<string, number>();
    for (const d of live) {
      if (!d.tags.includes(node.id)) continue;
      const to = new Set<string>();
      for (const t of d.tags) {
        const q = oldPath.get(t);
        const m = d.tagMeta?.[t];
        if (q === undefined || m?.model !== 'folder' || m.relevance !== FOLDER_DIRECT || (q !== p && !q.startsWith(`${p}/`))) continue;
        const up = depthOf(q) - depthOf(p);
        for (const c of chainsOf(d)) {
          const f = c[c.length - 1 - up];
          if (f !== undefined && open.has(f)) to.add(f);
        }
      }
      for (const f of to) votes.set(f, (votes.get(f) ?? 0) + 1);
    }
    const best = [...votes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    byPath.delete(p);
    if (!best) continue;
    open.delete(best[0]);
    byPath.set(best[0], node);
    renamed.push({ from: p, to: best[0] });
  }
  if (wanted.size > 0 && !root) {
    root = { id: fresh('folders', takenIds), label: FOLDER_ROOT_LABEL, parents: [], aliases: [], implies: [], status: 'active', origin: 'folder', family: 'many' };
    nodes.push(root);
  }
  for (const p of [...open].sort()) {
    const node: TaxonomyNode = { id: fresh(hashId('folder', p), takenIds), label: folderLabel(p), parents: [], aliases: [], implies: [], status: 'active', origin: 'folder' };
    nodes.push(node);
    byPath.set(p, node);
  }
  // Path, label and place always follow the folder: a label edited outside the app comes back, a " › " in a folder name stays put.
  for (const [p, n] of byPath) {
    const parent = parentOf(p);
    n.folder = p;
    n.label = folderLabel(p);
    n.parents = [parent === null ? root!.id : byPath.get(parent)!.id];
  }
  const kept = new Set([...byPath.values()].map((n) => n.id));
  if (root && kept.size > 0) kept.add(root.id);
  const nextNodes = nodes.filter((n) => n.origin !== 'folder' || n.status === 'deprecated' || kept.has(n.id));
  const taxonomy = canonical(nextNodes) === canonical(tax.nodes) ? null : { ...tax, nodes: nextNodes };

  // 2. Documents: their folder tags and weights. A folder tag put by hand (no `folder` weight) stays while its folder exists (D-657).
  const docPlan: FolderPlan['docs'] = new Map();
  for (const d of docs) {
    const chain = [...foldersOfDoc(d)].flatMap(([f, direct]) => (byPath.has(f) ? [{ id: byPath.get(f)!.id, direct }] : []));
    const ids = chain.map((c) => c.id);
    const byHand = (t: string): boolean => kept.has(t) && d.tagMeta?.[t]?.model !== 'folder';
    const tags = [...new Set([...d.tags.filter((t) => !allFolderIds.has(t) || ids.includes(t) || byHand(t)), ...ids])];
    const meta: NonNullable<DocumentRecord['tagMeta']> = {};
    for (const [k, m] of Object.entries(d.tagMeta ?? {})) if (!allFolderIds.has(k) || ids.includes(k) || byHand(k)) meta[k] = m;
    chain.forEach(({ id, direct }) => {
      const relevance = direct ? FOLDER_DIRECT : FOLDER_ANCESTOR;
      if (meta[id]?.relevance !== relevance || meta[id]?.model !== 'folder') meta[id] = { relevance, model: 'folder', at: d.addedAt };
    });
    const tagMeta = Object.keys(meta).length > 0 ? meta : undefined;
    if (canonical(tags) !== canonical(d.tags) || canonical(tagMeta ?? null) !== canonical(d.tagMeta ?? null)) docPlan.set(d.id, { tags, tagMeta });
  }

  // 3. Projects: one per folder; members only ever change in folder projects.
  const byFolder = new Map<string, Project>();
  for (const p of projects) if (p.origin === 'folder' && p.folder !== undefined && !byFolder.has(p.folder)) byFolder.set(p.folder, p);
  const out = new Map<string, Project>();
  const defaultName = (f: string): string => {
    const same = [...wanted].some((g) => g !== f && lastPart(g).toLowerCase() === lastPart(f).toLowerCase());
    const taken = projects.some((p) => p.origin !== 'folder' && p.name.toLowerCase() === lastPart(f).toLowerCase());
    return (same || taken ? folderLabel(f) : lastPart(f)).slice(0, PROJECT_LIMITS.name);
  };
  // Renamed or moved folders carry their project along (renamed too, unless the user named it).
  for (const r of [...renamed].sort((a, b) => depthOf(a.from) - depthOf(b.from))) {
    const p = byFolder.get(r.from);
    if (!p || byFolder.has(r.to)) continue;
    byFolder.delete(r.from);
    const named = p.name === lastPart(r.from) || p.name === folderLabel(r.from);
    const moved: Project = { ...p, folder: r.to, ...(named ? { name: defaultName(r.to) } : {}) };
    byFolder.set(r.to, moved);
    out.set(p.id, moved);
  }
  const takenProjects = new Set(projects.map((p) => p.id));
  const membersOf = new Map<string, Doc[]>();
  for (const d of live) for (const f of foldersOfDoc(d).keys()) (membersOf.get(f) ?? membersOf.set(f, []).get(f)!).push(d);
  /** The newest `addedAt` among the documents of a folder: the deterministic "updated" stamp of its project. */
  const stampOf = (f: string, base: string): string => (membersOf.get(f) ?? []).reduce((s, d) => later(s, d.addedAt), base);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const awayIn = (docId: string, f: string): boolean => {
    const d = docById.get(docId);
    return d !== undefined && d.missing && foldersOfDoc(d).has(f);
  };
  for (const f of [...wanted].sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : 1))) {
    if (byFolder.has(f)) continue;
    const id = fresh(hashId('folder', f), takenProjects);
    const at = stampOf(f, '');
    byFolder.set(f, { schemaVersion: 1, id, revision: 0, kind: 'project', origin: 'folder', folder: f, name: defaultName(f), description: '', status: 'active', members: [], notes: '', readingPlan: [], createdAt: at, updatedAt: at });
  }
  for (const [f, p0] of byFolder) {
    // An archive by the user is never undone; one by the sync (its folder was gone) is, when the folder comes back (D-656).
    if (p0.status === 'archived' && (p0.archivedReason !== 'folder-gone' || !wanted.has(f))) continue;
    let p = out.get(p0.id) ?? p0;
    if (!wanted.has(f)) {
      // The folder is gone: its project is archived (members kept), as the user would, and marked as archived by the sync.
      out.set(p.id, { ...p, status: 'archived', archivedFrom: p.status, archivedReason: 'folder-gone' });
      continue;
    }
    if (p.status === 'archived') {
      const { archivedFrom, archivedReason: _gone, ...rest } = p;
      p = { ...rest, status: archivedFrom && archivedFrom !== 'archived' ? archivedFrom : 'active' };
    }
    const docsOf = (membersOf.get(f) ?? []).slice(0, PROJECT_LIMITS.members);
    const keep = new Set([...docsOf.map((d) => d.id), ...p.members.filter((m) => awayIn(m.docId, f)).map((m) => m.docId)]);
    const have = new Set(p.members.map((m) => m.docId));
    const members = [...p.members.filter((m) => keep.has(m.docId)), ...docsOf.filter((d) => !have.has(d.id)).map((d) => ({ docId: d.id, addedAt: d.addedAt }))].slice(0, PROJECT_LIMITS.members);
    const readingPlan = p.readingPlan.filter((i) => keep.has(i.docId));
    const parent = parentOf(f);
    const parentId = parent === null ? undefined : byFolder.get(parent)?.id;
    const { parentId: _old, ...rest } = p;
    const next: Project = { ...rest, members, readingPlan, ...(parentId ? { parentId } : {}) };
    if (canonical(next) !== canonical(p0)) out.set(p.id, { ...next, updatedAt: stampOf(f, p0.updatedAt) });
  }
  return { taxonomy, docs: docPlan, projects: [...out.values()], renamed };
}

/**
 * Brings the folder tags and projects in step with the documents as ONE logged change (undoable from the History). Runs under the
 * organizer's queue (the caller). Returns the documents to reindex; null change id when nothing changed.
 */
export async function syncFolders(ctx: OrgCtx): Promise<{ changeId: string | null; reindex: string[]; renamed: FolderPlan['renamed']; projects: string[] }> {
  const store = ctx.store;
  const [tax, records, projects] = await Promise.all([store.readTaxonomy(), store.documents.list(), store.projects.list()]);
  const now = ctx.now().toISOString();
  const plan = planFolderSync(tax, records, projects);
  if (!plan.taxonomy && plan.docs.size === 0 && plan.projects.length === 0) return { changeId: null, reindex: [], renamed: [], projects: [] };
  const changeId = ctx.newChangeId();
  // Logged as the app's own change (D-659): the History shows it but offers no undo, since the next scan would redo it.
  const cs = (store.withActor?.('system') ?? store).withChange({ changeId, summary: 'Folder tags and projects follow the folders' });
  // New nodes first, so that no document points to a tag that does not exist yet; gone nodes are dropped after the documents.
  if (plan.taxonomy) {
    const nextIds = new Set(plan.taxonomy.nodes.map((n) => n.id));
    await cs.writeTaxonomy({ ...plan.taxonomy, nodes: [...plan.taxonomy.nodes, ...tax.nodes.filter((n) => !nextIds.has(n.id))] });
  }
  await inChunks([...plan.docs], 8, async ([id, p]) => {
    let before: DocumentRecord['tagMeta'] | null = null;
    let wrote = false;
    await cs.documents.update(id, (cur) => {
      if (!cur) throw new AppError('NOT_FOUND', 'Unknown document', { docId: id });
      before = cur.tagMeta ?? null;
      wrote = true;
      const { tagMeta: _m, ...rest } = cur;
      return { ...rest, tags: p.tags, ...(p.tagMeta ? { tagMeta: p.tagMeta } : {}) };
    });
    if (wrote && canonical(before) !== canonical(p.tagMeta ?? null)) {
      await cs.appendLog({ type: 'change', at: now, deviceId: ctx.deviceId, actor: 'system', target: { kind: 'document', id }, action: 'tags.update', before: { tagMeta: before }, after: { tagMeta: p.tagMeta ?? null } });
    }
  });
  if (plan.taxonomy) await cs.writeTaxonomy(plan.taxonomy);
  for (const p of plan.projects) await cs.projects.put(p);
  ctx.invalidate();
  return { changeId, reindex: [...plan.docs.keys()], renamed: plan.renamed, projects: plan.projects.map((p) => p.id) };
}
