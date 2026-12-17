import {
  AppError,
  documentRecordSchema,
  documentTypeSchema,
  projectSchema,
  taxonomyFileSchema,
  taxonomyNodeSchema,
  venueSchema,
  type ChangeEntry,
  type DocumentRecord,
  type Project,
  type TaxonomyFile,
} from '@rl/core';
import { canonical, logValue } from '../store.js';
import { clip, inChunks, type DocInfo, type OrgCtx } from './common.js';
import { assertAcyclic } from './taxonomy-ops.js';
import { affectedNodeIds, docsWithAnyTag } from './taxonomy-view.js';

type Rec = Record<string, unknown>;

interface Group {
  changeId: string;
  /** Position in the chronological order of groups. */
  order: number;
  at: string;
  deviceId: string;
  actor: ChangeEntry['actor'];
  entries: ChangeEntry[];
  undoOf?: string;
  summary?: string;
  /** Possibly missing entries (the log was read from its middle): never reverted (D-182). */
  partial: boolean;
}

export interface HistoryItem {
  changeId: string;
  at: string;
  deviceId: string;
  actor: ChangeEntry['actor'];
  kind: 'change' | 'undo' | 'redo';
  action: string;
  summary: string;
  counts: { documents: number; taxonomy: number; projects: number };
  undoable: boolean;
  undone: boolean;
  mine: boolean;
  /** The recorded entries may be incomplete (very large log, oldest lines not read): shown, never undone. */
  incomplete: boolean;
}

export interface HistoryResult {
  target: string;
  changeId: string;
  summary: string;
  documentsChanged: number;
  /** The documents this change rewrote. */
  docIds: string[];
  /** Documents whose search-index entry must be refreshed. */
  reindex: string[];
  touched: { documents: boolean; taxonomy: boolean; projects: boolean };
}

const SUPPORTED = new Set(['tags.update', 'document.fields', 'ai.review', 'taxonomy.update', 'project.create', 'project.update', 'project.remove']);
const conflict = (what: string, details: Rec = {}) => new AppError('CONFLICT', `${what} changed since; the change cannot be reverted safely`, { conflict: 'changed', ...details });
const partialGroup = (changeId: string) => new AppError('CONFLICT', 'This change is only partly in the log that could be read; it cannot be reverted', { conflict: 'partial', reason: 'partial-group', changeId });
const obj = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});

/** ---------------- pure inverses: each checks the current state against the entry's `after` ---------------- */

const sameSet = (a: unknown, b: unknown) => canonical([...(Array.isArray(a) ? a : [])].sort()) === canonical([...(Array.isArray(b) ? b : [])].sort());

/**
 * The change log is synced between devices and can be edited by hand: an entry is untrusted input. Undo only ever
 * writes the user-owned fields below (never a path, id, hash, alias path, AI field or legacy leftovers), and the
 * result is validated with the schema of the file before anything is written.
 */
/** Fields a `tags.update` entry may carry besides `tags`. */
const TAG_SIDE_FIELDS = ['tagOrigin', 'mainTags', 'tagMeta', 'tagging'] as const;
const DOCUMENT_RESTORABLE = new Set<string>(['title', 'authors', 'year', 'type', 'ref', 'doi', 'arxivId', 'userDescription', 'study', 'extracted', 'publication', 'tags']);
/** AI fields a review decision changes (`ai.review` entries hold the whole field before and after, or null when absent). */
const AI_RESTORABLE = new Set<string>(['summary', 'description', 'keywords', 'synonyms', 'suggestedTags', 'suggestedNewTags', 'relations']);
const PROJECT_RESTORABLE = new Set<string>(['kind', 'name', 'description', 'status', 'members', 'notes', 'readingPlan', 'archivedFrom', 'archivedReason', 'folder', 'parentId']);

const invalidEntry = (what: string, details: Rec = {}) => new AppError('SCHEMA_INVALID', `A recorded change of ${what} is not valid; it cannot be reverted`, { conflict: 'invalid-entry', ...details });

function checkKeys(rec: Rec, allowed: ReadonlySet<string>, what: string): void {
  for (const key of Object.keys(rec)) if (!allowed.has(key)) throw invalidEntry(what, { field: key });
}

