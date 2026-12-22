import { LATEX_LETTERS, LATEX_OPERATORS, latexTable } from './latex-symbols.js';

/**
 * Quotes of a document: the same comparison wherever a quote is checked (the main process, on the extracted text) and
 * wherever it is shown (the reader, on the text layer), so a quote that is verified is also a quote that can be found.
 */

// The minus sign (U+2212) is not one: it never comes and goes with a line break.
const HYPHEN = /[-\u2010-\u2015]/;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;
/** Scripts written without spaces between words: no word boundary can be asked of them. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const SUPERSCRIPT = /[\u00b2\u00b3\u00b9\u2070\u2074-\u2079]/;
/** Reference marks, `[18]`, `[3, 5]`, `[3-7]`: a quote may carry them or not. */
const REFERENCE = /^\[\s*\d{1,3}(?:\s*[,\u2013-]\s*\d{1,3})*\s*\]/;
/** What LaTeX adds around the same symbols. */
const LATEX = /[_^${}\\]/;
const COMMAND = /^\\(?:([A-Za-z]+)|[,:;! ])/;
/** Commands that only say how their argument looks. */
const STYLE = new Set(['text', 'textrm', 'textit', 'textbf', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathcal', 'mathbb', 'boldsymbol', 'bm', 'operatorname', 'left', 'right', 'quad', 'qquad']);
const BIG = /* @__PURE__ */ latexTable('sum \u2211 prod \u220f int \u222b sqrt \u221a');
const symbolOf = (name: string): string | undefined => LATEX_LETTERS.get(name) ?? LATEX_OPERATORS.get(name) ?? BIG.get(name);
/** Signs with two code points in use for the same thing. */
const TWINS: Record<string, string> = { '\u22c5': '\u00b7', '\u2219': '\u00b7', '\u223c': '~', '\u2223': '|', '\u2206': '\u03b4', '\u2217': '*', '\u3008': '\u27e8', '\u3009': '\u27e9' };
/** Folded characters that an omission (`...`) may skip at most. */
const MAX_OMITTED = 300;
/** A first line of a page up to this length may be a running head or a page number. */
const MAX_HEAD = 80;
const PAGE_NUMBER = /^[ \t]*(?:[-\u2013\u2014][ \t]*)?\d{1,4}(?:[ \t]*[-\u2013\u2014])?[ \t]*$/;
const MAX_CONTEXT = 400;
const NEGATION = /(?<![\p{L}\p{M}])(?:not|no|never|without|cannot|neither|nor|fail(?:s|ed)?\s+to|non|né|mai|senza)(?![\p{L}\p{M}-])|n['\u2019]t(?!\p{L})/iu;
const SENTENCE_END = /[.!?](?:\[[^\]\n]{0,20}\]|\d{1,3})?(?=\s|$)|\n[ \t]*\n/g;
/** Folded characters under which a quote says too little to prove anything. */
export const MIN_QUOTE_CHARS = 12;

export interface FoldedText {
  text: string;
  /** `map[i]` is the offset in the raw text of folded character `i`. */
  map: number[];
  raw: string;
}

/**
 * The text as it is compared: no spaces, compatibility forms unfolded (ligatures), no accents, lower case, one form of
 * quotation marks. A hyphen inside a word goes (it comes and goes with the line breaks); any other dash stays, as `-`,
 * because it may be a minus sign. A LaTeX command of one character is that character (`\lambda`), reference marks and the rest of the markup go; the slash of a negated sign
 * (≠, ∉) stays.
 */
export function foldQuoteText(raw: string): FoldedText {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < raw.length; ) {
    let ch = String.fromCodePoint(raw.codePointAt(i)!);
    const at = i;
    i += ch.length;
    const command = ch === '\\' ? COMMAND.exec(raw.slice(at, at + 24)) : null;
    if (command) {
      const symbol = command[1] === undefined ? undefined : symbolOf(command[1]);
      if (symbol !== undefined || command[1] === undefined || STYLE.has(command[1])) i = at + command[0].length;
      if (symbol === undefined) continue;
      ch = symbol;
    }
    if (ch === '\u00ad' || /\s/.test(ch) || LATEX.test(ch)) continue;
    if (ch === '[') {
      const mark = REFERENCE.exec(raw.slice(at, at + 40));
      if (mark) {
        i = at + mark[0].length;
        continue;
      }
    }
    if (HYPHEN.test(ch)) {
      const next = /^\s*(.)/su.exec(raw.slice(i, i + 200))?.[1] ?? '';
      if (at > 0 && LETTER.test(raw[at - 1]!) && LETTER.test(next)) continue;
      text += '-';
      map.push(at);
      continue;
    }
    const folded = ch
      .normalize('NFKD')
      .replace(/(?!\u0338)[\p{M}\s]/gu, '')
      .replace(/\u2212/g, '-')
      .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
      .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"')
      .toLowerCase()
      .replace(/[\u22c5\u2219\u223c\u2223\u2206\u2217\u3008\u3009]/g, (c) => TWINS[c]!);
    for (let k = 0; k < folded.length; k++) {
      text += folded[k];
      map.push(at);
    }
  }
  return { text, map, raw };
}

const splitQuote = (quote: string): FoldedText[] =>
  quote
    .split(/[[(]?\s*(?:\u2026|\.{3,})\s*[\])]?/)
    .map(foldQuoteText)
    .filter((p) => p.text !== '');

/** The parts of a quote around its omissions (`...`, `…`, `[...]`), folded, empty parts dropped. */
export const quoteParts = (quote: string): string[] => splitQuote(quote).map((p) => p.text);

/** Long enough to prove something: every part of the quote carries at least `MIN_QUOTE_CHARS` folded characters. */
export const quoteIsUsable = (quote: string): boolean => {
  const parts = quoteParts(quote);
  return parts.length > 0 && parts.every((p) => p.length >= MIN_QUOTE_CHARS);
};

const alnum = (c: string) => (LETTER.test(c) || DIGIT.test(c)) && !UNSPACED.test(c);

/** True when `[start, end)` of the raw text is not a piece of a longer word or number. */
function wholeWords(raw: string, start: number, end: number): boolean {
  const before = raw.slice(Math.max(0, start - 8), start);
  const after = raw.slice(end, end + 3);
  const first = raw[start]!;
  const last = raw[end - 1]!;
  const prev = before.slice(-1);
  const next = after.slice(0, 1);
  if (alnum(prev) && alnum(first)) return false;
  // The second half of a word cut by a hyphen (at a line end too), or of a compound.
  if (alnum(first) && /\p{L}[-\u2010\u2011](?:[ \t]*\n\s*)?$/u.test(before)) return false;
  if (alnum(last) && /^[-\u2010\u2011]\p{L}/u.test(after)) return false;
  // A letter followed by a digit is a footnote mark, not a longer word.
  if (alnum(next) && ((LETTER.test(last) && LETTER.test(next)) || (DIGIT.test(last) && DIGIT.test(next)))) return false;
  // A number without its sign, or without its integer or decimal part.
  if (DIGIT.test(first) && /(?:[-\u2010-\u2013\u2212\u207b]|\d[.,])$/.test(before)) return false;
  return !(DIGIT.test(last) && /^[.,]\d/.test(after));
}

/** A superscript of the text must be one in the quote too (10³ is not 103); the text of a PDF has mostly lost them. */
const superscriptsAgree = (hay: FoldedText, at: number, part: FoldedText): boolean => {
  for (let k = 0; k < part.text.length; k++) {
    const j = part.map[k]!;
    if (SUPERSCRIPT.test(hay.raw[hay.map[at + k]!]!) && !SUPERSCRIPT.test(part.raw[j]!) && !/\^\{?[-\u2212]?\d*$/.test(part.raw.slice(0, j))) return false;
  }
  return true;
};

const gapOf = (t: FoldedText, k: number): string => t.raw.slice(t.map[k - 1]! + 1, t.map[k]);
/** Folded characters `k - 1` and `k` are inside two runs of at least two letters each (not the single symbols of a formula). */
const betweenWords = (t: FoldedText, k: number): boolean =>
  /\p{L}{2}$/u.test(t.raw.slice(Math.max(0, t.map[k - 1]! - 1), t.map[k - 1]! + 1)) && /^\p{L}{2}/u.test(t.raw.slice(t.map[k]!, t.map[k]! + 2));

/**
 * The words are cut alike ("now here" is not "nowhere"). Only a cut that is plain space on one side and nothing on the
 * other counts: a hyphen (at a line end too) or a markup character says nothing.
 */
function sameWords(hay: FoldedText, at: number, part: FoldedText): boolean {
  for (let k = 1; k < part.text.length; k++) {
    const a = gapOf(hay, at + k);
    const b = gapOf(part, k);
    if (a === b) continue;
    if (/^\s+$/.test(a) && b === '' && betweenWords(hay, at + k)) return false;
    if (/^\s+$/.test(b) && a === '' && betweenWords(part, k)) return false;
  }
  return true;
}

/**
 * Where a quote occurs in a text: `[start, end)` offsets in the raw text of each of its parts, in order; null when a part
 * is missing. A part is a run of whole words and numbers, and the parts are at most a few lines apart. The first
 * occurrence that qualifies wins. `loose` asks for the characters only: for the text layer of the reader, whose lines
 * are glued together, after main has checked the quote.
 */
export function locateQuote(hay: FoldedText, quote: string, loose = false): Array<{ start: number; end: number }> | null {
  const parts = splitQuote(quote);
  if (parts.length === 0) return null;
  const range = (at: number, part: FoldedText) => ({ start: hay.map[at]!, end: hay.map[at + part.text.length - 1]! + 1 });
  const fits = (at: number, part: FoldedText): boolean => {
    if (loose) return true;
    const end = at + part.text.length;
    // Not from the middle of a character that unfolds to several.
    if (hay.map[at - 1] === hay.map[at] || hay.map[end] === hay.map[end - 1]) return false;
    const r = range(at, part);
    return wholeWords(hay.raw, r.start, r.end) && sameWords(hay, at, part) && superscriptsAgree(hay, at, part);
  };
  /** The first qualifying occurrence of a part that starts in `[from, to]`, else -1. */
  const next = (part: FoldedText, from: number, to: number): number => {
    for (let at = hay.text.indexOf(part.text, from); at >= 0 && at <= to; at = hay.text.indexOf(part.text, at + 1)) if (fits(at, part)) return at;
    return -1;
  };
  for (let head = next(parts[0]!, 0, Infinity); head >= 0; head = next(parts[0]!, head + 1, Infinity)) {
    const out = [range(head, parts[0]!)];
    let from = head + parts[0]!.text.length;
    for (const part of parts.slice(1)) {
      const at = next(part, from, loose ? Infinity : from + MAX_OMITTED);
      if (at < 0) break;
      out.push(range(at, part));
      from = at + part.text.length;
    }
    if (out.length === parts.length) return out;
  }
  return null;
}

/** The text of a page with its first line blanked (same offsets), when short enough to be a running head or a page number. */
export function withoutFirstLine(text: string, length = text.indexOf('\n')): string {
  return length > 0 && length <= MAX_HEAD ? ' '.repeat(length) + text.slice(length) : text;
}

/** The text of a page with its last line blanked (same offsets), when it is only a page number. */
export function withoutPageNumber(text: string, length?: number): string {
  const end = text.trimEnd().length;
  const start = length === undefined ? text.lastIndexOf('\n', end - 1) + 1 : text.length - length;
  return start > 0 && PAGE_NUMBER.test(text.slice(start, end)) ? text.slice(0, start) + ' '.repeat(text.length - start) : text;
}

/**
 * The text of consecutive pages as one, ways to read it in order of trust: as it is, without the page numbers at the foot,
 * without the running heads too. Same offsets in all of them. `heads` and `feet` are the lengths of the first and last
 * lines, for texts without line breaks.
 */
export function joinedPages(pages: readonly string[], heads: readonly number[] = [], feet: readonly number[] = []): string[] {
  const footless = pages.map((x, i) => (i === pages.length - 1 ? x : withoutPageNumber(x, feet[i])));
  const headless = footless.map((x, i) => (i === 0 ? x : withoutFirstLine(x, heads[i])));
  return [...new Set([pages, footless, headless].map((p) => p.join('\n')))];
}

/** Where the sentence that holds offset `at` starts, and where it ends. */
function sentenceAround(raw: string, from: number, to: number): [number, number] {
  let start = 0;
  let end = raw.length;
  for (const m of raw.matchAll(SENTENCE_END)) {
    const stop = m.index + m[0].length;
    if (stop <= from) start = stop;
    else if (stop >= to) {
      end = stop;
      break;
    }
  }
  return [start, end];
}

/** `negation` when one is in what the quote leaves out, or shortly before it in the same sentence: the reader should look. */
export function quoteCaution(raw: string, found: ReadonlyArray<{ start: number; end: number }>): 'negation' | undefined {
  const first = found[0]!.start;
  const [sentence] = sentenceAround(raw, first, first);
  const left = [raw.slice(Math.max(sentence, first - 40), first), ...found.slice(1).map((r, i) => raw.slice(found[i]!.end, r.start))];
  return left.some((s) => NEGATION.test(s.normalize('NFC'))) ? 'negation' : undefined;
}

/** The sentences around a quote, spaces squashed, at most 400 characters. */
export function quoteContext(raw: string, found: ReadonlyArray<{ start: number; end: number }>): string {
  const first = found[0]!.start;
  const [start, end] = sentenceAround(raw, first, found.at(-1)!.end);
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const whole = squash(raw.slice(start, end));
  if (whole.length <= MAX_CONTEXT) return whole;
  const from = Math.max(start, first - 100);
  return `${from > start ? '…' : ''}${squash(raw.slice(from, end)).slice(0, MAX_CONTEXT - 2)}…`;
}

export interface CitedLink {
  docId: string;
  page: number | null;
  /** The text between «…» right before the link; null when the link has none. */
  quote: string | null;
}

// The label may hold one level of brackets, the quote one level of «»; the link may be set in bold.
const LINK = /(?:«((?:[^«»]|«[^«»]{0,500}»){1,2000})»[\s,;:.(*_]*)?\[(?:[^[\]\n]|\[[^[\]\n]{0,100}\]){0,300}\]\(lab:\/\/doc\/([0-9a-f]{16})(?:\?page=([1-9][0-9]{0,5}))?\)/gu;
/** Fenced blocks and code spans: the app shows no links inside them. */
const CODE = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1|(?![\s\S]))|(`+)(?:(?!\n[ \t]*\n)[\s\S])*?\2/gm;

/** The links to documents of an answer, in order, each with the quote written right before it: `«quote» [p. 7](lab://doc/<id>?page=7)`. */
export function citedLinks(markdown: string): CitedLink[] {
  return [...markdown.replace(CODE, ' ').matchAll(LINK)].map((m) => ({ docId: m[2]!, page: m[3] === undefined ? null : Number(m[3]), quote: m[1]?.trim() || null }));
}
