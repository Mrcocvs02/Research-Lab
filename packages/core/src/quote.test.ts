import { describe, expect, it } from 'vitest';
import { citedLinks, foldQuoteText, locateQuote, quoteIsUsable } from './quote.js';

const find = (raw: string, q: string) => locateQuote(foldQuoteText(raw), q)?.map((r) => raw.slice(r.start, r.end)) ?? null;

describe('quotes', () => {
  it('matches across line breaks, end-of-line hyphens, ligatures and accents', () => {
    expect(find('the coe\uFB03cient of deco-\nherence grows', 'coefficient of decoherence')).toEqual(['coe\uFB03cient of deco-\nherence']);
    expect(find('the Re\u0301nyi entropy of order two', 'Rényi entropy')).toHaveLength(1);
  });
  it('keeps the minus sign: a changed sign is not a match', () => {
    expect(find('the exponent is \u22121.5 here', 'the exponent is 1.5 here')).toBeNull();
    expect(find('the exponent is \u22121.5 here', 'the exponent is -1.5 here')).toHaveLength(1);
  });
  it('finds the parts of a quote with an omission in order only', () => {
    expect(find('alpha beta gamma delta', 'alpha … delta')).toEqual(['alpha', 'delta']);
    expect(find('alpha beta gamma delta', 'delta [...] alpha')).toBeNull();
  });
  it('refuses quotes too short to prove anything', () => {
    expect(quoteIsUsable('the model')).toBe(false);
    expect(quoteIsUsable('the model is … a')).toBe(false);
    expect(quoteIsUsable('the model is critical')).toBe(true);
  });
  it('reads links with and without a quote', () => {
    const id = '0123456789abcdef';
    expect(citedLinks(`It grows: «the entropy grows» [p. 7](lab://doc/${id}?page=7). See [Title](lab://doc/${id}).`)).toEqual([
      { docId: id, page: 7, quote: 'the entropy grows' },
      { docId: id, page: null, quote: null },
    ]);
  });
});