/** Restores the logged fields; `current` must hold exactly the logged `after` values. */
function restoreFields(current: Rec, entry: ChangeEntry, id: string, allowed: ReadonlySet<string>, what: string): void {
  const before = obj(entry.before);
  const after = obj(entry.after);
  checkKeys(before, allowed, what);
  checkKeys(after, allowed, what);
  for (const key of Object.keys(after)) {
    if (canonical(logValue(key, current[key])) !== canonical(after[key])) throw conflict('A document', { id, field: key });
  }
  for (const key of Object.keys(before)) {
    const v = before[key];
    if (v === null && (key === 'extracted' || key === 'archivedFrom' || key === 'archivedReason' || key === 'folder' || key === 'parentId')) delete current[key];
    else current[key] = v;
  }
}

export function restoreDocument(cur: DocumentRecord, entries: readonly ChangeEntry[], now: string): DocumentRecord {
  const next = structuredClone(cur) as unknown as Rec;
  for (const e of entries) {
    if (e.target.id !== undefined && e.target.id !== cur.id) throw invalidEntry('a document', { id: cur.id });
    if (e.action === 'tags.update') {
      const before = obj(e.before);
      const after = obj(e.after);
      checkKeys(before, new Set(['tags', ...TAG_SIDE_FIELDS]), 'a document');
      // An entry holds the tags, and/or the hand-fixed main values (D-521) or the tag weights (D-577) that went with them; each part is checked and restored on its own.
      if ('tags' in before || 'tags' in after || !TAG_SIDE_FIELDS.some((k) => k in before || k in after)) {
        if (!sameSet(next['tags'], after['tags'])) throw conflict('The tags of a document', { id: cur.id });
        next['tags'] = before['tags'];
      }
      // The provenance of the tags (D-494) goes back with them; null = no provenance recorded.
      if ('tagOrigin' in before) {
        if (before['tagOrigin'] === null) delete next['tagOrigin'];
        else next['tagOrigin'] = before['tagOrigin'];
      }
      // Weights and tagging record of the tags (D-577): restored like the provenance; null = absent.
      for (const k of ['tagMeta', 'tagging'] as const) {
        if (!(k in before)) continue;
        if (before[k] === null) delete next[k];
        else next[k] = before[k];
      }
      if ('mainTags' in before || 'mainTags' in after) {
        if (canonical(next['mainTags'] ?? null) !== canonical(after['mainTags'] ?? null)) throw conflict('The fixed values of a document', { id: cur.id });
        if (before['mainTags'] === null || before['mainTags'] === undefined) delete next['mainTags'];
        else next['mainTags'] = before['mainTags'];
      }
    } else if (e.action === 'ai.review') {
      const before = obj(obj(e.before)['ai']);
      const after = obj(obj(e.after)['ai']);
      checkKeys(before, AI_RESTORABLE, 'a document');
      checkKeys(after, AI_RESTORABLE, 'a document');
      const ai = obj(next['ai']);
      for (const key of Object.keys(after)) if (canonical(logValue(key, ai[key])) !== canonical(after[key])) throw conflict('An AI field of a document', { id: cur.id, field: key });
      for (const key of Object.keys(before)) {
        if (before[key] === null) delete ai[key];
        else ai[key] = before[key];
      }
      next['ai'] = ai;
    } else restoreFields(next, e, cur.id, DOCUMENT_RESTORABLE, 'a document');
  }
  next['updatedAt'] = now;
  const parsed = documentRecordSchema.safeParse(next);
  if (!parsed.success) throw invalidEntry('a document', { id: cur.id });
  // Identity never moves: whatever the entries held, these are still the record's own.
  const withoutReviewed = (ai: unknown) => Object.fromEntries(Object.entries(obj(ai)).filter(([k]) => !AI_RESTORABLE.has(k)));
  const reviewed = entries.some((e) => e.action === 'ai.review');
  for (const k of ['id', 'path', 'hash', 'aliasPaths', 'ai', 'legacy'] as const) {
    const a = (parsed.data as unknown as Rec)[k];
    const b = (cur as unknown as Rec)[k];
    // A review entry may change the reviewable AI fields and nothing else of `ai`.
    if (canonical(k === 'ai' && reviewed ? withoutReviewed(a) : a) !== canonical(k === 'ai' && reviewed ? withoutReviewed(b) : b)) throw invalidEntry('a document', { id: cur.id, field: k });
  }
  return parsed.data;
}

