import { foldQuoteText, locateQuote, withoutFirstLine } from '@rl/core';
import type { SelectionPiece } from './selection';
import { pieceFrom } from './selection';
import { textOfLayer } from './repair';

/**
 * A quote of an answer on the pages of the reader (D-662): the same comparison that checked it in main. It may cross a
 * page break, so the text of consecutive pages is searched as one and the result split again by page.
 */
export function quoteRanges(pageTexts: readonly string[], quote: string, heads: readonly number[] = []): Array<{ index: number; start: number; end: number }> | null {
  // The newline keeps a word hyphenated at the end of a page one word. A running head of a later page may be in the way.
  const whole = foldQuoteText(pageTexts.join('\n'));
  const headless = () => foldQuoteText(pageTexts.map((x, i) => (i === 0 ? x : withoutFirstLine(x, heads[i]))).join('\n'));
  // The lines of a text layer are glued, so the whole-word test can miss a quote main has found: then characters only.
  const found = locateQuote(whole, quote) ?? locateQuote(headless(), quote) ?? locateQuote(whole, quote, true) ?? locateQuote(headless(), quote, true);
  if (!found) return null;
  const out: Array<{ index: number; start: number; end: number }> = [];
  let base = 0;
  pageTexts.forEach((text, index) => {
    for (const r of found) {
      const start = Math.max(r.start - base, 0);
      const end = Math.min(r.end - base, text.length);
      if (start < end) out.push({ index, start, end });
    }
    base += text.length + 1;
  });
  return out;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Characters of a text layer before its first line break. */
function firstLineLength(layer: Element): number {
  let n = 0;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') return n;
    if (node.nodeType === Node.TEXT_NODE) n += (node as Text).data.length;
  }
  return 0;
}

/** The rectangles (fractions of each page) of a quote in the drawn text layers, first page first; null: not there. */
export function measureQuote(
  layers: ReadonlyArray<{ page: number; textLayer: Element; frame: Box }>,
  quote: string,
  rectsOf: (range: Range) => Iterable<Box> = (r) => r.getClientRects(),
): SelectionPiece[] | null {
  const texts = layers.map((l) => textOfLayer(l.textLayer));
  // One page alone first: a match there wins over one that needs the next page.
  let ranges = quoteRanges([texts[0]?.raw ?? ''], quote);
  if (!ranges && texts.length > 1) ranges = quoteRanges(texts.map((x) => x.raw), quote, layers.map((l) => firstLineLength(l.textLayer)));
  if (!ranges) return null;
  const pieces: SelectionPiece[] = [];
  for (const r of ranges) {
    const range = texts[r.index]!.rangeOf(r.start, r.end);
    const piece = range && pieceFrom(layers[r.index]!.page, rectsOf(range), layers[r.index]!.frame, range.toString());
    if (piece) pieces.push(piece);
  }
  return pieces.length > 0 ? pieces : null;
}
