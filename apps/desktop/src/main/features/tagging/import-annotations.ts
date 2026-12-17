import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { addToIndex, cleanTags, indexNodes, isAnnotationFileName, matchTag, parseAnnotationFile, type AnnotationFile, type CleanTag } from '@rl/ai/tagging';
import { AppError, arxivIdOf, arxivLinks, bareDoi, TAG_META_MAX, type AnnotationImportCounts, type AnnotationImportResult, type DocumentId, type DocumentRecord, type TagMeta, type TaxonomyFile } from '@rl/core';
import { applyTaxonomyOps, type OrganizerStore } from '@rl/data';
import type { LibraryRuntime } from '../../library/library-runtime.js';
import type { MainServices } from '../../ipc/handlers/services.js';
import { inTaxonomyQueue } from '../../ai/review.js';
import { familyRoot } from '../vocab-pack/materialize.js';
import { loadPack } from '../vocab-pack/packs.js';
import { activeState } from '../vocab-pack/state.js';

/**
 * Import of annotation files (D-581): each file names its paper by arXiv id, DOI or document id (`doc:<id>`, D-637), never by file name; its tags join existing
 * nodes by the reuse-first rule (`match.ts`) or become new nodes (origin `import`, under the node of their `broader` tag when there
 * is one, else at the root). Tags the paper already carries are left alone. Everything is ONE logged change (undo restores the
 * library and the taxonomy), and a second import of the same files changes nothing.
 */
export const ANNOTATION_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const ANNOTATION_MAX_FILES = 2000;

interface Loaded {
  file: string;
  data: AnnotationFile;
}