/** A change the app makes to follow the library (the folder sync, D-659): not undoable, since the next scan would redo it. */
const bySync = (g: { actor: string }): boolean => g.actor === 'system';

/** A change's summary without the Undo/Redo words that reverting it put in front. */
export const baseSummary = (summary: string): string => summary.replace(/^(?:(?:Undo|Redo): )+/, '');

export function restoreProject(cur: Project | null, entries: readonly ChangeEntry[], id: string, now: string): Project | null {
  let state: Rec | null = cur ? (structuredClone(cur) as unknown as Rec) : null;
  for (const e of entries) {
    if (e.target.id !== undefined && e.target.id !== id) throw invalidEntry('a project', { id });
    if (e.action === 'project.create') {
      const created = obj(obj(e.after)['project']);
      if (created['id'] !== id) throw invalidEntry('a project', { id });
      // Same content as when it was created (revision and timestamp aside): nothing was added or edited afterwards.
      const strip = (p: Rec) => canonical({ ...p, revision: undefined, updatedAt: undefined });
      if (state === null || strip(state) !== strip(created)) throw conflict('A project', { id });
      state = null;
    } else if (e.action === 'project.remove') {
      if (state !== null) throw conflict('A project', { id });
      const old = obj(obj(e.before)['project']);
      const ok = projectSchema.safeParse(old);
      if (!ok.success || ok.data.id !== id) throw invalidEntry('a project', { id });
      state = structuredClone(old);
    } else {
      if (state === null) throw conflict('A project', { id });
      restoreFields(state, e, id, PROJECT_RESTORABLE, 'a project');
    }
  }
  if (state === null) return null;
  state['updatedAt'] = now;
  const parsed = projectSchema.safeParse(state);
  if (!parsed.success || parsed.data.id !== id) throw invalidEntry('a project', { id });
  return parsed.data;
}

const LISTS = ['nodes', 'documentTypes', 'venues'] as const;
const ITEM_SCHEMAS = { nodes: taxonomyNodeSchema, documentTypes: documentTypeSchema, venues: venueSchema } as const;

/** What `restoreTaxonomy` needs to know about the documents to leave no orphan tag behind. */
export interface TaxonomyRestoreCheck {
  /** Documents that carry the node directly now. */
  docsWith(nodeId: string): Array<{ id: string; updatedAt: string }>;
  /** Documents this same undo restores (their tags go back to what they were before the change). */
  restoring: ReadonlySet<string>;
  /** Documents an unwinding run (D-504) already put back to the state right after this change: their newer `updatedAt` is the unwind's own. */
  settled?: ReadonlySet<string>;
}

const inUse = (id: string, details: Rec = {}) => new AppError('CONFLICT', 'A tag the undo would remove is in use; the change cannot be reverted safely', { conflict: 'in-use', id, ...details });

