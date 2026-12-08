import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AnnotationImportCounts, AnnotationImportResult } from '@rl/core';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { ErrorNote } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { useLibraryEvents } from '../../../lib/events';
import { rl } from '../../../lib/rl';
import { safeText } from '../safeText';
import '../../chat/dialogs.css';

/** A path as its last two parts, "…/annotations/run-3": never a part of the user's own folders. */
const short = (p: string) => {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p;
};

/**
 * "Import annotations…" (D-594): choose a folder or a file, a preview that writes nothing, then the report with "Undo the import"
 * and "Sort the new concepts" (step 4 of the guided cleanup). A second import of the same files says there is nothing to change.
 */
export default function AnnotationImport({ onClose, onSort }: { onClose(): void; onSort(): void }) {
  const { t } = useTranslation();
  const { invalidateAll } = useLibraryEvents();
  const [path, setPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<AnnotationImportCounts | null>(null);
  const [result, setResult] = useState<AnnotationImportResult | null>(null);
  const [undone, setUndone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (f: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await f();
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const choose = (folder: boolean) =>
    act(async () => {
      const title = t(folder ? 'tax.annot.chooseFolder' : 'tax.annot.chooseFile');
      const f = folder ? await rl.invoke('dialog:chooseFolder', { purpose: 'resource-folder', title }) : await rl.invoke('dialog:chooseFile', { purpose: 'resource-file', title });
      if (!f) return;
      setPreview(null);
      setPath(f.path);
      setPreview(await rl.invoke('tagging:importPreview', { paths: [f.path] }));
    });
  const run = () =>
    act(async () => {
      if (!path) return;
      setResult(await rl.invoke('tagging:import', { paths: [path] }));
      invalidateAll();
    });
  const undo = () =>
    act(async () => {
      if (!result?.changeId) return;
      await rl.invoke('history:undo', { changeId: result.changeId });
      setUndone(true);
      invalidateAll();
    });

  const p = preview;
  return (
    <Dialog title={t('tax.annot.title')} onClose={onClose} testId="annot-dialog">
      <div className="dlg-scroll">
        {error && <ErrorNote testId="annot-error">{error}</ErrorNote>}
        {!result && (
          <div className="group">
            <p className="hint">{t('tax.annot.hint')}</p>
            <div className="actions">
              <Button busy={busy} onClick={() => void choose(true)} data-testid="annot-choose-folder">
                {t('tax.annot.chooseFolder')}
              </Button>
              <Button busy={busy} onClick={() => void choose(false)} data-testid="annot-choose-files">
                {t('tax.annot.chooseFile')}
              </Button>
            </div>
            {path && <p title={path}>{safeText(short(path))}</p>}
          </div>
        )}
        {p && !result && (
          <div className="group" data-testid="annot-preview">
            <p>{t('tax.annot.files', { n: p.files })}</p>
            <p data-testid="annot-matched">{t('tax.annot.matched', { n: p.matched })}</p>
            <details data-testid="annot-unmatched">
              <summary>{t('tax.annot.unmatched', { n: p.unmatched.length })}</summary>
              <ul>
                {p.unmatched.map((u) => (
                  <li key={u.file}>
                    {safeText(u.file)} · {safeText(u.paperId)} · {t(u.reason === 'none' ? 'tax.annot.noPaper' : 'tax.annot.manyPapers')}
                  </li>
                ))}
              </ul>
            </details>
            <details data-testid="annot-invalid">
              <summary>{t('tax.annot.invalid', { n: p.invalid.length })}</summary>
              <ul>
                {p.invalid.map((x) => (
                  <li key={x.file}>
                    {safeText(x.file)} · {t(`tax.annot.reason_${x.reason}`, { defaultValue: t('tax.annot.reason_read') })}
                  </li>
                ))}
              </ul>
            </details>
            <p data-testid="annot-new">{t('tax.annot.newTags', { n: p.newTags })}</p>
            <p data-testid="annot-reused">{t('tax.annot.reused', { n: p.reusedTags })}</p>
            <p data-testid="annot-present">{t('tax.annot.present', { n: p.alreadyPresent })}</p>
            <p data-testid="annot-nodes">{t('tax.annot.nodes', { n: p.nodesToCreate })}</p>
          </div>
        )}
        {result && (
          <div className="group" data-testid="annot-report">
            <p role="status">{undone ? t('tax.annot.undone') : result.changeId === null ? t('tax.annot.nothing') : t('tax.annot.report', { docs: result.documentsChanged, nodes: result.createdNodeIds.length })}</p>
          </div>
        )}
      </div>
      <div className="actions dlg-foot">
        {result ? (
          <>
            {result.changeId && !undone && (
              <>
                <Button busy={busy} onClick={() => void undo()} data-testid="annot-undo">
                  {t('tax.annot.undo')}
                </Button>
                <Button onClick={onSort} data-testid="annot-sort">
                  {t('tax.annot.sort')}
                </Button>
              </>
            )}
            <Button variant="primary" onClick={onClose} data-testid="annot-close">
              {t('common.close')}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" busy={busy} disabled={!p || p.matched === 0} disabledReason={t('tax.annot.noneMatched')} onClick={() => void run()} data-testid="annot-confirm">
              {t('tax.annot.confirm')}
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
