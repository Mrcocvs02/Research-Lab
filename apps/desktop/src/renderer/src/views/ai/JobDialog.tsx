import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AI_LIMITS, type AiJobField, type Channels, type ReasoningLevel, type ResponseOf, type TaggingEstimate } from '@rl/core';
import { Dialog } from '../../components/Dialog';
import { CheckField, ErrorNote } from '../../components/ui';
import { useAiUi } from '../../lib/aiUi';
import { useJobs } from '../../lib/jobs';
import { useNotify } from '../../lib/notify';
import { rl } from '../../lib/rl';
import { useApp } from '../../state/app-context';
import { formatTokens, formatUsd } from '../chat/format';
import '../chat/dialogs.css';
import { safeText } from '../library/safeText';
import { aiErrorText } from './aiErrors';
import { useAiAvailability } from './useAiAvailability';

type Estimate = ResponseOf<Channels, 'jobs:estimate'>;

export const JOB_FIELDS: AiJobField[] = ['tags', 'description', 'summary', 'keywords', 'synonyms'];
const REASONING: ReasoningLevel[] = ['low', 'medium', 'high'];

/**
 * Bulk AI job (selection of the library, or one document): choose fields, see what would go and what it would cost, then
 * confirm. Tags go through tagging v2 (D-592: `tagging:estimate`, then `tagging:start`), always with the tagging model, never a
 * model chosen here (never Haiku); the other fields through `jobs:estimate`/`jobs:start` with the model and reasoning chosen.
 * `deep`: "Deepen the tags with Opus" on one paper (`tagging:deepen`), only the tags block. Progress follows in Activity.
 */