export function restoreTaxonomy(cur: TaxonomyFile, entries: readonly ChangeEntry[], check?: TaxonomyRestoreCheck): TaxonomyFile {
  const next = structuredClone(cur);
  const readded: Array<{ id: string; at: string }> = [];
  for (const e of entries) {
    const before = obj(e.before);
    const after = obj(e.after);
    for (const key of LISTS) {
      const afterItems = obj(after[key]);
      const beforeItems = obj(before[key]);
      const list = next[key] as Array<{ id: string }>;
      for (const id of Object.keys(afterItems)) {
        const at = list.findIndex((x) => x.id === id);
        if (canonical(at >= 0 ? list[at] : null) !== canonical(afterItems[id])) throw conflict('The taxonomy', { id });
      }
      for (const id of Object.keys(afterItems)) {
        const at = list.findIndex((x) => x.id === id);
        const old = beforeItems[id];
        if (old === null || old === undefined) {
          if (at >= 0) list.splice(at, 1);
        } else {
          const parsed = ITEM_SCHEMAS[key].safeParse(old);
          if (!parsed.success || parsed.data.id !== id) throw invalidEntry('the taxonomy', { id });
          if (at >= 0) list[at] = parsed.data;
          else {
            list.push(parsed.data);
            if (key === 'nodes') readded.push({ id, at: e.at });
          }
        }
      }
    }
  }
  const order = entries.map((e) => obj(e.before)['nodeOrder']).find((o) => Array.isArray(o)) as unknown[] | undefined;
  if (order) {
    const pos = new Map(order.map((id, i) => [id, i] as const));
    const idx = new Map(next.nodes.map((n, i) => [n.id, i] as const));
    next.nodes = [...next.nodes].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || (idx.get(a.id) as number) - (idx.get(b.id) as number));
  }
  for (const e of entries) {
    const afterD = obj(e.after)['distinct'];
    if (afterD === undefined) continue;
    if (canonical(cur.distinct ?? []) !== canonical(afterD)) throw conflict('The taxonomy', { field: 'distinct' });
    const old = obj(e.before)['distinct'];
    if (Array.isArray(old) && old.length > 0) next.distinct = old as never;
    else delete next.distinct;
  }
  if (!taxonomyFileSchema.safeParse(next).success) throw invalidEntry('the taxonomy');

  // No orphan tags: a node the undo removes must be unused and unreferenced.
  const nextIds = new Set(next.nodes.map((n) => n.id));
  for (const { id } of cur.nodes) {
    if (nextIds.has(id)) continue;
    const referencedBy = next.nodes.filter((m) => m.parents.includes(id) || m.implies.includes(id)).map((m) => m.id);
    const docs = (check?.docsWith(id) ?? []).filter((d) => !check?.restoring.has(d.id));
    if (referencedBy.length > 0 || docs.length > 0) throw inUse(id, { documents: docs.length, referencedBy: referencedBy.slice(0, 20) });
  }
  // Undoing a merge brings the old node back: documents that received the surviving node since stay on it, which a
  // plain undo cannot tell apart from the ones that had it before; refuse rather than guess.
  for (const r of readded) {
    const into = cur.nodes.find((n) => n.mergedFrom?.includes(r.id));
    if (!into) continue;
    const later = (check?.docsWith(into.id) ?? []).filter((d) => !check?.restoring.has(d.id) && !check?.settled?.has(d.id) && d.updatedAt >= r.at);
    if (later.length > 0) throw inUse(into.id, { documents: later.length, merged: r.id });
  }
  // The restored links must not close a cycle with what changed since.
  for (const field of ['parents', 'implies'] as const) {
    try {
      assertAcyclic(next.nodes, field);
    } catch (e) {
      throw new AppError('CONFLICT', 'Reverting this change would make the taxonomy circular', { conflict: 'cycle', field, ...(e instanceof AppError ? { id: e.details?.['id'] } : {}) });
    }
  }
  return next;
}

/** ------------------------------------------- the service ------------------------------------------- */

export class HistoryService {
  constructor(private readonly c: OrgCtx) {}

  private cached: { sig: string; groups: Group[] } | null = null;

  /** Drops the cached groups (after a write of ours). */
  invalidate(): void {
    this.cached = null;
  }

  /** Groups of the change log; re-read only when a log file changed (size/mtime) or this process wrote. */
  private async groups(): Promise<Group[]> {
    const sig = (await this.c.store.logSignature?.().catch(() => undefined)) ?? null;
    if (sig !== null && this.cached && this.cached.sig === sig) return this.cached.groups;
    const groups = await this.readGroups();
    this.cached = sig === null ? null : { sig, groups };
    return groups;
  }

  private async readGroups(): Promise<Group[]> {
    const report = this.c.store.readLogReport ? await this.c.store.readLogReport({ type: 'change' }) : { entries: await this.c.store.readLog({ type: 'change' }), partialChangeIds: new Set<string>() };
    const entries = report.entries.filter((e): e is ChangeEntry => e.type === 'change' && e.changeId !== undefined);
    const byId = new Map<string, Group>();
    for (const e of entries) {
      const id = e.changeId as string;
      let g = byId.get(id);
      if (!g) {
        g = { changeId: id, order: byId.size, at: e.at, deviceId: e.deviceId, actor: e.actor, entries: [], partial: report.partialChangeIds.has(id), ...(e.undoOf ? { undoOf: e.undoOf } : {}), ...(e.summary ? { summary: e.summary } : {}) };
        byId.set(id, g);
      }
      // Only one entry of a group carries the summary and `undoOf` (D-179): take them from whichever has them.
      if (e.summary && !g.summary) g.summary = e.summary;
      if (e.undoOf && !g.undoOf) g.undoOf = e.undoOf;
      g.entries.push(e);
    }
    return [...byId.values()];
  }

