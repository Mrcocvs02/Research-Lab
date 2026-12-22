import { AI_LIMITS, citedLinks, foldQuoteText, locateQuote, quoteIsUsable, type CitedLink, type FoldedText } from '@rl/core';
import type { ChatTurn } from './chat-store.js';

export type ChatCitation = NonNullable<ChatTurn['citations']>[number];

export interface DocText {
  pages: ReadonlyArray<{ page: number; text: string }>;
  /** A limit cut the text: a quote that is not found may still be in the document. */
  truncated: boolean;
}

const breathe = () => new Promise<void>((r) => setImmediate(r));

/** One document of the turn: its pages, folded once, and the search of a quote in them. */
function searcher(doc: DocText) {
  const text = new Map(doc.pages.map((p) => [p.page, p.text]));
  const cache = new Map<string, FoldedText>();
  /** True when the quote is on page `n`, or with `pair` across pages `n` and `n + 1`. */
  const has = async (n: number, quote: string, pair = false): Promise<boolean> => {
    const a = text.get(n);
    const b = pair ? text.get(n + 1) : '';
    if (a === undefined || b === undefined) return false;
    const key = `${n}${pair ? '+' : ''}`;
    let folded = cache.get(key);
    if (!folded) {
      await breathe(); // a long book must not hold the main process
      cache.set(key, (folded = foldQuoteText(pair ? `${a}\n${b}` : a)));
    }
    return locateQuote(folded, quote) !== null;
  };
  /** The page where the quote is: the cited one (or across it and the next), else the nearest to it. */
  return async (quote: string, cited: number | null): Promise<number | null> => {
    if (cited !== null) {
      if (await has(cited, quote)) return cited;
      // A quote wholly on the next page is moved there, not "across the two".
      if (!(await has(cited + 1, quote)) && (await has(cited, quote, true))) return cited;
    }
    const near = [...text.keys()].sort((x, y) => Math.abs(x - (cited ?? 1)) - Math.abs(y - (cited ?? 1)) || x - y);
    for (const pair of [false, true]) for (const n of near) if (await has(n, quote, pair)) return n;
    return null;
  };
}

/**
 * Checks the links of an answer against the text of the documents (D-662), on this machine: nothing is sent. `load` gives the
 * text of a document, or null when it may not be used (not a source, not visible) or cannot be read. Never throws.
 */
export async function checkCitations(markdown: string, load: (docId: string) => Promise<DocText | null>): Promise<ChatCitation[]> {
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
    const at = await doc.find(l.quote, l.page);
    if (at === null) return { ...base, status: doc.truncated ? 'unavailable' : 'not-found' };
    if (at === l.page) return { ...base, status: 'verified' };
    // A link without a page cannot be wrong about it: `foundPage` only says where to open.
    return { ...base, status: l.page === null ? 'verified' : 'moved', foundPage: at };
  };
  const out: ChatCitation[] = [];
  for (const l of citedLinks(markdown).slice(0, AI_LIMITS.citations)) {
    out.push(await check(l).catch(() => ({ docId: l.docId, page: l.page, quote: l.quote, status: 'unavailable' as const })));
    await breathe();
  }
  return out;
}
