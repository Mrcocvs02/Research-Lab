import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { Channels, ResponseOf } from '@rl/core';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { IconPlus } from '../../components/icons';
import { IconProject } from '../../components/icons-shell';
import { Popover } from '../../components/Popover';
import { Segmented } from '../../components/Segmented';
import { ErrorNote } from '../../components/ui';
import { useAiUi } from '../../lib/aiUi';
import { errorMessage } from '../../lib/errors';
import { useChangeVersion, useLibraryEvents } from '../../lib/events';
import { useNav } from '../../lib/nav';
import { useNotify } from '../../lib/notify';
import { useSingleFlight } from '../../lib/singleFlight';
import { findSameName } from '../../lib/validate';
import { rl } from '../../lib/rl';
import { useApp } from '../../state/app-context';
import { safeText } from '../library/safeText';
import { ProjectDetailView } from './ProjectDetailView';
import { ProjectMoreMenu } from './ProjectMoreMenu';
import { ViewHead } from './ViewHead';
import './projects.css';

type Summary = ResponseOf<Channels, 'projects:list'>['items'][number];
type Kind = 'project' | 'collection';

function Progress({ counts }: { counts: Summary['counts'] }) {
  const { t } = useTranslation();
  const total = Math.max(1, counts.total);
  return (
    <div className="study-bar" role="img" aria-label={t('projects.counts', { total: counts.total, toRead: counts.toRead, reading: counts.reading, read: counts.read })}>
      <span className="study-bar-read" style={{ width: `${(counts.read / total) * 100}%` }} />
      <span className="study-bar-reading" style={{ width: `${(counts.reading / total) * 100}%` }} />
    </div>
  );
}

/**
 * The list as a tree (D-646): each project right after its parent, indented one level more; children by name. A project whose parent is
 * not in the list (archived and hidden) is a root. The roots keep the order of the list.
 */
export function nestProjects<T extends { id: string; name: string; parentId?: string | undefined }>(items: readonly T[]): Array<{ p: T; depth: number }> {
  const ids = new Set(items.map((p) => p.id));
  const kids = new Map<string, T[]>();
  for (const p of items) if (p.parentId && ids.has(p.parentId) && p.parentId !== p.id) (kids.get(p.parentId) ?? kids.set(p.parentId, []).get(p.parentId)!).push(p);
  const out: Array<{ p: T; depth: number }> = [];
  const seen = new Set<string>();
  const walk = (p: T, depth: number) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    out.push({ p, depth });
    for (const k of [...(kids.get(p.id) ?? [])].sort((a, b) => a.name.localeCompare(b.name))) walk(k, depth + 1);
  };
  for (const p of items) if (!p.parentId || !ids.has(p.parentId) || p.parentId === p.id) walk(p, 0);
  for (const p of items) walk(p, 0); // a cycle in a hand-edited file: shown flat, never lost
  return out;
}

/** A row of 56 px: name, kind, documents and last change; the actions are Open (the name) and the menu. */
function ProjectRow({ p, depth = 0, onOpen }: { p: Summary; depth?: number; onOpen(): void }) {
  const { t, i18n } = useTranslation();
  const { invalidate } = useLibraryEvents();
  const { reportError } = useNotify();
  const { openExport } = useAiUi();
  const archived = p.status === 'archived';
  const toggleArchive = async () => {
    try {
      await rl.invoke(archived ? 'projects:restore' : 'projects:delete', { id: p.id });
      invalidate('projects');
    } catch (err) {
      reportError(err);
    }
  };
  return (
    <li className={archived ? 'project-row archived' : 'project-row'} data-testid="project-row" data-project-id={p.id} data-status={p.status} data-depth={depth} style={depth > 0 ? { paddingInlineStart: 12 + depth * 20 } : undefined}>
      <div className="project-row__main">
        <button type="button" className="link project-name" onClick={onOpen} data-testid="project-open">
          {safeText(p.name)}
        </button>
        <span className="project-row__kind">{t(p.origin === 'folder' ? 'projects.kind.folder' : `projects.kind.${p.kind}`)}</span>
        {p.status !== 'active' && <Chip kind="status">{t(`projects.status.${p.status}`)}</Chip>}
        <time className="project-row__date" dateTime={p.updatedAt} title={t('projects.updated')}>
          {new Date(p.updatedAt).toLocaleDateString(i18n.language)}
        </time>
      </div>
      <p className="project-summary" data-testid="project-summary" title={p.description ? safeText(p.description) : undefined}>
        {t('projects.counts', { total: p.counts.total, toRead: p.counts.toRead, reading: p.counts.reading, read: p.counts.read })}
      </p>
      <Progress counts={p.counts} />
      <div className="project-row__more">
        <ProjectMoreMenu archived={archived} size="sm" testId="project-row-more" label={t('projects.moreOf', { name: safeText(p.name) })} onExport={() => openExport({ projectId: p.id, name: p.name })} onToggleArchive={() => void toggleArchive()} />
      </div>
    </li>
  );
}

