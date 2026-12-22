import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AI_LIMITS } from '@rl/core';
import { Button } from '../../components/Button';
import { IconChevronDown } from '../../components/icons';
import { Popover } from '../../components/Popover';
import { rl } from '../../lib/rl';
import { safeText } from '../library/safeText';
import { inFolder, LIBRARY, scopeKey, type ChatScope } from './sources';
import { useProjectName } from './useLabels';

/** The name of a set of sources, as the chip and the hint of a question show it. */
export function useScopeName(scope: ChatScope | undefined): string {
  const { t } = useTranslation();
  const project = useProjectName(scope?.kind === 'project' ? scope.projectId : null);
  if (!scope || scope.kind === 'library') return t('chat.sources.library');
  if (scope.kind === 'project') return t('chat.sources.project', { name: safeText(project ?? scope.projectId.slice(0, 8)) });
  if (scope.kind === 'folder') return t('chat.sources.folder', { name: safeText(scope.folder) });
  return t('chat.sources.docs', { count: scope.docIds.length });
}

/**
 * Which of these documents are inside the sources. What cannot be told (still loading, or the read failed) is left out:
 * main refuses a context document outside the sources, and a send must not fail for that.
 */
export function useInScope(scope: ChatScope, docIds: readonly string[], version: string): ReadonlySet<string> {
  const key = `${scopeKey(scope)}|${docIds.join(',')}|${version}`;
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
      () => {},
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (scope.kind === 'library') return new Set(docIds);
  if (scope.kind === 'docs') return new Set(docIds.filter((id) => scope.docIds.includes(id)));
  return state.key === key ? state.inside : new Set();
}

interface Entry {
  id: string;
  label: string;
  hint?: string;
  scope: ChatScope;
}

function PickerList({ value, selection, onPick }: { value: ChatScope; selection: readonly string[]; onPick(s: ChatScope): void }) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<Entry[]>([]);
  const [folders, setFolders] = useState<Entry[]>([]);
  const [filter, setFilter] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    rl.invoke('projects:list', {}).then(
      (r) => live && setProjects(r.items.map((p) => ({ id: `p-${p.id}`, label: safeText(p.name), scope: { kind: 'project' as const, projectId: p.id } }))),
      () => {},
    );
    rl.invoke('library:tree', {}).then(
      (r) => live && setFolders(r.folders.filter((f) => f.total > 0).map((f) => ({ id: `f-${f.path}`, label: safeText(f.path), hint: String(f.total), scope: { kind: 'folder' as const, folder: f.path } }))),
      () => {},
    );
    // The popover is placed after this effect: focusing at once would hit a hidden element.
    const timer = setTimeout(() => box.current?.querySelector<HTMLElement>('input, button')?.focus(), 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  const tooMany = selection.length > AI_LIMITS.scopeDocs;
  const q = filter.trim().toLocaleLowerCase();
  const match = (list: Entry[]) => (q ? list.filter((e) => e.label.toLocaleLowerCase().includes(q)) : list);
  const row = (e: Entry, disabled = false) => (
    <li key={e.id}>
      <button type="button" className="pick" aria-pressed={scopeKey(e.scope) === scopeKey(value)} disabled={disabled} onClick={() => onPick(e.scope)} data-testid="source-option" data-source={e.id}>
        <span className="pick-name">{e.label}</span>
        {e.hint && <span className="hint">{e.hint}</span>}
      </button>
    </li>
  );
  const group = (title: string, list: Entry[]) =>
    list.length > 0 && (
      <>
        <h3 className="chat-sources__heading">{title}</h3>
        <ul className="pick-list" aria-label={title}>
          {list.map((e) => row(e))}
        </ul>
      </>
    );

  return (
    <div ref={box} className="chat-sources__list">
      {projects.length + folders.length > 7 && <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('chat.sources.search')} placeholder={t('chat.sources.search')} data-testid="source-search" />}
      <ul className="pick-list">
        {row({ id: 'library', label: t('chat.sources.library'), scope: LIBRARY })}
        {selection.length > 0 && row({ id: 'selection', label: t('chat.sources.selection', { count: selection.length }), ...(tooMany ? { hint: t('chat.sources.tooMany', { limit: AI_LIMITS.scopeDocs }) } : {}), scope: { kind: 'docs', docIds: [...selection] } }, tooMany)}
      </ul>
      {group(t('chat.sources.projects'), match(projects))}
      {group(t('chat.sources.folders'), match(folders))}
    </div>
  );
}

/** "Sources: …" above the message field: what the next question may search and read. */
export function SourcePicker({ value, selection, onPick }: { value: ChatScope; selection: readonly string[]; onPick(s: ChatScope): void }) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const name = useScopeName(value);
  return (
    <div className="chat-sources">
      <span ref={anchor} className="chat-sources__chip">
        <Button size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="chat-sources">
          <span className="rl-choicechip__text">{t('chat.sources.chip', { name })}</span>
          <IconChevronDown size={16} />
        </Button>
      </span>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label={t('chat.sources.title')} placement="top-start">
        <PickerList
          value={value}
          selection={selection}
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
