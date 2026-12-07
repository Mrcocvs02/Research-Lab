import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_NEW_TAG_RELEVANCE, RELEVANCE_SCALE, snapRelevance, type Channels, type ResponseOf } from '@rl/core';
import { Button } from '../../components/Button';
import { IconButton } from '../../components/IconButton';
import { IconCheck, IconClose } from '../../components/icons';
import { splitLines } from '../../lib/validate';
import { DocChip } from '../chat/ChatParts';
import { safeText } from '../library/safeText';
import { TagChip } from '../library/TagParts';
import { resolveId } from '../library/taxonomyModel';
import { useTaxonomy } from '../library/useTaxonomy';
import { useDecide, type DecideRequest } from './useDecide';
import '../inbox/inbox.css';

export type ReviewItemData = ResponseOf<Channels, 'review:list'>['items'][number];
type NewTag = Extract<ReviewItemData, { field: 'newTags' }>['value'][number];
type Score = NonNullable<Extract<ReviewItemData, { field: 'tags' }>['scores']>[number];

export interface WeightGroup {
  weight: number;
  tags: Array<{ id: string; ancestor: boolean }>;
}

/**
 * The proposed tags by step of weight (`RELEVANCE_SCALE`, highest first, empty steps left out), or null without scores: an old
 * proposal stays a flat list. An ancestor added by the closure goes to the group of its own weight; a tag without a score counts 1.0.
 */
export function groupByWeight(ids: readonly string[], scores: ReadonlyArray<Pick<Score, 'id' | 'weight' | 'origin'>> | undefined): WeightGroup[] | null {
  if (!scores || scores.length === 0) return null;
  const by = new Map(scores.map((s) => [s.id, s]));
  return [...RELEVANCE_SCALE]
    .reverse()
    .map((weight) => ({ weight, tags: ids.filter((id) => snapRelevance(by.get(id)?.weight ?? 1) === weight).map((id) => ({ id, ancestor: by.get(id)?.origin === 'ancestor' })) }))
    .filter((g) => g.tags.length > 0);
}

/** "Central · 0.8": the name of a step of weight and its value in the UI language. */
export function useWeightName() {
  const { t, i18n } = useTranslation();
  return (w: number) => ({ name: t(`tagMeta.steps.s${Math.round(snapRelevance(w) * 100)}`), weight: snapRelevance(w).toLocaleString(i18n.language, { minimumFractionDigits: 1 }) });
}