/** The popover behind "+ New project": a name, Project or Collection with a sentence for each, and Create. A name already
 * taken (archived projects included) is refused, and a double click creates one project. */
function NewProject({ anchor, open, onClose, onCreated }: { anchor: RefObject<HTMLElement | null>; open: boolean; onClose(): void; onCreated(id: string): void }) {
  const { t } = useTranslation();
  const { invalidate } = useLibraryEvents();
  const { reportError } = useNotify();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('project');
  const [taken, setTaken] = useState<Summary[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    rl.invoke('projects:list', { includeArchived: true }).then(
      (r) => alive && setTaken(r.items),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [open]);
  const same = findSameName(name, taken, (p) => p.name);
  const [create, busy] = useSingleFlight(async () => {
    if (!name.trim() || same) return;
    try {
      const r = await rl.invoke('projects:create', { name: name.trim(), kind });
      setName('');
      onClose();
      invalidate('projects');
      onCreated(r.project.id);
    } catch (err) {
      reportError(err);
    }
  });
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label={t('projects.new')} width={340} placement="bottom-end">
      <form
        className="project-create"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
        data-testid="project-create-form"
      >
        <div className="field">
          <label htmlFor="project-new-name">{t('projects.name')}</label>
          <input id="project-new-name" type="text" autoFocus value={name} maxLength={200} aria-invalid={same ? true : undefined} aria-describedby={same ? 'project-new-taken' : undefined} onChange={(e) => setName(e.target.value)} data-testid="project-create-name" />
          {same && (
            <p id="project-new-taken" className="field-error" role="alert" data-testid="project-create-taken">
              {t(same.status === 'archived' ? 'projects.nameTakenArchived' : 'projects.nameTaken', { name: safeText(same.name) })}
            </p>
          )}
        </div>
        <Segmented<Kind>
          label={t('projects.kindLabel')}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'project', label: t('projects.kind.project'), testId: 'project-kind-project' },
            { value: 'collection', label: t('projects.kind.collection'), testId: 'project-kind-collection' },
          ]}
        />
        <p className="hint" data-testid="project-kind-hint">
          {t(`projects.kindHint.${kind}`)}
        </p>
        <div className="project-create__foot">
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !!same} data-testid="project-create">
            {t('projects.create')}
          </Button>
        </div>
      </form>
    </Popover>
  );
}

/** The Projects section: the list (state and reading summary, one primary to create), and the detail of the open one. The open project is a place of the window (`loc.projectId`), so Back and the crumbs work. */
export function ProjectsView() {
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const version = useChangeVersion('projects');
  const [items, setItems] = useState<Summary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const newAnchor = useRef<HTMLSpanElement>(null);
  const openId = nav.loc.view === 'projects' ? (nav.loc.projectId ?? null) : null;
  const open = (id: string) => nav.navigate({ view: 'projects', projectId: id });

  useEffect(() => {
    if (!app.activeLibraryId) return;
    let alive = true;
    rl.invoke('projects:list', { includeArchived: showArchived }).then(
      (r) => {
        if (!alive) return;
        setItems(r.items);
        setError(null);
      },
      (e: unknown) => alive && setError(e),
    );
    return () => {
      alive = false;
    };
  }, [app.activeLibraryId, showArchived, version]);

  if (openId) {
    return (
      <div className="view projects-page" data-testid="section-projects">
        <ProjectDetailView key={openId} id={openId} />
      </div>
    );
  }

  return (
    <div className="view projects-page" data-testid="section-projects">
      <ViewHead title={t('sections.projects')} sub={items ? t('projects.count', { count: items.length }) : undefined}>
        <span ref={newAnchor}>
          <Button variant="primary" icon={<IconPlus size={16} />} aria-haspopup="dialog" aria-expanded={creating} onClick={() => setCreating(!creating)} data-testid="project-new">
            {t('projects.new')}
          </Button>
        </span>
      </ViewHead>
      <NewProject anchor={newAnchor} open={creating} onClose={() => setCreating(false)} onCreated={open} />
      <div className="vbar">
        <span data-testid="show-archived">
          <Chip selected={showArchived} onClick={() => setShowArchived(!showArchived)}>
            {t('projects.showArchived')}
          </Chip>
        </span>
      </div>
      {error ? <ErrorNote>{errorMessage(error, t)}</ErrorNote> : null}
      {items && items.length === 0 && (
        <div data-testid="projects-empty">
          <EmptyState
            icon={<IconProject size={24} />}
            title={showArchived ? t('projects.none') : t('projects.emptyTitle')}
            action={
              <Button variant="secondary" icon={<IconPlus size={16} />} onClick={() => setCreating(true)} data-testid="projects-empty-new">
                {t('projects.new')}
              </Button>
            }
          >
            {t('projects.createHint')}
          </EmptyState>
        </div>
      )}
      <ul className="project-list" data-testid="projects-list">
        {items &&
          nestProjects(items).map(({ p, depth }) => (
            <ProjectRow key={p.id} p={p} depth={depth} onOpen={() => open(p.id)} />
          ))}
      </ul>
    </div>
  );
}
