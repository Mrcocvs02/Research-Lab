import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/Button';
import { Menu } from '../../components/Menu';
import { useNotify } from '../../lib/notify';
import { rl } from '../../lib/rl';
import { citedDocIds, toLatex } from './latex';
import { toCheck, type Citation } from './sources';

/** "Copy" under an answer (D-673): LaTeX with `\cite` and the keys of the .bib files, Markdown, or the BibTeX entries of the cited papers. */
export function CopyMenu({ text, citations }: { text: string; citations: readonly Citation[] }) {
  const { t } = useTranslation();
  const { info, reportError } = useNotify();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const docIds = citedDocIds(text).slice(0, 500);

  const done = () => {
    const n = toCheck(citations);
    info(n > 0 ? `${t('chat.copy.done')} ${t('chat.copy.check', { count: n })}` : t('chat.copy.done'));
  };
  const latex = async () => {
    const keys = docIds.length > 0 ? (await rl.invoke('bib:keys', { docIds })).items : [];
    await navigator.clipboard.writeText(toLatex(text, new Map(keys.map((k) => [k.docId, k.key])), citations));
    done();
  };
  const none = docIds.length === 0 ? { disabled: true as const, disabledReason: t('chat.copy.noDocs') } : {};

  return (
    <div className="chat-copy">
      <span ref={anchor}>
        <Button size="sm" variant="ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="turn-copy">
          {t('chat.copy.button')}
        </Button>
      </span>
      <Menu
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        label={t('chat.copy.button')}
        placement="top-start"
        width={260}
        groups={[
          {
            id: 'answer',
            items: [
              { id: 'latex', label: t('chat.copy.latex'), testId: 'copy-latex', onSelect: () => void latex().catch(reportError) },
              { id: 'markdown', label: t('chat.copy.markdown'), testId: 'copy-markdown', onSelect: () => void navigator.clipboard.writeText(text).then(done, reportError) },
              { id: 'bibtex', label: t('chat.copy.bibtex'), testId: 'copy-bibtex', ...none, onSelect: () => void rl.invoke('bib:copy', { docIds }).then((r) => info(t('chat.copy.entries', { count: r.count })), reportError) },
            ],
          },
        ]}
      />
    </div>
  );
}