  /** Per group: how deep in an undo chain it is, and whether a later (still standing) undo reverted it. */
  private analyse(groups: Group[]) {
    const byId = new Map(groups.map((g) => [g.changeId, g]));
    const undoers = new Map<string, Group[]>();
    for (const g of groups) if (g.undoOf) undoers.set(g.undoOf, [...(undoers.get(g.undoOf) ?? []), g]);
    const depth = new Map<string, number>();
    const depthOf = (g: Group): number => {
      let d = 0;
      let cur: Group | undefined = g;
      for (let guard = 0; cur?.undoOf && guard < 100_000; guard++) {
        d++;
        cur = byId.get(cur.undoOf);
      }
      depth.set(g.changeId, d);
      return d;
    };
    const memo = new Map<string, boolean>();
    // Later groups first: whether X is undone only depends on groups after it.
    for (const g of [...groups].sort((a, b) => b.order - a.order)) {
      memo.set(g.changeId, (undoers.get(g.changeId) ?? []).some((x) => memo.get(x.changeId) === false));
      depthOf(g);
    }
    return { byId, undoers, depth, undone: memo };
  }

  /** Items plus what `undo` / `redo` without an id would do now (same rule, so the buttons never lie). */
  async view(limit = 50): Promise<{ items: HistoryItem[]; canUndo: boolean; canRedo: boolean }> {
    const groups = await this.groups();
    const a = this.analyse(groups);
    return { items: await this.list(limit), canUndo: this.defaultUndo(groups, a) !== undefined, canRedo: this.defaultRedo(groups, a) !== undefined };
  }

  private defaultUndo(groups: Group[], a: ReturnType<HistoryService['analyse']>): Group | undefined {
    return [...groups].reverse().find((x) => x.deviceId === this.c.deviceId && !x.partial && (a.depth.get(x.changeId) ?? 0) === 0 && !a.undone.get(x.changeId) && !bySync(x) && x.entries.every((e) => SUPPORTED.has(e.action)));
  }

  private defaultRedo(groups: Group[], a: ReturnType<HistoryService['analyse']>): Group | undefined {
    const lastChange = [...groups].reverse().find((x) => x.deviceId === this.c.deviceId && (a.depth.get(x.changeId) ?? 0) === 0);
    return [...groups].reverse().find((x) => x.deviceId === this.c.deviceId && !x.partial && (a.depth.get(x.changeId) ?? 0) === 1 && a.undone.get(x.changeId) === false && x.order > (lastChange?.order ?? -1));
  }

  async list(limit = 50): Promise<HistoryItem[]> {
    const groups = await this.groups();
    const a = this.analyse(groups);
    return [...groups]
      .sort((x, y) => y.order - x.order)
      .slice(0, limit)
      .map((g) => {
        const d = a.depth.get(g.changeId) ?? 0;
        const undone = a.undone.get(g.changeId) ?? false;
        const actions = new Set(g.entries.map((e) => e.action));
        const action = d > 0 ? (d % 2 === 1 ? 'history.undo' : 'history.redo') : actions.has('taxonomy.update') ? 'taxonomy.update' : actions.has('ai.review') ? 'ai.review' : ([...actions].find((x) => x.startsWith('project.')) ?? (actions.has('document.fields') ? 'document.fields' : (g.entries[0]?.action ?? 'unknown')));
        return {
          changeId: g.changeId,
          at: g.at,
          deviceId: g.deviceId,
          actor: g.actor,
          kind: d === 0 ? ('change' as const) : d % 2 === 1 ? ('undo' as const) : ('redo' as const),
          action,
          // An undo or redo shows the change it reverts: `kind` already says which.
          summary: d > 0 ? baseSummary(g.summary ?? describe(g)) : (g.summary ?? describe(g)),
          counts: {
            documents: new Set(g.entries.filter((e) => e.target.kind === 'document').map((e) => e.target.id)).size,
            taxonomy: g.entries.filter((e) => e.target.kind === 'taxonomy').length,
            projects: new Set(g.entries.filter((e) => e.target.kind === 'project').map((e) => e.target.id)).size,
          },
          undoable: !g.partial && !undone && !bySync(g) && g.entries.every((e) => SUPPORTED.has(e.action)),
          undone,
          mine: g.deviceId === this.c.deviceId,
          incomplete: g.partial,
        };
      });
  }

