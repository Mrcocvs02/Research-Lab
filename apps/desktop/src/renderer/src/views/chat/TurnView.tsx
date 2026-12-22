import { useMemo, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { parseBlocks, renderBlocks, type LinkHook } from '../../lib/markdown';
import { safeText } from '../library/safeText';
import { DocChip, LabChip, modelLinkHook, type Card, type Turn } from './ChatParts';
import { formatTokens, formatUsd } from './format';
import { parseLabLink, type LabLink } from './labLinks';
import { useScopeName } from './SourcePicker';
import { citationCounts, citationTaker, type Citation } from './sources';
import { useDocTitle } from './useLabels';
import './chat.css';

/** A link of an answer with the state of its quote. Only a checked quote says something; the rest is counted below. */
function CitedChip({ link, label, citation }: { link: Extract<LabLink, { kind: 'doc' }>; label: string; citation: Citation | undefined }) {
  const { t } = useTranslation();
  const state = citation && (citation.status === 'verified' || citation.status === 'moved' || citation.status === 'not-found') ? citation.status : undefined;
  const quoted = (state === 'verified' || state === 'moved') && citation?.quote ? { page: citation.foundPage ?? link.page, quote: citation.quote } : undefined;
  return (
    <LabChip link={link} label={label} quoted={quoted} citation={state}>
      {state === 'verified' && (
        <span className="lab-chip__state">
          <span aria-hidden="true">✓</span>
          <span className="sr-only">{t('chat.citation.verified')}</span>
        </span>
      )}
      {state === 'moved' && <span className="lab-chip__state">{citation?.page ? t('chat.citation.moved', { found: citation.foundPage, page: citation.page }) : t('chat.citation.movedNoPage', { found: citation?.foundPage })}</span>}
      {state === 'not-found' && <span className="lab-chip__state">{t('chat.citation.notFound')}</span>}
    </LabChip>
  );
}

/** The text of an answer, each link to a document with the state of its quote. */
function AnswerText({ text, citations }: { text: string; citations: readonly Citation[] | undefined }) {
  // A new taker at every render: `renderBlocks` calls the hook in the order of the text.
  const take = citationTaker(citations ?? []);
  const hook: LinkHook = (href, label, key) => {
    const link = parseLabLink(href);
    return link?.kind === 'doc' ? <CitedChip key={key} link={link} label={label} citation={take(link.docId, link.page)} /> : modelLinkHook(href, label, key);
  };
  return (
    <div className="markdown chat-md" data-testid="markdown">
      {renderBlocks(parseBlocks(text), hook)}
    </div>
  );
}

/** "4 quotes verified, 1 not found in the text", with the rest in the details. */
function Citations({ citations }: { citations: readonly Citation[] }) {
  const { t } = useTranslation();
  const n = citationCounts(citations);
  if (n.found === 0 && n.notFound === 0) return null;
  const line = [n.found > 0 && t('chat.citation.found', { count: n.found }), n.notFound > 0 && t('chat.citation.missing', { count: n.notFound })].filter(Boolean).join(', ');
  return (
    <details className="chat-citations" data-testid="turn-citations">
      <summary>{line}</summary>
      {(['moved', 'unquoted', 'unavailable'] as const).map((k) => n[k] > 0 && <p key={k}>{t(`chat.citation.count_${k}`, { count: n[k] })}</p>)}
      <p>{t('chat.citation.explain')}</p>
    </details>
  );
}

const MAX_CARD_DOCS = 5;

const TOOLS = ['search_library', 'get_document', 'read_pages', 'list_notes', 'read_note', 'write_ai_field'] as const;
type Tool = (typeof TOOLS)[number];
const TOOL_GLYPH: Record<Tool, string> = { search_library: '⌕', get_document: '▤', read_pages: '☰', list_notes: '✎', read_note: '✎', write_ai_field: '✦' };
const isTool = (n: string): n is Tool => (TOOLS as readonly string[]).includes(n);

/**
 * A tool the assistant used (4.12): icon, translated label, a translated result built from the data of the card, and the
 * technical text of the tool (in English, it wraps) in a closed section.
 */
export function CardView({ card }: { card: Card }) {
  const { t } = useTranslation();
  const known = isTool(card.name);
  const firstTitle = useDocTitle(card.docIds[0] ?? null);
  const doc = safeText(firstTitle ?? '');
  return (
    <li className="chat-card" data-testid="chat-card" data-status={card.status} data-tool={card.name}>
      <div className="chat-card-head">
        <span className="chat-card-name">
          {known && (
            <span className="chat-card-icon" aria-hidden="true">
              {TOOL_GLYPH[card.name as Tool]}
            </span>
          )}
          {known ? t(`chat.tool.${card.name}`) : safeText(card.name)}
        </span>
        <span className={`badge chat-card-status-${card.status}`}>{t(`chat.card.${card.status}`)}</span>
      </div>
      {known && card.status !== 'running' && <p className="chat-card-summary">{card.status === 'failed' ? t('chat.tool.failed') : t(`chat.tool.result.${card.name}`, { count: card.docIds.length, doc: doc || t('chat.tool.aDoc') })}</p>}
      {card.docIds.length > 0 && (
        <p className="chat-card-docs">
          {card.docIds.slice(0, MAX_CARD_DOCS).map((id) => (
            <DocChip key={id} docId={id} />
          ))}
          {card.docIds.length > MAX_CARD_DOCS && <span className="hint">{t('chat.card.more', { count: card.docIds.length - MAX_CARD_DOCS })}</span>}
        </p>
      )}
      <details className="chat-card-tech">
        <summary>{t('chat.tool.details')}</summary>
        <p>{safeText(card.summary)}</p>
      </details>
    </li>
  );
}

function errorText(code: string, t: TFunction): string {
  switch (code) {
    case 'CANCELLED':
      return t('chat.errors.cancelled');
    case 'AI_BUDGET_EXCEEDED':
      return t('chat.errors.cap');
    case 'no-access':
      return t('chat.errors.noAccess');
    case 'offline':
      return t('chat.errors.offline');
    default:
      return t('chat.errors.generic');
  }
}

function Usage({ usage }: { usage: NonNullable<Turn['usage']> }) {
  const { t } = useTranslation();
  return (
    <p className="chat-usage hint" data-testid="turn-usage">
      {t('chat.turnUsage', { input: formatTokens(usage.inputTokens), output: formatTokens(usage.outputTokens) })}
      {usage.usd !== null ? ` · ${formatUsd(usage.usd)}` : ''}
    </p>
  );
}

/** One turn: the user's text as written, or the answer, clearly marked as generated by the AI. */
export function TurnView({ turn, modelLabel, showScope = false }: { turn: Turn; modelLabel: string; showScope?: boolean }) {
  const { t } = useTranslation();
  const body = useMemo<ReactNode>(
    () => (turn.role === 'assistant' ? <AnswerText text={turn.text} citations={turn.citations} /> : <p className="chat-user-text">{safeText(turn.text)}</p>),
    [turn.role, turn.text, turn.citations],
  );
  const scopeName = useScopeName(turn.scope);
  if (turn.role === 'user') {
    return (
      <li className="chat-turn user" data-testid="chat-turn-user">
        {body}
        {turn.contextDocIds.length > 0 && <p className="hint">{t('chat.withDocs', { count: turn.contextDocIds.length })}</p>}
        {showScope && (
          <p className="hint" data-testid="turn-scope">
            {t('chat.sources.chip', { name: scopeName })}
          </p>
        )}
      </li>
    );
  }
  return (
    <li className="chat-turn ai" data-testid="chat-turn-ai" aria-busy={turn.streaming || undefined}>
      <div className="ai-mark" data-testid="ai-mark">
        <span className="badge ai">{t('chat.generated')}</span>
        <span className="hint">{modelLabel}</span>
      </div>
      {body}
      {turn.streaming && turn.text === '' && <p className="hint" role="status">{t('chat.thinking')}</p>}
      {turn.cards.length > 0 && (
        <ul className="chat-cards" aria-label={t('chat.cards')}>
          {turn.cards.map((c) => (
            <CardView key={c.id} card={c} />
          ))}
        </ul>
      )}
      {turn.error && (
        <p className="chat-turn-error" role="alert" data-testid="turn-error" data-code={turn.error.code}>
          {errorText(turn.error.code, t)}
        </p>
      )}
      {turn.citations && <Citations citations={turn.citations} />}
      {turn.usage && <Usage usage={turn.usage} />}
    </li>
  );
}
