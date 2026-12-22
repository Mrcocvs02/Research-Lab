// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { measureQuote, quoteRanges } from './quoteMark';

const layer = (...spans: string[]) => {
  const el = document.createElement('div');
  for (const s of spans) el.appendChild(document.createElement('span')).textContent = s;
  return el;
};
const frame = { left: 0, top: 0, width: 100, height: 100 };

describe('quote marks', () => {
  it('splits a quote that crosses a page break, and every part of one with omissions', () => {
    expect(quoteRanges(['the model is very sim-', 'ple indeed'], 'model is very simple indeed')).toEqual([
      { index: 0, start: 4, end: 22 },
      { index: 1, start: 0, end: 10 },
    ]);
    expect(quoteRanges(['alpha beta gamma delta epsilon'], 'alpha beta gamma […] delta epsilon')).toHaveLength(2);
    expect(quoteRanges(['nothing here'], 'a quote that is not there')).toBeNull();
  });

  it('still marks a quote when the lines of the text layer are glued, or a running head is in the way', () => {
    // A text layer has no line breaks in its text: "the end" + "of the line".
    expect(quoteRanges(['we see the endof a line here'.replace('endof', 'end' + 'of')], 'of a line here')).toHaveLength(1);
    const rectsOf = () => [{ left: 10, top: 20, width: 30, height: 5 }];
    const head = layer('4', 'critical point of the model');
    head.insertBefore(document.createElement('br'), head.lastChild);
    const pages = [
      { page: 3, textLayer: layer('the gap closes at the '), frame },
      { page: 4, textLayer: head, frame },
    ];
    expect(measureQuote(pages, 'the gap closes at the critical point of the model', rectsOf)?.map((p) => p.page)).toEqual([3, 4]);
  });

  it('leaves the page number and the running head of a page break out of the mark', () => {
    const texts = ['the gap closes at the7', 'A headcritical point of the model'];
    expect(quoteRanges(texts, 'the gap closes at the critical point', [0, 6], [1, 27])).toEqual([
      { index: 0, start: 0, end: 21 },
      { index: 1, start: 6, end: 20 },
    ]);
    const foot = layer('the gap closes at the', '7');
    foot.insertBefore(document.createElement('br'), foot.lastChild);
    const pages = [
      { page: 3, textLayer: foot, frame },
      { page: 4, textLayer: layer('critical point of the model'), frame },
    ];
    expect(measureQuote(pages, 'the gap closes at the critical point', () => [{ left: 10, top: 20, width: 30, height: 5 }])?.map((p) => p.page)).toEqual([3, 4]);
  });

  it('measures on the page that has the quote, without needing the next one', () => {
    const rectsOf = () => [{ left: 10, top: 20, width: 30, height: 5 }];
    const pages = [
      { page: 4, textLayer: layer('a passage that ', 'is quoted here'), frame },
      { page: 5, textLayer: layer('something else'), frame },
    ];
    expect(measureQuote(pages, 'passage that is quoted', rectsOf)).toMatchObject([{ page: 4, rects: [{ x: 0.1, y: 0.2 }] }]);
    expect(measureQuote(pages, 'never written anywhere', rectsOf)).toBeNull();
  });
});