/** Reads the annotation files of the given folders (their `*.json` files, no sub-folders, no `taxonomy*.json`) and files. */
export async function loadAnnotationFiles(paths: readonly string[]): Promise<{ files: Loaded[]; invalid: AnnotationImportCounts['invalid'] }> {
  const names: string[] = [];
  for (const p of paths) {
    const st = await stat(p).catch(() => null);
    if (st?.isDirectory()) {
      for (const e of (await readdir(p, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) if (e.isFile() && isAnnotationFileName(e.name)) names.push(path.join(p, e.name));
    } else if (st?.isFile() && isAnnotationFileName(path.basename(p))) names.push(p);
  }
  const files: Loaded[] = [];
  const invalid: AnnotationImportCounts['invalid'] = [];
  for (const f of names.slice(0, ANNOTATION_MAX_FILES)) {
    const file = path.basename(f);
    try {
      // The reason is a code the window words (`json`, `schema`, `size`, `read`): never the raw message of a parser.
      if ((await stat(f)).size > ANNOTATION_FILE_MAX_BYTES) {
        invalid.push({ file, reason: 'size' });
        continue;
      }
      const r = parseAnnotationFile(JSON.parse(await readFile(f, 'utf8')));
      if (r.ok) files.push({ file, data: r.file });
      else invalid.push({ file, reason: 'schema' });
    } catch (e) {
      invalid.push({ file, reason: e instanceof SyntaxError ? 'json' : 'read' });
    }
  }
  return { files, invalid };
}

/** A node the import creates: `ref` is a placeholder id (`new:<n>`) until the taxonomy write gives the real one. */
interface NewNode {
  ref: string;
  label: string;
  aliases: string[];
  definition?: string;
  /** Placeholder or real id of the parent (the node of the `broader` tag, or of the pack ancestor), or null: the root. */
  parent: string | null;
  /** `<packId>/<conceptId>`: the concept of the field vocabulary in use the node stands for. */
  pack?: string;
}
interface DocPlan {
  rec: DocumentRecord;
  arxivId: string | null;
  /** Tag id (real or placeholder) and its tag, for the tags to add. */
  add: Array<{ id: string; tag: CleanTag; broader: string | null }>;
}
export interface ImportPlan {
  counts: AnnotationImportCounts;
  docs: DocPlan[];
  nodes: NewNode[];
}

/** The field vocabulary in use, as the import needs it: its concepts and the root of the library each family hangs under. */
export interface ImportPack {
  packId: string;
  concepts: ReadonlyArray<{ id: string; family: string; label: string; labelIt?: string | undefined; aliases: readonly string[]; parent?: string | undefined }>;
  rootOf(family: string): string | null;
}

/**
 * The plan of an import against the records and the taxonomy. Pure. With a pack in use, an imported tag named like one of its concepts
 * (label, Italian label or alias, by the same reuse-first rule) joins the tag of that concept, or becomes that tag, linked to the concept,
 * under the tag of its nearest ancestor concept (else the family root): never a stray root next to the macro-area it belongs to.
 */
export function planImport(files: readonly Loaded[], invalid: AnnotationImportCounts['invalid'], records: readonly DocumentRecord[], tax: TaxonomyFile, pack?: ImportPack): ImportPlan {
  const counts: AnnotationImportCounts = { files: files.length + invalid.length, invalid: [...invalid], matched: 0, unmatched: [], newTags: 0, reusedTags: 0, alreadyPresent: 0, nodesToCreate: 0 };
  const byArxiv = new Map<string, DocumentRecord[]>();
  const byDoi = new Map<string, DocumentRecord[]>();
  const push = (m: Map<string, DocumentRecord[]>, k: string | null, r: DocumentRecord) => {
    if (k) m.set(k, [...(m.get(k) ?? []), r]);
  };
  for (const r of records) {
    if (r.missing) continue;
    push(byArxiv, arxivIdOf(r), r);
    push(byDoi, bareDoi(r.doi), r);
  }
  // Folder tags are never reused (D-658): they follow the folders, and the next sync would drop them from documents of other folders.
  const index = indexNodes(tax.nodes.filter((n) => n.origin !== 'folder'));
  const nodes: NewNode[] = [];
  // Concept -> its tag (real, or the placeholder of a node this import makes). The names of the taxonomy come first in the index.
  const packed = new Map<string, string>();
  const concept = new Map(pack?.concepts.map((c) => [c.id, c]));
  if (pack) {
    for (const n of tax.nodes) if (n.status !== 'deprecated' && n.pack?.startsWith(`${pack.packId}/`) && !packed.has(n.pack.slice(pack.packId.length + 1))) packed.set(n.pack.slice(pack.packId.length + 1), n.id);
    for (const c of pack.concepts) {
      const id = packed.get(c.id) ?? `pack:${c.id}`;
      addToIndex(index, { id, label: c.label, aliases: c.aliases });
      if (c.labelIt) addToIndex(index, { id, label: c.labelIt, aliases: [] });
    }
  }
  const packParent = (id: string): string | null => {
    for (let p = concept.get(id)?.parent, i = 0; p !== undefined && i < 8; p = concept.get(p)?.parent, i++) if (packed.has(p)) return packed.get(p)!;
    return pack!.rootOf(concept.get(id)!.family);
  };
  const docs = new Map<string, DocPlan>();
  for (const { file, data } of files) {
    const hits = new Map<string, DocumentRecord>();
    // A file that names its document by id (D-637) matches that document only: never another copy by arXiv id or DOI.
    if (data.docId) {
      const own = records.find((r) => r.id === data.docId && !r.missing);
      if (own) hits.set(own.id, own);
    } else for (const r of [...(data.arxivId ? (byArxiv.get(data.arxivId) ?? []) : []), ...(data.doi ? (byDoi.get(data.doi) ?? []) : [])]) hits.set(r.id, r);
    if (hits.size !== 1) {
      counts.unmatched.push({ file, paperId: data.paperId, reason: hits.size === 0 ? 'none' : 'ambiguous' });
      continue;
    }
    counts.matched++;
    const rec = [...hits.values()][0]!;
    const plan = docs.get(rec.id) ?? { rec, arxivId: data.arxivId ?? arxivIdOf(rec), add: [] };
    docs.set(rec.id, plan);
    const tags = cleanTags(data.tags, null).tags;
    const created = new Set<string>();
    const ids = tags.map((t) => {
      const id = matchTag(t, index);
      const cid = id?.startsWith('pack:') ? id.slice(5) : null;
      if (id !== null && cid === null) return id;
      if (cid !== null && packed.has(cid)) return packed.get(cid)!;
      const n: NewNode = { ref: `new:${nodes.length}`, label: t.label, aliases: t.synonyms, parent: null, ...(t.definition ? { definition: t.definition } : {}) };
      if (cid !== null) {
        n.parent = packParent(cid);
        n.pack = `${pack!.packId}/${cid}`;
        packed.set(cid, n.ref);
      }
      nodes.push(n);
      created.add(n.ref);
      addToIndex(index, { id: n.ref, label: n.label, aliases: n.aliases });
      return n.ref;
    });
    tags.forEach((t, i) => {
      const id = ids[i]!;
      const b = t.broader === undefined ? null : (ids[t.broader] ?? null);
      // A node created by this paper hangs under the node of its broader tag (resolved inside the paper, new nodes included).
      // A node of the pack keeps the place the pack gives it.
      const made = created.has(id) ? nodes.find((n) => n.ref === id)! : null;
      if (made && made.pack === undefined && b !== null && b !== id) made.parent = b;
      if (rec.tags.includes(id) || plan.add.some((a) => a.id === id)) {
        counts.alreadyPresent++;
        return;
      }
      if (id.startsWith('new:')) counts.newTags++;
      else counts.reusedTags++;
      plan.add.push({ id, tag: t, broader: b });
    });
  }
  counts.nodesToCreate = nodes.length;
  return { counts, docs: [...docs.values()].filter((d) => d.add.length > 0), nodes };
}

async function readAll(rt: LibraryRuntime, paths: readonly string[]): Promise<ImportPlan> {
  const { files, invalid } = await loadAnnotationFiles(paths);
  const tax = await rt.store.readTaxonomy();
  const state = await activeState(rt.store.dataDir);
  const loaded = state ? await loadPack(state.packId).catch(() => null) : null;
  const pack = state && loaded ? { packId: state.packId, concepts: loaded.concepts, rootOf: (f: string) => familyRoot(tax, state, f) } : undefined;
  return planImport(files, invalid, await rt.store.documents.list(), tax, pack);
}

export async function previewImport(rt: LibraryRuntime, paths: readonly string[]): Promise<AnnotationImportCounts> {
  return (await readAll(rt, paths)).counts;
}

export function runImport(s: MainServices, rt: LibraryRuntime, paths: readonly string[]): Promise<AnnotationImportResult> {
  return inTaxonomyQueue(rt, () => importNow(s, rt, paths));
}

async function importNow(s: MainServices, rt: LibraryRuntime, paths: readonly string[]): Promise<AnnotationImportResult> {
  const plan = await readAll(rt, paths);
  const result: AnnotationImportResult = { ...plan.counts, changeId: null, documentsChanged: 0, createdNodeIds: [] };
  if (plan.docs.length === 0) return result;
  const store = rt.store as OrganizerStore;
  const changeId = `chg-${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const cs = store.withChange({ changeId, summary: `Imported the tags of ${plan.docs.length} papers from annotation files` });
  const now = new Date().toISOString();
  const real = new Map<string, string>();
  if (plan.nodes.length > 0) {
    await cs.updateTaxonomy((cur) => {
      let next = cur;
      // Parents first: a node waits for the placeholder it hangs under.
      const left = [...plan.nodes];
      for (let guard = 0; left.length > 0 && guard <= plan.nodes.length; guard++) {
        for (let i = 0; i < left.length; ) {
          const n = left[i]!;
          const parent = n.parent === null ? null : n.parent.startsWith('new:') ? (real.get(n.parent) ?? undefined) : n.parent;
          // A parent placeholder not created yet: wait (a cycle falls back to the root after the last round).
          if (parent === undefined && guard < plan.nodes.length) {
            i++;
            continue;
          }
          const r = applyTaxonomyOps(next, [{ op: 'create', label: n.label, ...(parent ? { parents: [parent] } : {}), ...(n.aliases.length ? { aliases: n.aliases.slice(0, 20) } : {}) }], new Map(), now);
          next = r.taxonomy;
          const id = r.created[0]!.id;
          const node = next.nodes.find((x) => x.id === id)!;
          node.origin = 'import';
          if (n.pack) node.pack = n.pack;
          if (n.definition) node.definition = n.definition;
          real.set(n.ref, id);
          left.splice(i, 1);
        }
      }
      return next;
    });
  }
  const idOf = (id: string) => (id.startsWith('new:') ? real.get(id) : id);
  const written: DocumentId[] = [];
  const deviceId = (await s.settings.get()).deviceId;
  const side = (r: DocumentRecord) => ({ tagOrigin: r.tagOrigin ?? null, tagMeta: r.tagMeta ?? null, tagging: r.tagging ?? null });
  for (const d of plan.docs) {
    let before: ReturnType<typeof side> | null = null;
    const after = await cs.documents.update(d.rec.id as DocumentId, (cur) => {
      if (!cur) throw new AppError('NOT_FOUND', 'Unknown document');
      const tags = [...cur.tags];
      const tagOrigin = { ...cur.tagOrigin };
      const tagMeta: Record<string, TagMeta> = { ...cur.tagMeta };
      const added: Array<{ id: string; a: DocPlan['add'][number] }> = [];
      for (const a of d.add) {
        const id = idOf(a.id);
        if (!id || tags.includes(id)) continue;
        tags.push(id);
        tagOrigin[id] = 'import';
        added.push({ id, a });
      }
      if (added.length === 0) return cur;
      before = side(cur);
      for (const { id, a } of added) {
        if (Object.keys(tagMeta).length >= TAG_META_MAX && !tagMeta[id]) continue;
        const b = a.broader === null ? undefined : idOf(a.broader);
        const t = a.tag;
        tagMeta[id] = {
          relevance: t.relevance,
          model: 'import',
          at: now,
          ...(t.aspect ? { aspect: t.aspect } : {}),
          ...(t.role ? { role: t.role } : {}),
          ...(b && b !== id && tags.includes(b) ? { broader: b } : {}),
          ...(t.evidence ? { evidence: t.evidence } : {}),
        };
      }
      return {
        ...cur,
        tags,
        tagOrigin,
        tagMeta,
        tagging: { source: 'import', model: 'import', at: now, ...(d.arxivId ? { url: arxivLinks(d.arxivId).html } : {}) },
        updatedAt: now,
      };
    });
    if (before === null) continue;
    // The store logs the tags; their provenance, weights and tagging record are logged here so that undo restores them too.
    await cs.appendLog({ type: 'change', at: now, deviceId, actor: 'user', target: { kind: 'document', id: d.rec.id }, action: 'tags.update', before, after: side(after) });
    written.push(d.rec.id as DocumentId);
  }
  result.changeId = changeId;
  result.documentsChanged = written.length;
  result.createdNodeIds = [...real.values()];
  rt.organizer.invalidate();
  await rt.reindexDocuments(written).catch((e: unknown) => s.log.warn('index refresh after an annotation import failed', { error: e }));
  if (real.size > 0) s.emit('library:changed', { kind: 'taxonomy' });
  s.emit('library:changed', { kind: 'documents', ids: written.slice(0, 500) });
  return result;
}