  async undo(changeId?: string, settled?: ReadonlySet<string>): Promise<HistoryResult> {
    const groups = await this.groups();
    const a = this.analyse(groups);
    let g: Group | undefined;
    if (changeId !== undefined) {
      g = a.byId.get(changeId);
      if (!g) throw new AppError('NOT_FOUND', 'Unknown change', { changeId });
      if (a.undone.get(g.changeId)) throw new AppError('CONFLICT', 'This change was already undone', { conflict: 'already-undone', changeId });
      if (bySync(g)) throw new AppError('CONFLICT', 'The next scan would redo this change', { conflict: 'by-sync', changeId });
    } else {
      g = this.defaultUndo(groups, a);
      if (!g) throw new AppError('NOT_FOUND', 'Nothing to undo');
    }
    return this.revert(g, a.depth.get(g.changeId) === 0 ? 'Undo' : 'Redo', settled);
  }

  async redo(changeId?: string): Promise<HistoryResult> {
    const groups = await this.groups();
    const a = this.analyse(groups);
    let u: Group | undefined;
    if (changeId !== undefined) {
      const g = a.byId.get(changeId);
      if (!g) throw new AppError('NOT_FOUND', 'Unknown change', { changeId });
      if (a.undone.get(g.changeId)) u = (a.undoers.get(g.changeId) ?? []).find((x) => a.undone.get(x.changeId) === false);
      else if ((a.depth.get(g.changeId) ?? 0) % 2 === 1) u = g;
    } else {
      u = this.defaultRedo(groups, a);
    }
    if (!u) throw new AppError('NOT_FOUND', 'Nothing to redo');
    const res = await this.revert(u, 'Redo');
    return { ...res, target: u.undoOf ?? u.changeId };
  }

