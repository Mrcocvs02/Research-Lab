import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { placePopover } from '../../components/Popover';
import { safeText } from '../library/safeText';
import { LabChip } from './ChatParts';
import type { LabLink } from './labLinks';
import { citationState, markParts, type Citation, type CitationState } from './sources';
import { useDocTitle } from './useLabels';

const OPEN_MS = 350;
const CLOSE_MS = 200;

/** One card at a time: opening one closes the other (the pointer on a chip, the focus on another). */
let closeOpen: (() => void) | null = null;

/** Text and icon, never colour alone. */
function useStateText(citation: Citation | undefined, state: CitationState | undefined): string {
  const { t } = useTranslation();
  if (!state || !citation) return '';
  if (state === 'not-found') return t('chat.citation.notFound');
  const moved = citation.status === 'moved' ? (citation.page ? t('chat.citation.moved', { found: citation.foundPage, page: citation.page }) : t('chat.citation.movedNoPage', { found: citation.foundPage })) : '';
  if (state === 'check') return [t('chat.citation.check'), moved].filter(Boolean).join(' · ');
  return moved || t('chat.citation.verified');
}

/** The passage behind a chip, beside it and never over it. */
function Card({ id, anchor, citation, state, onEnter, onLeave }: { id: string; anchor: HTMLElement; citation: Citation; state: CitationState; onEnter(): void; onLeave(): void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const title = safeText(useDocTitle(citation.docId) ?? citation.docId.slice(0, 8));
  const stateText = useStateText(citation, state);
  const page = citation.foundPage ?? citation.page;
  const parts = citation.context && citation.quote ? markParts(citation.context, citation.quote) : null;

  useLayoutEffect(() => {
    const el = box.current!;
    const a = anchor.getBoundingClientRect();
    // As tall as the larger side of the chip allows, so that it never has to cover it.
    const maxHeight = Math.max(a.top, window.innerHeight - a.bottom) - 16;
    const p = placePopover({ top: a.top, left: a.left, width: a.width, height: a.height }, { width: el.offsetWidth, height: Math.min(el.scrollHeight, maxHeight) }, { width: window.innerWidth, height: window.innerHeight }, 'top-start');
    setPos({ top: p.top, left: p.left, maxHeight });
  }, [anchor, title]);

  return createPortal(
    <div ref={box} id={id} role="tooltip" className="rl-popover passage-card" data-testid="passage-card" onMouseEnter={onEnter} onMouseLeave={onLeave} style={{ width: 340, top: pos?.top ?? 0, left: pos?.left ?? 0, maxHeight: pos?.maxHeight, visibility: pos ? 'visible' : 'hidden' }}>
      <p className="passage-card__title">{title}</p>
      <p className="passage-card__state" data-state={state}>
        <span aria-hidden="true">{state === 'verified' ? '✓ ' : '⚠ '}</span>
        {page ? `p. ${page} · ` : ''}
        {stateText}
      </p>
      {state === 'check' && <p className="passage-card__caution">{t('chat.citation.negation')}</p>}
      {parts ? (
        <blockquote>…{parts.map((p, i) => (p.mark ? <mark key={i}>{safeText(p.text)}</mark> : <span key={i}>{safeText(p.text)}</span>))}…</blockquote>
      ) : (
        <blockquote>«{safeText(citation.quote ?? '')}»</blockquote>
      )}
    </div>,
    document.body,
  );
}

/** A link of an answer with the state of its quote; hovering or focusing it shows the passage (D-674). */
export function CitedChip({ link, label, citation }: { link: Extract<LabLink, { kind: 'doc' }>; label: string; citation: Citation | undefined }) {
  const state = citationState(citation);
  const stateText = useStateText(citation, state);
  const found = citation && (citation.status === 'verified' || citation.status === 'moved') && citation.quote;
  const quoted = found ? { page: citation.foundPage ?? link.page, quote: citation.quote! } : undefined;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const withCard = state !== undefined && !!citation?.quote;

  const stay = useCallback(() => clearTimeout(timer.current), []);
  const close = useCallback(() => {
    clearTimeout(timer.current);
    setAnchor(null);
  }, []);
  const later = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAnchor(null), CLOSE_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!anchor) return;
    closeOpen?.();
    closeOpen = close;
    // Escape closes the card and nothing else; a scroll of the conversation moves the chip away from it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    };
    const onScroll = (e: Event) => !(e.target as Element | null)?.closest?.('.passage-card') && close();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (closeOpen === close) closeOpen = null;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor, close]);

  return (
    <>
      <LabChip
        link={link}
        label={label}
        quoted={quoted}
        citation={state}
        moved={citation?.status === 'moved'}
        hover={
          withCard
            ? {
                'aria-describedby': anchor ? id : undefined,
                onMouseEnter: (e) => {
                  const el = e.currentTarget;
                  clearTimeout(timer.current);
                  timer.current = setTimeout(() => setAnchor(el), OPEN_MS);
                },
                onMouseLeave: later,
                onFocus: (e) => (clearTimeout(timer.current), setAnchor(e.currentTarget)),
                onBlur: close,
                onClick: close,
              }
            : undefined
        }
      >
        {state === 'verified' && (
          <span className="lab-chip__state">
            <span aria-hidden="true">✓</span>
            <span className="sr-only">{stateText}</span>
          </span>
        )}
        {state && state !== 'verified' && (
          <span className="lab-chip__state">
            <span aria-hidden="true">⚠ </span>
            {stateText}
          </span>
        )}
      </LabChip>
      {anchor && citation && state && <Card id={id} anchor={anchor} citation={citation} state={state} onEnter={stay} onLeave={later} />}
    </>
  );
}
