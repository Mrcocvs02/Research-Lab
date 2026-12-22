import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AI_LIMITS } from '@rl/core';
import { Button } from '../../components/Button';
import { IconChevronDown } from '../../components/icons';
import { Popover } from '../../components/Popover';
import { useChangeVersion } from '../../lib/events';
import { rl } from '../../lib/rl';
import { useApp } from '../../state/app-context';
import { safeText } from '../library/safeText';
import { inFolder, LIBRARY, scopeKey, type ChatScope } from './sources';
import type { AiPreview } from './useChat';
import { useProjectArchived, useProjectName } from './useLabels';

/** The name of a set of sources, as the chip and the hint of a question show it. */
export function useScopeName(scope: ChatScope | undefined): string {
  const { t } = useTranslation();
  const id = scope?.kind === 'project' ? scope.projectId : null;
  const project = useProjectName(id);
  const archived = useProjectArchived(id);
  if (!scope || scope.kind === 'library') return t('chat.sources.library');
  if (scope.kind === 'project') return t(archived ? 'chat.sources.archived' : 'chat.sources.project', { name: safeText(project ?? scope.projectId.slice(0, 8)) });
  if (scope.kind === 'folder') return t('chat.sources.folder', { name: safeText(scope.folder) });
  return t('chat.sources.docs', { count: scope.docIds.length });
}

/** What can change which documents the sources hold and which of them may be read. */
export function useSourcesVersion(): string {
  const enabled = useApp().config?.aiEnabledFolders;
  return `${useChangeVersion('projects')}.${useChangeVersion('documents')}.${enabled?.join('|') ?? ''}`;
}