  /** Applies the inverse of `g` as a new change group (itself undoable). Nothing is written if anything conflicts. */
  private async revert(g: Group, word: 'Undo' | 'Redo', settled?: ReadonlySet<string>): Promise<HistoryResult> {
    if (g.partial) throw partialGroup(g.changeId);
    if (!g.entries.every((e) => SUPPORTED.has(e.action))) throw new AppError('INVALID_REQUEST', 'This change cannot be undone', { changeId: g.changeId });
    const now = this.c.now().toISOString();
    const entries = [...g.entries].reverse();
    const store = this.c.store;

    const docEntries = new Map<string, ChangeEntry[]>();
    const projEntries = new Map<string, ChangeEntry[]>();
    const taxEntries: ChangeEntry[] = [];
    for (const e of entries) {
      if (e.target.kind === 'document' && e.target.id) docEntries.set(e.target.id, [...(docEntries.get(e.target.id) ?? []), e]);
      else if (e.target.kind === 'project' && e.target.id) projEntries.set(e.target.id, [...(projEntries.get(e.target.id) ?? []), e]);
      else if (e.target.kind === 'taxonomy') taxEntries.push(e);
    }

    // 1. Check everything against the current state (in memory): all or nothing.
    const taxBefore = taxEntries.length > 0 ? await store.readTaxonomy() : null;
    let taxCheck: TaxonomyRestoreCheck | undefined;
    if (taxBefore) {
      const infos = await this.c.docInfos(true);
      const byNode = new Map<string, Array<{ id: string; updatedAt: string }>>();
      for (const d of infos) for (const t of new Set(d.tags)) byNode.set(t, [...(byNode.get(t) ?? []), { id: d.id, updatedAt: d.updatedAt }]);
      taxCheck = { docsWith: (id) => byNode.get(id) ?? [], restoring: new Set(docEntries.keys()), ...(settled ? { settled } : {}) };
      restoreTaxonomy(taxBefore, taxEntries, taxCheck);
    }
    const projFinal = new Map<string, Project | null>();
    for (const [id, es] of projEntries) projFinal.set(id, restoreProject(await store.projects.get(id), es, id, now));
    const docs = [...docEntries.keys()];
    await inChunks(docs, 16, async (id) => {
      const cur = await store.documents.get(id);
      if (!cur) throw conflict('A document', { id });
      restoreDocument(cur, docEntries.get(id) as ChangeEntry[], now);
    });

    // 2. Apply, each write re-checked inside the store's queue for its file.
    const changeId = this.c.newChangeId();
    // The log line says what was done ("Undo: X"); the answer says what it was done to ("X"), and the caller adds its own
    // word. Reverting a revert names the first change again, so the words never pile up ("Redo: Undo: X").
    const subject = baseSummary(g.summary ?? describe(g));
    const cs = store.withChange({ changeId, summary: clip(`${word}: ${subject}`), undoOf: g.changeId });
    await inChunks(docs, 8, async (id) => {
      await cs.documents.update(id, (cur) => {
        if (!cur) throw conflict('A document', { id });
        return restoreDocument(cur, docEntries.get(id) as ChangeEntry[], now);
      });
    });
    // The store logs tag changes itself; the AI review fields it does not know: their inverse is logged here, so that
    // the undo is itself undoable (redo) as part of the same group.
    for (const id of docs) {
      for (const e of docEntries.get(id) as ChangeEntry[]) {
        if (e.action === 'ai.review') await cs.appendLog({ type: 'change', at: now, deviceId: this.c.deviceId, actor: e.actor, target: { kind: 'document', id }, action: 'ai.review', before: e.after, after: e.before });
      }
    }
    // Likewise the hand-fixed main values (D-521): the inverse is logged here so that a redo brings them back.
    for (const id of docs) {
      for (const e of docEntries.get(id) as ChangeEntry[]) {
        if (e.action === 'tags.update' && ('mainTags' in obj(e.before) || 'mainTags' in obj(e.after))) {
          await cs.appendLog({ type: 'change', at: now, deviceId: this.c.deviceId, actor: e.actor, target: { kind: 'document', id }, action: 'tags.update', before: { mainTags: obj(e.after)['mainTags'] ?? null }, after: { mainTags: obj(e.before)['mainTags'] ?? null } });
        }
        // And the tag weights (D-577), logged by whoever wrote them.
        const side = ['tagOrigin', 'tagMeta', 'tagging'].filter((k) => !('tags' in obj(e.before)) && k in obj(e.before));
        if (e.action === 'tags.update' && side.length > 0) {
          const pick = (r: Rec) => Object.fromEntries(side.map((k) => [k, r[k] ?? null]));
          await cs.appendLog({ type: 'change', at: now, deviceId: this.c.deviceId, actor: e.actor, target: { kind: 'document', id }, action: 'tags.update', before: pick(obj(e.after)), after: pick(obj(e.before)) });
        }
      }
    }
    for (const [id, es] of projEntries) {
      if (projFinal.get(id) === null) await cs.projects.remove(id);
      else await cs.projects.update(id, (cur) => restoreProject(cur, es, id, now) ?? (cur as Project));
    }
    if (taxEntries.length > 0) await cs.updateTaxonomy((cur) => restoreTaxonomy(cur, taxEntries, taxCheck));
    this.invalidate();
    this.c.invalidate();

    const reindex = new Set<string>(docs);
    if (taxBefore) {
      const taxAfter = await store.readTaxonomy();
      const infos: DocInfo[] = await this.c.docInfos(true);
      for (const id of docsWithAnyTag(infos, affectedNodeIds(taxBefore, taxAfter))) reindex.add(id);
    }
    return { target: g.changeId, changeId, summary: subject, documentsChanged: docs.length, docIds: docs, reindex: [...reindex], touched: { documents: docs.length > 0, taxonomy: taxEntries.length > 0, projects: projEntries.size > 0 } };
  }
}

function describe(g: Group): string {
  const n = new Set(g.entries.filter((e) => e.target.kind === 'document').map((e) => e.target.id)).size;
  const kinds = [...new Set(g.entries.map((e) => e.action))];
  if (kinds.length === 1 && kinds[0] === 'tags.update') return `Changed tags of ${n} document(s)`;
  if (kinds.length === 1 && kinds[0] === 'document.fields') return `Edited ${n} document(s)`;
  return clip(`Change (${kinds.join(', ')})`);
}