/** Aspect, role and excerpt of each weighted tag (text only, never HTML). */
function TagDetails({ scores, labelOf }: { scores: readonly Score[]; labelOf(id: string): string }) {
  const { t } = useTranslation();
  return (
    <details className="review-tag-details" data-testid="review-tag-details">
      <summary>{t('review.tagDetails')}</summary>
      <ul>
        {scores.map((s) => (
          <li key={s.id} data-testid="review-tag-detail-row">
            <strong>{safeText(labelOf(s.id))}</strong>
            {s.meta?.aspect && ` · ${t(`tagMeta.aspects.${s.meta.aspect}`)}`}
            {s.meta?.role && ` · ${t(`tagMeta.roles.${s.meta.role}`)}`}
            {s.meta?.evidence && (
              <>
                {' '}«{safeText(s.meta.evidence.quote)}»{s.meta.evidence.section && <> <em>{safeText(s.meta.evidence.section)}</em></>}
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

interface NewTagDraft {
  keep: boolean;
  label: string;
  parentId: string;
  aliases: string;
}

/** The AI mark of a field: who wrote it and when (output of a model is never shown as the user's own). */
export function AiMark({ meta }: { meta: ReviewItemData['meta'] }) {
  const { t, i18n } = useTranslation();
  const d = new Date(meta.date);
  const date = Number.isNaN(d.getTime()) ? meta.date : d.toLocaleDateString(i18n.language);
  return (
    <p className="ai-mark" data-testid="review-ai-mark">
      <span className="ai-badge">{t('ai.badge')}</span>
      <span className="hint">
        {safeText(meta.provider === 'legacy-import' ? t('ai.legacy') : meta.model)} · {date}
      </span>
    </p>
  );
}

function NewTagRows({ value, drafts, setDrafts, disabled }: { value: NewTag[]; drafts: NewTagDraft[]; setDrafts(d: NewTagDraft[]): void; disabled: boolean }) {
  const { t } = useTranslation();
  const weightName = useWeightName();
  // The fields of a row mount only while its "Edit" is open: 300 rows with a select of every node each would be a heavy DOM.
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const set = (i: number, patch: Partial<NewTagDraft>) => setDrafts(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  return (
    <>
      <div className="actions start">
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setDrafts(drafts.map((d) => ({ ...d, keep: true })))} data-testid="review-newtag-all">
          {t('review.newTagAll')}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setDrafts(drafts.map((d) => ({ ...d, keep: false })))} data-testid="review-newtag-none">
          {t('review.newTagNone')}
        </Button>
      </div>
      <ul className="review-newtags">
        {value.map((n, i) => {
          const d = drafts[i];
          if (!d) return null;
          const w = weightName(n.weight ?? DEFAULT_NEW_TAG_RELEVANCE);
          return (
            <li key={i} className="review-newtag" data-testid="review-newtag" data-index={i} data-source={n.pack ? 'pack' : undefined}>
              <label className="check">
                <input type="checkbox" checked={d.keep} disabled={disabled} onChange={(e) => set(i, { keep: e.target.checked })} data-testid="review-newtag-keep" aria-label={t('review.newTagKeep')} />
                <span>{safeText(d.label || n.label)}</span>
              </label>
              <span className="hint" data-testid="review-newtag-weight">
                {w.weight} · {w.name}
                {n.meta?.aspect && ` · ${t(`tagMeta.aspects.${n.meta.aspect}`)}`}
              </span>
              {n.pack && (
                <span className="hint" data-testid="review-newtag-source" title={t('review.fromFieldHint')}>
                  {t('review.fromField')}
                </span>
              )}
              <details data-testid="review-newtag-edit" onToggle={(e) => {
                const isOpen = e.currentTarget.open;
                setOpen((cur) => (isOpen ? new Set([...cur, i]) : new Set([...cur].filter((x) => x !== i))));
              }}>
                <summary>{t('review.edit')}</summary>
                {open.has(i) && <NewTagFields n={n} d={d} set={(patch) => set(i, patch)} disabled={disabled} />}
              </details>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function NewTagFields({ n, d, set, disabled }: { n: NewTag; d: NewTagDraft; set(patch: Partial<NewTagDraft>): void; disabled: boolean }) {
  const { t } = useTranslation();
  const { model, labelOf } = useTaxonomy();
  const options = useMemo(() => [...model.nodes].sort((a, b) => a.label.localeCompare(b.label)), [model]);
  return (
    <div className="review-newtag-fields">
      <div className="two-col">
        <label>
          {t('review.newTagLabel')}
          <input type="text" value={d.label} disabled={disabled || !d.keep} maxLength={200} onChange={(e) => set({ label: e.target.value })} data-testid="review-newtag-label" />
        </label>
        <label>
          {t('review.newTagParent')}
          <select value={d.parentId} disabled={disabled || !d.keep} onChange={(e) => set({ parentId: e.target.value })} data-testid="review-newtag-parent">
            <option value="">{t('review.noParent')}</option>
            {d.parentId !== '' && !model.byId.has(d.parentId) && <option value={d.parentId}>{labelOf(d.parentId)}</option>}
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {safeText(o.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t('review.newTagAliases')}
        <input type="text" value={d.aliases} disabled={disabled || !d.keep} onChange={(e) => set({ aliases: e.target.value })} data-testid="review-newtag-aliases" />
      </label>
      {n.definition && <p className="hint">{safeText(n.definition)}</p>}
      {n.meta?.evidence && (
        <p className="hint">
          «{safeText(n.meta.evidence.quote)}»{n.meta.evidence.section && <> <em>{safeText(n.meta.evidence.section)}</em></>}
        </p>
      )}
      {n.reason && <p className="hint">{safeText(n.reason)}</p>}
    </div>
  );
}

/** One AI field of one document, with the decisions the review offers: accept (all or part), edit, reject. */
export function ReviewItemView({ item, onDone }: { item: ReviewItemData; onDone(): void }) {
  const { t } = useTranslation();
  const { model, labelOf } = useTaxonomy();
  const { decide } = useDecide();
  const weightName = useWeightName();
  const editId = useId();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const isList = item.field === 'keywords' || item.field === 'synonyms';
  const isText = item.field === 'description' || item.field === 'summary';
  const [draft, setDraft] = useState(isText ? item.value : isList ? item.value.join('\n') : '');
  const [keepTags, setKeepTags] = useState<Set<string>>(() => new Set(item.field === 'tags' ? item.value : []));
  const [newTags, setNewTags] = useState<NewTagDraft[]>(() =>
    item.field === 'newTags' ? item.value.map((n) => ({ keep: true, label: n.label, parentId: n.parentId ?? '', aliases: n.aliases.join(', ') })) : [],
  );
  const proposed = item.status === 'proposed';

  const run = async (req: Pick<DecideRequest, 'decision' | 'keepTagIds' | 'keepNewTags' | 'text' | 'items'>) => {
    setBusy(true);
    const r = await decide({ docId: item.docId, field: item.field, expectedRevision: item.revision, ...req });
    setBusy(false);
    onDone();
    return r;
  };

  const accept = () => {
    if (item.field === 'tags') {
      const keep = item.value.filter((id) => keepTags.has(id));
      return run({ decision: 'accept', ...(keep.length < item.value.length ? { keepTagIds: keep } : {}) });
    }
    if (item.field === 'newTags') {
      const keep = newTags.flatMap((d, index) =>
        d.keep
          ? [
              {
                index,
                label: d.label.trim() || (item.value[index]?.label ?? ''),
                parentId: d.parentId === '' ? null : d.parentId,
                aliases: d.aliases.split(',').map((a) => a.trim()).filter(Boolean),
              },
            ]
          : [],
      );
      return run({ decision: 'accept', keepNewTags: keep });
    }
    return run({ decision: 'accept' });
  };

  const saveEdit = async () => {
    const r = isText ? await run({ decision: 'edit', text: draft.trim() }) : await run({ decision: 'edit', items: splitLines(draft) });
    if (r) setEditing(false);
  };

  const nothingKept = (item.field === 'tags' && keepTags.size === 0) || (item.field === 'newTags' && !newTags.some((d) => d.keep));

  let body;
  if (item.field === 'tags') {
    const chips = (ids: ReadonlyArray<{ id: string; ancestor?: boolean }>, label: string) => (
      <ul className="ai-chips review-tags" aria-label={label}>
        {ids.map(({ id, ancestor }) => {
          const node = model.byId.get(resolveId(model, id));
          const on = keepTags.has(id);
          return (
            <li key={id}>
              <button
                type="button"
                className={on ? 'toggle on' : 'toggle'}
                aria-pressed={on}
                disabled={!proposed || busy}
                onClick={() => setKeepTags((cur) => (cur.has(id) ? new Set([...cur].filter((x) => x !== id)) : new Set([...cur, id])))}
                data-testid="review-tag"
                data-tag={id}
              >
                <TagChip label={node?.label ?? id} color={node?.color} deprecated={node?.status === 'deprecated'} />
                {ancestor && <span className="hint" title={t('review.ancestorHint')}> {t('review.ancestor')}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    );
    const groups = groupByWeight(item.value, item.scores);
    body = groups ? (
      <>
        {groups.map((g) => {
          const title = t('review.weightGroup', weightName(g.weight));
          return (
            <section key={g.weight} className="review-weight-group" data-testid="review-weight-group" data-weight={g.weight}>
              <h5>{title}</h5>
              {chips(g.tags, `${t('review.tagsLabel')}: ${title}`)}
            </section>
          );
        })}
        <TagDetails scores={item.scores ?? []} labelOf={(id) => labelOf(resolveId(model, id))} />
      </>
    ) : (
      chips(item.value.map((id) => ({ id })), t('review.tagsLabel'))
    );
  } else if (item.field === 'newTags') {
    body = proposed ? (
      <NewTagRows value={item.value} drafts={newTags} setDrafts={setNewTags} disabled={busy} />
    ) : (
      <ul className="ai-chips">
        {item.value.map((n, i) => (
          <li key={i} className="ai-chip">
            {safeText(n.label)}
          </li>
        ))}
      </ul>
    );
  } else if (item.field === 'relations') {
    body = (
      <ul className="review-relations">
        {item.value.map((r) => (
          <li key={r.docId}>
            <DocChip docId={r.docId} /> <span className="hint">{safeText(r.reason)}</span>
          </li>
        ))}
      </ul>
    );
  } else if (editing) {
    body = (
      <div className="field">
        <label htmlFor={editId}>{t(isList ? 'review.editList' : 'review.editText')}</label>
        <textarea id={editId} rows={isList ? 5 : 6} value={draft} onChange={(e) => setDraft(e.target.value)} data-testid="review-edit-text" />
      </div>
    );
  } else if (isList) {
    body = (
      <ul className="ai-chips">
        {item.value.map((k) => (
          <li key={k} className="ai-chip">
            {safeText(k)}
          </li>
        ))}
      </ul>
    );
  } else {
    body = <p className="ai-text">{safeText(item.value as string)}</p>;
  }

  const editable = isText || isList;
  const fieldName = t(`review.fields.${item.field}`);
  return (
    <li className='review-item' data-testid='review-item' data-doc-id={item.docId} data-field={item.field} data-status={item.status}>
      <div className='review-item-head'>
        <h4>{fieldName}</h4>
        <div className='review-item-body'>{body}</div>
        {proposed && !editing && (
          <div className='review-item-acts'>
            {editable && (
              <Button variant='ghost' size='sm' disabled={busy} onClick={() => setEditing(true)} data-testid='review-edit'>
                {t('review.edit')}
              </Button>
            )}
            <IconButton label={t('review.rejectField', { field: fieldName })} size='sm' disabled={busy} onClick={() => void run({ decision: 'reject' })} data-testid='review-reject'>
              <IconClose size={16} />
            </IconButton>
            <IconButton label={item.field === 'tags' && keepTags.size < item.value.length ? t('review.acceptSome', { count: keepTags.size }) : t('review.acceptField', { field: fieldName })} size='sm' variant='secondary' disabled={busy || nothingKept} onClick={() => void accept()} data-testid='review-accept'>
              <IconCheck size={16} />
            </IconButton>
          </div>
        )}
      </div>
      {item.originalValue !== undefined && !editing && <p className='hint'>{t('review.edited')}</p>}
      {proposed && editing && (
        <div className='actions start'>
          <Button variant='primary' size='sm' disabled={busy || draft.trim() === ''} onClick={() => void saveEdit()} data-testid='review-edit-save'>
            {t('review.saveEdit')}
          </Button>
          <Button size='sm' disabled={busy} onClick={() => setEditing(false)} data-testid='review-edit-cancel'>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </li>
  );
}
