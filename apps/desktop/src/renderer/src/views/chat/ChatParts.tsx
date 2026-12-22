import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Channels, ResponseOf } from '@rl/core';
import { useAiUi } from '../../lib/aiUi';
import type { LinkHook } from '../../lib/markdown';
import { useReader } from '../../lib/reader';
import { safeText } from '../library/safeText';
import { labelNamesPage, parseLabLink, stripPage, type LabLink } from './labLinks';
import { useDocTitle, useProjectName } from './useLabels';
import './chat.css';

export type Turn = ResponseOf<Channels, 'chat:get'>['turns'][number] & { streaming?: boolean };
export type Card = Turn['cards'][number];

const short = (id: string) => id.slice(0, 8);

/** A `lab://` link as a button: it opens the reader (at the page), the note of a document, or a project. */
export function LabChip({
  link,
  label,
  quoted,
  citation,
  moved,
  hover,
  children,
}: {
  link: LabLink;
  label?: string;
  quoted?: { page: number | undefined; quote: string } | undefined;
  citation?: string | undefined;
  /** The page of the link is wrong: it is not repeated in the text (the state says both). */
  moved?: boolean;
  /** Handlers of the passage card; with them the chip has no native tooltip. */
  hover?: ButtonHTMLAttributes<HTMLButtonElement> | undefined;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { target, openReader } = useReader();
  const { openProject } = useAiUi();
  const title = useDocTitle(link.kind === 'project' ? null : link.docId);
  const projectName = useProjectName(link.kind === 'project' ? link.id : null);
  const written = label?.trim() || title || projectName || (link.kind === 'project' ? short(link.id) : short(link.docId));
  const name = safeText(moved ? stripPage(written) : written);
  const text =
    link.kind === 'doc' ? (link.page && !moved && !labelNamesPage(name, link.page) ? t('chat.chipDocPage', { name, page: link.page }) : name) : link.kind === 'note' ? t('chat.chipNote', { name }) : t('chat.chipProject', { name });
  const open = () => {
    if (link.kind === 'project') return openProject(link.id);
    // A paper of the pair on screen opens where it is: the split stays.
    const pair = target?.beside && (link.docId === target.docId || link.docId === target.beside) ? target : null;
    const opts = { ...(pair ? { beside: pair.beside!, onBeside: link.docId === pair.beside } : {}), ...(link.kind === 'note' ? { panel: 'fileNote' as const } : {}), ...(quoted ? { quote: quoted.quote } : {}) };
    openReader(pair ? pair.docId : link.docId, link.kind === 'note' ? undefined : quoted ? quoted.page : link.page, Object.keys(opts).length > 0 ? opts : undefined);
  };
  return (
    <button type="button" className="lab-chip" data-kind={link.kind} data-testid="lab-chip" data-citation={citation} title={hover ? undefined : t(`chat.chipOpen_${link.kind}`)} {...hover} onClick={(e) => (hover?.onClick?.(e), open())}>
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