export function JobDialog({ docIds, onClose, deep = false }: { docIds: string[]; onClose(): void; deep?: boolean }) {
  const { t } = useTranslation();
  const { config } = useApp();
  const { refresh } = useJobs();
  const { info } = useNotify();
  const { goTo } = useAiUi();
  const ids = { model: useId(), reasoning: useId() };
  const models = config?.ai.models ?? [];
  const [fields, setFields] = useState<AiJobField[]>(['tags', 'description']);
  const [modelChoice, setModel] = useState<string | null>(null);
  const [reasoningChoice, setReasoning] = useState<ReasoningLevel | null>(null);
  const model = modelChoice ?? config?.ai.defaultModel ?? models[0]?.id ?? '';
  const tagsOn = deep || fields.includes('tags');
  const others = useMemo(() => (deep ? [] : fields.filter((f) => f !== 'tags')), [deep, fields]);
  const reasoning = reasoningChoice ?? config?.ai.defaultReasoning ?? 'low';
  const [regenerate, setRegenerate] = useState(false);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [tagEst, setTagEst] = useState<TaggingEstimate | null>(null);
  // A tagging run already started by a confirmation whose second half (the other fields) failed: a retry does not start it again.
  const tagsStarted = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [starting, setStarting] = useState(false);
  const ticket = useRef(0);
  // The estimate needs no network, but the job does: say it at once instead of after the confirmation.
  const { loading, reason: unavailable } = useAiAvailability();
  const blocked = unavailable !== null && unavailable !== 'no-folders';
  // Without an enabled folder nothing could be sent (D-339): the dialog does not open, a notice leads to the settings.
  const noFolders = unavailable === 'no-folders';
  useEffect(() => {
    if (!noFolders) return;
    info(t('jobs.noFolders'), { label: t('jobs.enableFolders'), run: () => goTo('settings', { focus: 'aiFolders' }) });
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noFolders]);

  const tooMany = docIds.length > AI_LIMITS.jobDocs;
  const request = useMemo(() => ({ kind: 'suggest' as const, docIds, fields: others, model, reasoning, regenerate, pipeline: 'analysis' as const }), [docIds, others, model, reasoning, regenerate]);

  useEffect(() => {
    setEstimate(null);
    setTagEst(null);
    setError(null);
    if (tooMany) return;
    const mine = ++ticket.current;
    const fail = (e: unknown) => mine === ticket.current && setError(e);
    if (tagsOn) rl.invoke('tagging:estimate', { docIds, ...(deep ? { deep: true } : { regenerate }) }).then((r) => mine === ticket.current && setTagEst(r), fail);
    if (others.length > 0 && model !== '') rl.invoke('jobs:estimate', request).then((r) => mine === ticket.current && setEstimate(r), fail);
  }, [request, tooMany, tagsOn, others.length, model, docIds, deep, regenerate]);

  const toggle = (f: AiJobField) => setFields((cur) => (cur.includes(f) ? cur.filter((x) => x !== f) : JOB_FIELDS.filter((x) => x === f || cur.includes(x))));
  const p = estimate?.preview;
  const tagsGo = tagsOn && !tagsStarted.current && (tagEst?.toSend ?? 0) > 0;
  const jobGo = others.length > 0 && Boolean(estimate && estimate.toSend > 0);
  const ready = (!tagsOn || tagEst !== null) && (others.length === 0 || estimate !== null);
  const canStart = ready && (tagsGo || jobGo) && !tagEst?.overCap && !p?.overCap && !blocked && !starting;
  const modelName = (id: string) => models.find((m) => m.id === id)?.label || id;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      if (tagsGo) {
        await (deep ? rl.invoke('tagging:deepen', { docId: docIds[0]!, confirmed: true }) : rl.invoke('tagging:start', { docIds, confirmed: true, regenerate }));
        tagsStarted.current = true;
      }
      if (jobGo) await rl.invoke('jobs:start', { ...request, confirmed: true });
      info(t('jobs.started'));
      void refresh();
      onClose();
    } catch (e) {
      setError(e);
      setStarting(false);
    }
  };

  if (loading || noFolders) return null;
  return (
    <Dialog title={t(deep ? 'jobs.taggingEst.deepTitle' : 'jobs.dialog.title')} onClose={onClose} testId="job-dialog">
      <div className="dlg-scroll">
        <p>{t('jobs.dialog.intro', { count: docIds.length })}</p>
        {!deep && (
          <fieldset className="group">
            <legend>{t('jobs.dialog.fields')}</legend>
            {JOB_FIELDS.map((f) => (
              <CheckField key={f} label={t(`jobs.fields.${f}`)} checked={fields.includes(f)} onChange={() => toggle(f)} data-testid={`job-field-${f}`} />
            ))}
          </fieldset>
        )}
        {others.length > 0 && (
          <div className="two-col">
            <div className="field">
              <label htmlFor={ids.model}>{t('chat.model')}</label>
              <select id={ids.model} value={model} onChange={(e) => setModel(e.target.value)} data-testid="job-model">
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={ids.reasoning}>{t('chat.reasoning')}</label>
              <select id={ids.reasoning} value={reasoning} onChange={(e) => setReasoning(e.target.value as ReasoningLevel)} data-testid="job-reasoning">
                {REASONING.map((r) => (
                  <option key={r} value={r}>
                    {t(`settings.library.reasoning${r === 'low' ? 'Low' : r === 'medium' ? 'Medium' : 'High'}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        {!deep && <CheckField label={t('jobs.dialog.regenerate')} hint={t('jobs.dialog.regenerateHint')} checked={regenerate} onChange={(e) => setRegenerate(e.target.checked)} data-testid="job-regenerate" />}

        <section className="group" aria-live="polite" data-testid="job-estimate">
          <h3>{t('jobs.dialog.estimate')}</h3>
          {blocked && (
            <div className="callout" role="status" data-testid="job-unavailable" data-reason={unavailable}>
              <p>{t(`chat.unavailable.${unavailable}`)}</p>
              <p className="hint">{t(`chat.unavailable.fix_${unavailable}`)}</p>
            </div>
          )}
          {tooMany && <ErrorNote testId="job-too-many">{t('jobs.dialog.tooMany', { limit: AI_LIMITS.jobDocs })}</ErrorNote>}
          {!tagsOn && others.length === 0 && <p className="hint">{t('jobs.dialog.noFields')}</p>}
          {!ready && !error && !tooMany && <p className="hint">{t('common.loading')}</p>}
          {tagEst && (
            <div className="callout" data-testid="job-tagging-estimate">
              <h4>{t('jobs.taggingEst.title')}</h4>
              <p data-testid="tagging-cost">{tagEst.estimatedUsd === null ? t('jobs.taggingEst.noPrice') : t('jobs.taggingEst.cost', { usd: formatUsd(tagEst.estimatedUsd) })}</p>
              <p className="hint">
                {tagEst.capUsd === null
                  ? t('jobs.taggingEst.capsNoMonth', { job: formatUsd(tagEst.jobCapUsd), month: formatUsd(tagEst.monthUsd) })
                  : t('jobs.taggingEst.caps', { job: formatUsd(tagEst.jobCapUsd), cap: formatUsd(tagEst.capUsd), month: formatUsd(tagEst.monthUsd) })}
              </p>
              {tagEst.overCap && <ErrorNote testId="tagging-over-cap">{t('jobs.taggingEst.overCap')}</ErrorNote>}
              <p data-testid="tagging-model">{t('jobs.taggingEst.model', { model: modelName(tagEst.model) })}</p>
              <p className="hint">{t('jobs.taggingEst.source')}</p>
              <p data-testid="tagging-to-send">{t('jobs.taggingEst.toSend', { count: tagEst.toSend })}</p>
              {tagEst.skipped > 0 && <p data-testid="tagging-skipped">{t('jobs.taggingEst.skipped', { count: tagEst.skipped })}</p>}
              {tagEst.refused.length > 0 && (
                <p data-testid="tagging-refused">
                  {t('jobs.taggingEst.refused', { count: tagEst.refused.length })} {[...new Set(tagEst.refused.map((r) => t(`chat.preview.reason_${r.reason}`, { defaultValue: r.reason })))].join('; ')}
                </p>
              )}
              <p>{t('jobs.taggingEst.tokens', { input: formatTokens(tagEst.approxInputTokens), output: formatTokens(tagEst.approxOutputTokens) })}</p>
              {deep && <p data-testid="tagging-deep-note">{t('jobs.taggingEst.deep')}</p>}
            </div>
          )}
          {estimate && p && (
            <>
              <p data-testid="job-size">
                {t('chat.preview.tokens', { tokens: formatTokens(p.approxInputTokens) })} ·{' '}
                {p.estimatedUsd === null ? t('chat.preview.noPrice') : t('chat.preview.cost', { usd: formatUsd(p.estimatedUsd) })}
              </p>
              <p data-testid="job-to-send">{t('jobs.dialog.toSend', { count: estimate.toSend })}</p>
              <p data-testid="job-allowed">{t('jobs.dialog.allowed', { count: p.allowed.length })}</p>
              {estimate.skipped > 0 && <p data-testid="job-skipped">{t('jobs.dialog.skipped', { count: estimate.skipped })}</p>}
              {p.refused.length > 0 && (
                <p data-testid="job-refused">
                  {t('jobs.dialog.refused', { count: p.refused.length })}{' '}
                  {[...new Set(p.refused.map((r) => t(`chat.preview.reason_${r.reason}`)))].join('; ')}
                </p>
              )}
              {p.folders.length > 0 && (
                <p data-testid="job-folders">
                  {t('chat.preview.folders')} {p.folders.map((f) => safeText(f || '/')).join(', ')}
                </p>
              )}
              {p.overCap && <ErrorNote testId="job-over-cap">{t('jobs.dialog.overCap')}</ErrorNote>}
              {p.needsConfirmation && !p.overCap && <p className="callout" data-testid="job-needs-confirmation">{t('jobs.dialog.bigJob')}</p>}
            </>
          )}
          {ready && !tooMany && (tagsOn || others.length > 0) && !tagsGo && !jobGo && <p className="hint" data-testid="job-nothing">{t('jobs.dialog.nothing')}</p>}
          {error ? <ErrorNote testId="job-error-note">{aiErrorText(error, t)}</ErrorNote> : null}
        </section>
        <p className="hint">{t(others.length === 0 ? 'jobs.dialog.noteTags' : tagsOn ? 'jobs.dialog.noteMixed' : 'jobs.dialog.note')}</p>
      </div>
      <div className="actions dlg-foot">
        <button type="button" onClick={onClose} data-testid="job-cancel-dialog">
          {t('common.cancel')}
        </button>
        <button type="button" className="primary" onClick={() => void start()} disabled={!canStart} data-testid="job-confirm">
          {t('jobs.dialog.confirm')}
        </button>
      </div>
    </Dialog>
  );
}
