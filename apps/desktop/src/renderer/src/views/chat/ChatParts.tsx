import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Channels, ResponseOf } from '@rl/core';
import { useAiUi } from '../../lib/aiUi';
import type { LinkHook } from '../../lib/markdown';
import { useReader } from '../../lib/reader';
import { safeText } from '../library/safeText';
import { labelNamesPage, parseLabLink, type LabLink } from './labLinks';
import { useDocTitle, useProjectName } from './useLabels';
import './chat.css';

export type Turn = ResponseOf<Channels, 'chat:get'>['turns'][number] & { streaming?: boolean };
export type Card = Turn['cards'][number];

const short = (id: string) => id.slice(0, 8);

/** A `lab://` link as a button: it opens the reader (at the page), the note of a document, or a project. */
export function LabChip({ link, label, quoted, citation, children }: { link: LabLink; label?: string; quoted?: { page: number | undefined; quote: string } | undefined; citation?: string | undefined; children?: ReactNode }) {
  const { t } = useTranslation();
  const { openReader } = useReader();
  const { openProject } = useAiUi();
  const title = useDocTitle(link.kind === 'project' ? null : link.docId);
  const projectName = useProjectName(link.kind === 'project' ? link.id : null);
  const name = safeText(label?.trim() || title || projectName || (link.kind === 'project' ? short(link.id) : short(link.docId)));
  const text =
    link.kind === 'doc' ? (link.page && !labelNamesPage(name, link.page) ? t('chat.chipDocPage', { name, page: link.page }) : name) : link.kind === 'note' ? t('chat.chipNote', { name }) : t('chat.chipProject', { name });
  const open = () => {
    if (link.kind === 'doc' && quoted) openReader(link.docId, quoted.page, { quote: quoted.quote });
    else if (link.kind === 'doc') openReader(link.docId, link.page);
    else if (link.kind === 'note') openReader(link.docId, undefined, { panel: 'fileNote' });
    else openProject(link.id);
  };
  return (
    <button type="button" className="lab-chip" data-kind={link.kind} data-testid="lab-chip" data-citation={citation} title={t(`chat.chipOpen_${link.kind}`)} onClick={open}>
      {text}
      {children}
    </button>
  );
}

/**
 * Link rule for text written by the model: only the three `lab://` forms become chips. Every other target, `http(s)`
 * included, is shown as text and never followed (nothing of model output navigates, opens a window or loads a page).
 */
export const modelLinkHook: LinkHook = (href, label, key) => {
  const link = parseLabLink(href);
  if (link) return <LabChip key={key} link={link} label={label} />;
  const target = /^(https?:\/\/)/i.test(href) ? ` (${href})` : '';
  return (
    <span key={key} className="plain-link" data-testid="plain-link">
      {safeText(label + target)}
    </span>
  );
};

/** A document by title, as a chip that opens the reader. */
export function DocChip({ docId }: { docId: string }) {
  return <LabChip link={{ kind: 'doc', docId }} />;
}
