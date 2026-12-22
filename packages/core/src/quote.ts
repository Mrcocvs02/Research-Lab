/**
 * Quotes of a document: the same comparison wherever a quote is checked (the main process, on the extracted text) and
 * wherever it is shown (the reader, on the text layer), so a quote that is verified is also a quote that can be found.
 */

const HYPHEN = /[-\u2010-\u2015\u2212]/;
const LETTER = /\p{L}/u;
/** Folded characters under which a quote says too little to prove anything. */
export const MIN_QUOTE_CHARS = 12;

export interface FoldedText {
  text: string;
  /** `map[i]` is the offset in the raw text of folded character `i`. */
  map: number[];
}

/**
 * The text as it is compared: no spaces, compatibility forms unfolded (ligatures), no accents, lower case, one form of
 * quotation marks. A hyphen inside a word goes (it comes and goes with the line breaks); any other dash stays, as `-`,
 * because it may be a minus sign.
 */
export function foldQuoteText(raw: string): FoldedText {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < raw.length; ) {
    const ch = String.fromCodePoint(raw.codePointAt(i)!);
    const at = i;
    i += ch.length;
    if (ch === '\u00ad' || /\s/.test(ch)) continue;
    if (HYPHEN.test(ch)) {
      const next = /^\s*(.)/su.exec(raw.slice(i, i + 40))?.[1] ?? '';
      if (at > 0 && LETTER.test(raw[at - 1]!) && LETTER.test(next)) continue;
      text += '-';
      map.push(at);
      continue;
    }
    const folded = ch
      .normalize('NFKD')
      .replace(/[\p{M}\s]/gu, '')
      .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
      .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"')
      .toLowerCase();
    for (let k = 0; k < folded.length; k++) {
      text += folded[k];
      map.push(at);
    }
  }
  return { text, map };
}

/** The parts of a quote around its omissions (`...`, `…`, `[...]`), folded, empty parts dropped. */
export const quoteParts = (quote: string): string[] =>
  quote
    .split(/[[(]?\s*(?:\u2026|\.{3,})\s*[\])]?/)
    .map((p) => foldQuoteText(p).text)
    .filter((p) => p !== '');

/** Long enough to prove something: every part of the quote carries at least `MIN_QUOTE_CHARS` folded characters. */
export const quoteIsUsable = (quote: string): boolean => {
  const parts = quoteParts(quote);
  return parts.length > 0 && parts.every((p) => p.length >= MIN_QUOTE_CHARS);
};

/**
 * Where a quote occurs in a text: `[start, end)` offsets in the raw text of each of its parts, in order; null when a part
 * is missing. The first occurrence wins.
 */
export function locateQuote(hay: FoldedText, quote: string): Array<{ start: number; end: number }> | null {
  const parts = quoteParts(quote);
  if (parts.length === 0) return null;
  const out: Array<{ start: number; end: number }> = [];
  let from = 0;
  for (const p of parts) {
    const at = hay.text.indexOf(p, from);
    if (at < 0) return null;
    from = at + p.length;
    out.push({ start: hay.map[at]!, end: hay.map[from - 1]! + 1 });
  }
  return out;
}

export interface CitedLink {
  docId: string;
  page: number | null;
  /** The text between «…» right before the link; null when the link has none. */
  quote: string | null;
}

const LINK = /(?:«([^«»]{1,2000})»[\s,;:.(]*)?\[[^\]\n]{0,300}\]\(lab:\/\/doc\/([0-9a-f]{16})(?:\?page=([1-9][0-9]{0,5}))?\)/gu;

/** The links to documents of an answer, in order, each with the quote written right before it: `«quote» [p. 7](lab://doc/<id>?page=7)`. */
export function citedLinks(markdown: string): CitedLink[] {
  return [...markdown.matchAll(LINK)].map((m) => ({ docId: m[2]!, page: m[3] === undefined ? null : Number(m[3]), quote: m[1]?.trim() || null }));
}
