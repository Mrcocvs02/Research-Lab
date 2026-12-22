import { foldQuoteText, joinedPages, locateQuote } from '@rl/core';
import type { SelectionPiece } from './selection';
import { pieceFrom } from './selection';
import { textOfLayer } from './repair';

/**
 * A quote of an answer on the pages of the reader (D-662): the same comparison that checked it in main. It may cross a
 * page break, so the text of consecutive pages is searched as one and the result split again by page.
 */
export function quoteRanges(pageTexts: readonly string[], quote: string, heads: readonly number[] = [], feet: readonly number[] = []): Array<{ index: number; start: number; end: number }> | null {
  const ways = joinedPages(pageTexts, heads, feet).map(foldQuoteText);
  // The lines of a text layer are glued, so the whole-word test can miss a quote main has found: then characters only.
  let hit: { raw: string; found: Array<{ start: number; end: number }> } | null = null;
  for (const loose of [false, true]) {
    for (const way of ways) {
      if (hit) break;
      const found: Array<{ start: number; end: number }> | null = locateQuote(way, quote, loose);
      if (found) hit = { raw: way.raw, found };
    }
  }
  if (!hit) return null;
  const out: Array<{ index: number; start: number; end: number }> = [];
  let base = 0;
  pageTexts.forEach((text, index) => {
    for (const r of hit!.found) {
      let start = Math.max(r.start - base, 0);
      let end = Math.min(r.end - base, text.length);
      // The blanks at a page break are not marked: a page number or a running head may be there.
      while (start < end && /\s/.test(hit!.raw[base + start]!)) start++;
      while (start < end && /\s/.test(hit!.raw[base + end - 1]!)) end--;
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

/** Characters of a text layer before its first line break, and after its last one that has text behind it. */
function edgeLines(layer: Element): { first: number; last: number } {
  let n = 0;
  let first = 0;
  let last = 0;
  let broken = false;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') {
      if (first === 0) first = n;
      broken = true;
    } else if (node.nodeType === Node.TEXT_NODE && (node as Text).data !== '') {
      if (broken) last = 0;
      broken = false;
      n += (node as Text).data.length;
      last += (node as Text).data.length;
    }
  }
  return { first, last };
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
  if (!ranges && texts.length > 1) {
    const edges = layers.map((l) => edgeLines(l.textLayer));
    ranges = quoteRanges(texts.map((x) => x.raw), quote, edges.map((e) => e.first), edges.map((e) => e.last));
  }
  if (!ranges) return null;
  const pieces: SelectionPiece[] = [];
  for (const r of ranges) {
    const range = texts[r.index]!.rangeOf(r.start, r.end);
    const piece = range && pieceFrom(layers[r.index]!.page, rectsOf(range), layers[r.index]!.frame, range.toString());
    if (piece) pieces.push(piece);
  }
  return pieces.length > 0 ? pieces : null;
}
