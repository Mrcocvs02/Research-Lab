import { AI_LIMITS, citedLinks, foldQuoteText, locateQuote, quoteCaution, quoteContext, quoteIsUsable, withoutFirstLine, type CitedLink, type FoldedText } from '@rl/core';
import type { ChatTurn } from './chat-store.js';

export type ChatCitation = NonNullable<ChatTurn['citations']>[number];

export interface DocText {
  pages: ReadonlyArray<{ page: number; text: string }>;
  /** A limit cut the text: a quote that is not found may still be in the document. */
  truncated: boolean;
}

const breathe = () => new Promise<void>((r) => setImmediate(r));

interface Found {
  page: number;
  caution?: 'negation';
  context: string;
}

/** One document of the turn: its pages, folded once, and the search of a quote in them. */
function searcher(doc: DocText) {
  const text = new Map(doc.pages.map((p) => [p.page, p.text]));
  const cache = new Map<string, FoldedText>();
  const fold = async (key: string, raw: () => string): Promise<FoldedText> => {
    let folded = cache.get(key);
    if (!folded) {
      await breathe(); // a long book must not hold the main process
      cache.set(key, (folded = foldQuoteText(raw())));
    }
    return folded;
  };
  /** The quote on page `n`, or with `pair` across pages `n` and `n + 1`, the running head of the second set aside or not. */
  const on = async (n: number, quote: string, pair = false): Promise<Found | null> => {
    const a = text.get(n);
    const b = pair ? text.get(n + 1) : '';
    if (a === undefined || b === undefined) return null;
    for (const headless of pair ? [false, true] : [false]) {
      const hay = await fold(`${n}${pair ? (headless ? '-' : '+') : ''}`, () => (pair ? `${a}\n${headless ? withoutFirstLine(b) : b}` : a));
      const at = locateQuote(hay, quote);
      if (!at) continue;
      const caution = quoteCaution(hay.raw, at);
      return { page: n, context: quoteContext(hay.raw, at), ...(caution ? { caution } : {}) };
    }
    return null;
  };
  /** Where the quote is: the cited page (or across it and the next), else the page nearest to it. */
  return async (quote: string, cited: number | null): Promise<Found | null> => {
    if (cited !== null) {
      const here = await on(cited, quote);
      if (here) return here;
      // A quote wholly on the next page is moved there, not "across the two".
      if (!(await on(cited + 1, quote))) {
        const across = await on(cited, quote, true);
        if (across) return across;
      }
    }
    const near = [...text.keys()].sort((x, y) => Math.abs(x - (cited ?? 1)) - Math.abs(y - (cited ?? 1)) || x - y);
    for (const pair of [false, true]) {
      for (const n of near) {
        const found = await on(n, quote, pair);
        if (found) return found;
      }
    }
    return null;
  };
}

/**
 * Checks the links of an answer against the text of the documents (D-662), on this machine: nothing is sent. `load` gives the
 * text of a document, or null when it may not be used (not a source, not visible) or cannot be read. Never throws; when
 * `signal` aborts it stops at once and returns nothing (a half-checked answer would mislead).
 */
export async function checkCitations(markdown: string, load: (docId: string) => Promise<DocText | null>, signal?: AbortSignal): Promise<ChatCitation[]> {
  let stop!: () => void;
  const aborted = new Promise<null>((r) => (stop = () => r(null)));
  signal?.addEventListener('abort', stop, { once: true });
  const docs = new Map<string, Promise<{ find: ReturnType<typeof searcher>; truncated: boolean } | null>>();
  const open = (id: string) => {
    let d = docs.get(id);
    if (!d) docs.set(id, (d = load(id).then((t) => (t ? { find: searcher(t), truncated: t.truncated } : null)).catch(() => null)));
    return d;
  };
  const check = async (l: CitedLink): Promise<ChatCitation> => {
    const base = { docId: l.docId, page: l.page, quote: l.quote };
    const doc = await open(l.docId);
    if (!doc) return { ...base, status: 'unavailable' };
    if (l.quote === null || !quoteIsUsable(l.quote)) return { ...base, status: 'unquoted' };
    const found = await doc.find(l.quote, l.page);
    if (!found) return { ...base, status: doc.truncated ? 'unavailable' : 'not-found' };
    const { page, ...seen } = found;
    if (page === l.page) return { ...base, ...seen, status: 'verified' };
    // A link without a page cannot be wrong about it: `foundPage` only says where to open.
    return { ...base, ...seen, status: l.page === null ? 'verified' : 'moved', foundPage: page };
  };
  const out: ChatCitation[] = [];
  try {
    for (const l of citedLinks(markdown).slice(0, AI_LIMITS.citations)) {
      if (signal?.aborted) return [];
      // Reading a document can take long: the abort does not wait for it.
      const one = await Promise.race([check(l).catch(() => ({ docId: l.docId, page: l.page, quote: l.quote, status: 'unavailable' as const })), aborted]);
      if (!one) return [];
      out.push(one);
      await breathe();
    }
    return signal?.aborted ? [] : out;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
