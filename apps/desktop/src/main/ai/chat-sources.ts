/**
 * What only a chat needs, loaded at the first one: its sources (D-661), the history it may replay (D-663), what its
 * confirmations cover (D-665) and the check of the quotes of its answer (D-662).
 */
import { aiVisible, folderOf, inEnabledFolder } from '@rl/ai';
import { AI_LIMITS, AppError, citedLinks, documentIdSchema, type AiPreview, type ChatMessage, type DocumentId, type DocumentRecord, type LibraryConfig } from '@rl/core';
import type { LibraryRuntime } from '../library/library-runtime.js';
import type { ChatTurn } from './chat-store.js';
import { clip, stripMarkers, type ChatScope } from './service.js';

export { checkCitations } from './citations.js';

/** Turns of the conversation sent back as history, at most. */
const HISTORY_TURNS = 20;
/** A set of sources up to this size is listed to the model (id, title, year). */
export const SOURCES_LISTED = 50;

/** The documents of a set of sources that are not missing, whether the AI may read them or not. */
function sourceFilter(scope: Exclude<ChatScope, { kind: 'library' }>, projects: ReadonlyMap<string, readonly string[]>): (d: DocumentRecord) => boolean {
  if (scope.kind === 'folder') return (d) => [d.path, ...d.aliasPaths].some((p) => inEnabledFolder(p, [scope.folder]));
  const set = new Set(scope.kind === 'docs' ? scope.docIds : projects.get(scope.projectId));
  return (d) => set.has(d.id);
}

async function membersOf(rt: LibraryRuntime, scopes: readonly ChatScope[], strict: boolean): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const s of scopes) {
    if (s.kind !== 'project' || out.has(s.projectId)) continue;
    const project = await rt.store.projects.get(s.projectId);
    if (!project && strict) throw new AppError('NOT_FOUND', 'Unknown project');
    out.set(s.projectId, project?.members.map((m) => m.docId) ?? []);
  }
  return out;
}

export async function scopeDocuments(rt: LibraryRuntime, scope: Exclude<ChatScope, { kind: 'library' }>): Promise<DocumentRecord[]> {
  const wanted = sourceFilter(scope, await membersOf(rt, [scope], true));
  return (await rt.store.documents.list()).filter((d) => !d.missing && wanted(d));
}

/**
 * The documents a conversation is limited to (D-661), resolved now: those of the project, the folder (sub-folders and other
 * paths of a copy included) or the list, intersected with what the AI may read.
 */
export async function resolveScope(rt: LibraryRuntime, cfg: LibraryConfig, scope: Exclude<ChatScope, { kind: 'library' }>): Promise<DocumentRecord[]> {
  return (await scopeDocuments(rt, scope)).filter((d) => aiVisible(d.path, cfg));
}

/** What the preview says of the sources (D-672): all their documents, and which of them may be read. */
export function describeSources(cfg: LibraryConfig, docs: readonly DocumentRecord[]): NonNullable<AiPreview['sources']> {
  const rows = docs.map((d) => (aiVisible(d.path, cfg) ? { docId: d.id, readable: true } : { docId: d.id, readable: false, reason: 'folder-not-enabled' as const }));
  return { total: rows.length, readable: rows.filter((r) => r.readable).length, docs: rows.slice(0, AI_LIMITS.scopeDocs) };
}

/** The counts of many sets of sources with one reading of the library (the rows of the picker). */
export async function countSources(rt: LibraryRuntime, cfg: LibraryConfig, scopes: readonly ChatScope[]): Promise<Array<{ total: number; readable: number }>> {
  const projects = await membersOf(rt, scopes, false);
  const present = (await rt.store.documents.list()).filter((d) => !d.missing).map((d) => ({ d, readable: aiVisible(d.path, cfg) }));
  return scopes.map((s) => {
    const wanted = s.kind === 'library' ? () => true : sourceFilter(s, projects);
    const docs = present.filter((x) => wanted(x.d));
    return { total: docs.length, readable: docs.filter((x) => x.readable).length };
  });
}