/** The documents of the sources of a conversation, readable or not; null for the whole library or while loading. */
function useSources(scope: ChatScope, model: string, version: string): NonNullable<AiPreview['sources']> | null {
  const key = scope.kind === 'library' ? '' : `${scopeKey(scope)}|${version}`;
  const [state, setState] = useState<{ key: string; sources: NonNullable<AiPreview['sources']> | null }>({ key: '', sources: null });
  useEffect(() => {
    if (!key || !model) return;
    let live = true;
    rl.invoke('ai:preview', { purpose: 'chat', model, docIds: [], promptChars: 1, scope }).then(
      (r) => live && setState({ key, sources: r.sources ?? null }),
      () => {},
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, model]);
  return state.key === key && key ? state.sources : null;
}

/**
 * Which of these documents are inside the sources. `pending` while the project or the folder is being read; what cannot be
 * read is left out: main refuses a context document outside the sources, and a send must not fail for that.
 */
export function useInScope(scope: ChatScope, docIds: readonly string[], version: string): { inside: ReadonlySet<string>; pending: boolean } {
  const key = `${scopeKey(scope)}|${docIds.join(',')}`;
  const remote = (scope.kind === 'project' || scope.kind === 'folder') && docIds.length > 0;
  const [state, setState] = useState<{ key: string; inside: ReadonlySet<string> }>({ key: '', inside: new Set() });
  useEffect(() => {
    if (scope.kind !== 'project' && scope.kind !== 'folder') return;
    if (docIds.length === 0) return;
    let live = true;
    const found =
      scope.kind === 'project'
        ? rl.invoke('projects:get', { id: scope.projectId }).then((r) => {
            const members = new Set(r.members.map((m) => m.docId));
            return docIds.filter((id) => members.has(id));
          })
        : Promise.all(docIds.map((docId) => rl.invoke('documents:get', { docId }).then((d) => (inFolder(scope.folder, [d.path, ...(d.aliasPaths ?? [])]) ? docId : null), () => null))).then((l) => l.filter((x) => x !== null));
    found.then(
      (ids) => live && setState({ key, inside: new Set(ids) }),
      () => live && setState({ key, inside: new Set() }),
    );
    return () => {
      live = false;
    };
    // A change of the library reads again, and the last answer stands meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
  if (scope.kind === 'library') return { inside: new Set(docIds), pending: false };
  if (scope.kind === 'docs') return { inside: new Set(docIds.filter((id) => scope.docIds.includes(id))), pending: false };
  if (!remote) return { inside: new Set(), pending: false };
  return state.key === key ? { inside: state.inside, pending: false } : { inside: new Set(), pending: true };
}

interface Entry {
  id: string;
  label: string;
  scope: ChatScope;
}
type Count = { total: number; readable: number };

/** The documents of the current sources, each with a checkbox to leave it out. */
function DocList({ sources, scope, onChange, onBack }: { sources: NonNullable<AiPreview['sources']>; scope: ChatScope; onChange(s: ChatScope): void; onBack(): void }) {
  const { t } = useTranslation();
  // The list as it was when opened: what is left out stays in it, unchecked, and can be taken back.
  const [docs] = useState(sources.docs);
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  useEffect(() => {
    let live = true;
    rl.invoke('links:titles', { docIds: docs.map((d) => d.docId), projectIds: [] }).then(
      (r) => live && setTitles(r.docs),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [docs]);
  const chosen = new Set(scope.kind === 'docs' ? scope.docIds : docs.map((d) => d.docId));
  const partial = sources.total > sources.docs.length && scope.kind !== 'docs';
  const toggle = (docId: string, on: boolean) => onChange({ kind: 'docs', docIds: docs.map((d) => d.docId).filter((id) => (id === docId ? on : chosen.has(id))) });
  return (
    <>
      <button type="button" className="link" onClick={onBack} data-testid="source-back">
        {t('chat.sources.back')}
      </button>
      {partial && <p className="hint">{t('chat.sources.tooMany', { limit: AI_LIMITS.scopeDocs })}</p>}
      <ul className="pick-list" aria-label={t('chat.sources.documents')}>
        {docs.map((d) => (
          <li key={d.docId}>
            <label className="chat-sources__doc" data-testid="source-doc" data-doc-id={d.docId}>
              <input type="checkbox" checked={chosen.has(d.docId)} disabled={partial || (chosen.size === 1 && chosen.has(d.docId))} onChange={(e) => toggle(d.docId, e.target.checked)} />
              <span>
                {safeText(titles[d.docId] ?? d.docId.slice(0, 8))}
                {!d.readable && <span className="hint"> — {t('chat.sources.notReadable')}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}

function PickerList({ value, selection, sources, onPick, onChange }: { value: ChatScope; selection: readonly string[]; sources: AiPreview['sources'] | null; onPick(s: ChatScope): void; onChange(s: ChatScope): void }) {
  const { t } = useTranslation();
  const [lists, setLists] = useState<{ projects: Entry[]; folders: Entry[] }>({ projects: [], folders: [] });
  const [counts, setCounts] = useState<ReadonlyMap<string, Count>>(new Map());
  const [filter, setFilter] = useState('');
  const [listing, setListing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const tooMany = selection.length > AI_LIMITS.scopeDocs;
  const chosen: Entry | null = selection.length > 0 ? { id: 'selection', label: t('chat.sources.selection', { count: selection.length }), scope: { kind: 'docs', docIds: [...selection] } } : null;

  useEffect(() => {
    let live = true;
    const projects = rl.invoke('projects:list', {}).then(
      // The project of a library folder is that folder: it is listed once, among the folders.
      (r) => r.items.filter((p) => p.origin !== 'folder').map((p) => ({ id: `p-${p.id}`, label: safeText(p.name), scope: { kind: 'project' as const, projectId: p.id } })),
      () => [],
    );
    const folders = rl.invoke('library:tree', {}).then(
      (r) => r.folders.filter((f) => f.total > 0).map((f) => ({ id: `f-${f.path}`, label: safeText(f.path), scope: { kind: 'folder' as const, folder: f.path } })),
      () => [],
    );
    void Promise.all([projects, folders]).then(async ([p, f]) => {
      if (!live) return;
      setLists({ projects: p, folders: f });
      const rows = [...(chosen && !tooMany ? [chosen] : []), ...p, ...f].slice(0, 2000);
      const r = await rl.invoke('ai:sourceCounts', { scopes: rows.map((e) => e.scope) }).catch(() => null);
      if (live && r) setCounts(new Map(rows.map((e, i) => [e.id, r.counts[i]!])));
    });
    // The popover is placed after this effect: focusing at once would hit a hidden element.
    const timer = setTimeout(() => box.current?.querySelector<HTMLElement>('input, button')?.focus(), 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const q = filter.trim().toLocaleLowerCase();
  const match = (list: Entry[]) => (q ? list.filter((e) => e.label.toLocaleLowerCase().includes(q)) : list);
  const hintOf = (e: Entry) => {
    if (e.id === 'selection' && tooMany) return t('chat.sources.tooMany', { limit: AI_LIMITS.scopeDocs });
    const c = counts.get(e.id);
    if (!c) return '';
    if (c.readable === 0) return t('chat.sources.noneReadable');
    return c.readable < c.total ? t('chat.sources.readable', { readable: c.readable, count: c.total }) : String(c.total);
  };
  const row = (e: Entry) => {
    const hint = hintOf(e);
    return (
      <li key={e.id}>
        <button type="button" className="pick" aria-pressed={scopeKey(e.scope) === scopeKey(value)} disabled={(e.id === 'selection' && tooMany) || counts.get(e.id)?.readable === 0} onClick={() => onPick(e.scope)} data-testid="source-option" data-source={e.id}>
          <span className="pick-name">{e.label}</span>
          {hint && <span className="hint">{hint}</span>}
        </button>
      </li>
    );
  };
  const group = (title: string, list: Entry[]) =>
    list.length > 0 && (
      <>
        <h3 className="chat-sources__heading">{title}</h3>
        <ul className="pick-list" aria-label={title}>
          {list.map(row)}
        </ul>
      </>
    );

  return (
    <div ref={box} className="chat-sources__list">
      {listing && sources ? (
        <DocList sources={sources} scope={value} onChange={onChange} onBack={() => setListing(false)} />
      ) : (
        <>
          {sources && (
            <button type="button" className="link" onClick={() => setListing(true)} data-testid="source-documents">
              {t('chat.sources.show', { count: sources.total })}
            </button>
          )}
          {lists.projects.length + lists.folders.length > 7 && <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('chat.sources.search')} placeholder={t('chat.sources.search')} data-testid="source-search" />}
          <ul className="pick-list">
            {row({ id: 'library', label: t('chat.sources.library'), scope: LIBRARY })}
            {chosen && row(chosen)}
          </ul>
          {group(t('chat.sources.projects'), match(lists.projects))}
          {group(t('chat.sources.folders'), match(lists.folders))}
        </>
      )}
    </div>
  );
}

/** "Sources: …" above the message field: what the next question may search and read. */
export function SourcePicker({ value, selection, model, onPick }: { value: ChatScope; selection: readonly string[]; model: string; onPick(s: ChatScope): void }) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const name = useScopeName(value);
  const sources = useSources(value, model, useSourcesVersion());
  return (
    <div className="chat-sources">
      <span ref={anchor} className="chat-sources__chip">
        <Button size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="chat-sources">
          <span className="rl-choicechip__text">{t('chat.sources.chip', { name })}</span>
          <IconChevronDown size={16} />
        </Button>
      </span>
      {sources && sources.readable < sources.total && (
        <span className="chat-sources__readable" role="status" data-testid="source-readable">
          {t('chat.sources.readable', { readable: sources.readable, count: sources.total })}
        </span>
      )}
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label={t('chat.sources.title')} placement="top-start">
        <PickerList
          value={value}
          selection={selection}
          sources={sources}
          onChange={onPick}
          onPick={(s) => {
            setOpen(false);
            anchor.current?.querySelector('button')?.focus();
            onPick(s);
          }}
        />
      </Popover>
    </div>
  );
}
