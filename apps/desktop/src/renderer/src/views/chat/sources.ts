import { foldQuoteText, locateQuote, type Channels, type ResponseOf } from '@rl/core';
import type { Turn } from './ChatParts';

/** Sources of a conversation (D-661) and the checked links of an answer (D-662): the pure parts. */
export type ChatScope = NonNullable<ResponseOf<Channels, 'chat:get'>['turns'][number]['scope']>;
export type Citation = NonNullable<Turn['citations']>[number];

export const LIBRARY: ChatScope = { kind: 'library' };

/** The sources of a conversation are those of its last question. */
export const lastScope = (turns: readonly Turn[]): ChatScope => [...turns].reverse().find((x) => x.role === 'user')?.scope ?? LIBRARY;

export const scopeKey = (s: ChatScope | undefined): string =>
  !s || s.kind === 'library' ? '' : s.kind === 'project' ? `p:${s.projectId}` : s.kind === 'folder' ? `f:${s.folder}` : `d:${s.docIds.join(',')}`;

export const inFolder = (folder: string, paths: readonly string[]): boolean => paths.some((p) => p.startsWith(`${folder}/`));

/** Citations are in the order of the text: each link takes the next one of its document and page. Build one per render. */
export function citationTaker(citations: readonly Citation[]) {
  const left = [...citations];
  return (docId: string, page: number | undefined): Citation | undefined => {
    const at = left.findIndex((c) => c.docId === docId && c.page === (page ?? null));
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
}

/** What a chip says of its quote. A negation left out or just before it (`caution`) is its own state: the words are there, the meaning may not be. */
export type CitationState = 'verified' | 'moved' | 'check' | 'not-found';
export function citationState(c: Citation | undefined): CitationState | undefined {
  if (!c || c.status === 'unquoted' || c.status === 'unavailable') return undefined;
  return c.status !== 'not-found' && c.caution ? 'check' : c.status;
}

/** Citations the reader should look at before using the answer. */
export const toCheck = (citations: readonly Citation[]): number => citations.filter((c) => ['moved', 'check', 'not-found'].includes(citationState(c) ?? '')).length;

/** The context of a quote cut around its quoted words; null when they cannot be found in it. */
export function markParts(context: string, quote: string): Array<{ text: string; mark: boolean }> | null {
  const found = locateQuote(foldQuoteText(context), quote);
  if (!found) return null;
  const out: Array<{ text: string; mark: boolean }> = [];
  let at = 0;
  for (const r of found) {
    out.push({ text: context.slice(at, r.start), mark: false }, { text: context.slice(r.start, r.end), mark: true });
    at = r.end;
  }
  out.push({ text: context.slice(at), mark: false });
  return out.filter((p) => p.text !== '');
}

export function citationCounts(citations: readonly Citation[]) {
  const n = { found: 0, moved: 0, check: 0, notFound: 0, unquoted: 0, unavailable: 0 };
  for (const c of citations) {
    const state = citationState(c);
    // A quote found on another page is still a quote of the document; one to be checked is counted apart.
    if (state === 'verified' || state === 'moved') n.found++;
    if (state === 'moved') n.moved++;
    else if (state === 'check') n.check++;
    else if (state === 'not-found') n.notFound++;
    else if (c.status === 'unquoted') n.unquoted++;
    else if (c.status === 'unavailable') n.unavailable++;
  }
  return n;
}