/** The list of the sources as DATA, when it is short enough to help the model. */
export function sourcesBlock(sources: readonly DocumentRecord[]): string {
  const lines = sources.map((d) => `${d.id} | ${clip(d.title ?? d.path, 150).replace(/\s+/g, ' ')}${d.year ? ` (${d.year})` : ''}`);
  return `<<<DATA sources of this conversation\n${stripMarkers(lines.join('\n'))}\nDATA>>>`;
}

/**
 * Earlier turns of a conversation as history for the model. An exchange (a user turn and its answer) depends on the
 * documents given or listed with it, those its tools touched, those it links, and those of the history it was given
 * (`seenIds`): it is dropped unless all of them may still be read, so nothing derived from a folder the user disabled
 * comes back, not even through a later "repeat it". With limited sources (D-661) only the exchanges made with a subset of
 * them are replayed: by induction every answer derives from its sources only.
 */
export async function allowedHistory(rt: LibraryRuntime, cfg: LibraryConfig, turns: readonly ChatTurn[], sources?: ReadonlySet<string>): Promise<{ messages: ChatMessage[]; seenIds: string[] }> {
  const verdict = new Map<string, boolean | null>();
  /** Null: no such record. */
  const readable = async (id: string): Promise<boolean | null> => {
    let ok = verdict.get(id);
    if (ok === undefined) {
      const rec = documentIdSchema.safeParse(id).success ? await rt.store.documents.get(id as DocumentId).catch(() => null) : null;
      ok = rec ? aiVisible(rec.path, cfg) : null;
      verdict.set(id, ok);
    }
    return ok;
  };
  const groups: ChatTurn[][] = [];
  for (const t of turns) {
    if (t.role === 'user' || groups.length === 0) groups.push([]);
    groups.at(-1)!.push(t);
  }
  const kept: Array<{ turn: ChatTurn; deps: string[] }> = [];
  // Conversations saved before these fields: a turn may have seen all that came before it.
  const earlier = new Set<string>();
  for (const group of groups) {
    const head = group[0]!;
    // A failed card read nothing: a refused call must not remove its exchange.
    const own = group.flatMap((t) => [...t.contextDocIds, ...t.cards.filter((c) => c.status !== 'failed').flatMap((c) => c.docIds)]);
    // A link to a document that does not exist (an invented id) says nothing about what was read.
    for (const id of group.flatMap((t) => citedLinks(t.text).map((l) => l.docId))) if ((await readable(id)) !== null) own.push(id);
    const deps = [...new Set([...own, ...(head.sourceIds ?? head.seenIds ?? earlier)])];
    for (const id of deps) earlier.add(id);
    if (sources && !head.sourceIds?.every((id) => sources.has(id))) continue;
    let ok = true;
    for (const id of deps) ok = ok && (await readable(id)) === true;
    if (ok) for (const turn of group) kept.push({ turn, deps });
  }
  const replayed = kept.filter((k) => k.turn.text.trim() !== '').slice(-HISTORY_TURNS);
  return { messages: replayed.map((k) => ({ role: k.turn.role, content: k.turn.text })), seenIds: [...new Set(replayed.flatMap((k) => k.deps))] };
}

/** What the confirmations of a conversation cover after this send: everything (absent) or the listed folders. */
export function confirmedFoldersAfter(cur: { confirmed: boolean; confirmedFolders?: string[] | undefined } | null, now: boolean, limited: readonly string[] | undefined): { confirmedFolders?: string[] | undefined } {
  if (!now) return { confirmedFolders: cur?.confirmedFolders };
  if (!limited || (cur?.confirmed && !cur.confirmedFolders)) return { confirmedFolders: undefined };
  return { confirmedFolders: [...new Set([...(cur?.confirmedFolders ?? []), ...limited])] };
}
