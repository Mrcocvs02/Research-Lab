import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { RELEVANCE_SCALE, snapRelevance, type TagMeta } from '@rl/core';
import { Popover } from '../../../components/Popover';
import { useLibraryEvents } from '../../../lib/events';
import { useNotify } from '../../../lib/notify';
import { rl } from '../../../lib/rl';
import { safeText } from '../safeText';

/**
 * The weight of a tag of a paper set by hand (D-591): the 5 steps as buttons (not radios: arrows would write a change at each
 * step), the current one pressed; aspect, role, quote and who gave the weight below, read only. A click saves at once (one undoable
 * change, "Undo" in the notice) and the focus goes back to the chip; Escape closes without changing anything.
 */
export default function TagWeight({ anchor, docId, tagId, weight, meta, onClose, onSaved }: {
  anchor: RefObject<HTMLButtonElement | null>;
  docId: string;
  tagId: string;
  weight: number;
  meta: TagMeta | undefined;
  onClose(): void;
  /** After the change: the card puts the focus back on the chip once it has reloaded. */
  onSaved(): void;
}) {
  const { t, i18n } = useTranslation();
  const { invalidate } = useLibraryEvents();
  const { info, reportError } = useNotify();
  const fmt = (v: number) => v.toLocaleString(i18n.language, { minimumFractionDigits: 1 });
  const step = (v: number) => t(`tagMeta.steps.s${Math.round(snapRelevance(v) * 100)}`);
  const current = snapRelevance(weight);
  const who = !meta ? null : meta.model === 'user' ? t('doc.weightByYou') : meta.model === 'import' ? t('doc.weightByImport') : meta.model;

  const pick = async (v: number) => {
    onClose();
    anchor.current?.focus();
    try {
      const { changeId } = await rl.invoke('tagging:setWeight', { docId, tagId, relevance: v });
      onSaved();
      invalidate('documents');
      const undo = () =>
        void rl.invoke('history:undo', { changeId }).then(() => {
          onSaved();
          invalidate('documents');
        }, reportError);
      info(t('doc.weightChanged'), { label: t('doc.weightUndo'), run: undo });
    } catch (e) {
      reportError(e);
    }
  };

  return (
    <Popover anchor={anchor} open onClose={onClose} label={t('doc.weightTitle')} width={260}>
      <div className="tag-weight-pop" data-testid="tag-weight-pop">
        {[...RELEVANCE_SCALE].reverse().map((v) => (
          <button key={v} type="button" className="rl-btn rl-btn--ghost rl-btn--sm" data-testid="tag-weight-option" data-value={v} aria-pressed={v === current} autoFocus={v === current} onClick={() => void pick(v)}>
            <span aria-hidden="true">{v === current ? '✓ ' : ''}</span>
            {fmt(v)} {step(v)}
          </button>
        ))}
        {meta && (
          <div className="hint">
            {(meta.aspect || meta.role) && <p>{[meta.aspect && t(`tagMeta.aspects.${meta.aspect}`), meta.role && t(`tagMeta.roles.${meta.role}`)].filter(Boolean).join(' · ')}</p>}
            {meta.evidence && <p>«{safeText(meta.evidence.quote)}»</p>}
            <p>{t('doc.weightBy', { who: safeText(who ?? ''), date: new Date(meta.at).toLocaleDateString(i18n.language) })}</p>
          </div>
        )}
      </div>
    </Popover>
  );
}
