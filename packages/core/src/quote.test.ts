import { describe, expect, it } from 'vitest';
import { citedLinks, foldQuoteText, locateQuote, quoteCaution, quoteContext, joinedPages, quoteIsUsable, withoutFirstLine, withoutPageNumber } from './quote.js';

const find = (raw: string, q: string) => locateQuote(foldQuoteText(raw), q)?.map((r) => raw.slice(r.start, r.end)) ?? null;

describe('quotes', () => {
  it('reads a negative exponent written as LaTeX', () => {
    const hay = 'an error of order 10\u207b\u00b3 in all runs';
    expect(locateQuote(foldQuoteText(hay), 'error of order $10^{-3}$ in all runs')).not.toBeNull();
    expect(locateQuote(foldQuoteText(hay), 'error of order $10^{3}$ in all runs')).toBeNull();
  });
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

describe('quotes: the cases of the adversarial review', () => {
  const found = (raw: string, q: string) => locateQuote(foldQuoteText(raw), q) !== null;

  it.each([
    ['The ground state is unstable under small perturbations.', 'stable under small perturbations'],
    ['The gap closes at 115 meV in the bulk sample.', '5 meV in the bulk sample'],
    ['a shift of -5.2 meV at low temperature', '5.2 meV at low temperature'],
    ['a shift of \u22125.2 meV at low temperature', '5.2 meV at low temperature'],
    ['critical exponent is 0.33 for this universality class', '33 for this universality class'],
    ['the particle is now here in the detector region', 'the particle is nowhere in the detector region'],
    ['the particle is nowhere in the detector region', 'the particle is now here in the detector region'],
    ['the gap is measured to be 115 meV', 'the gap is measured to be 11'],
    ['a self-consistent treatment of the field', 'consistent treatment of the field'],
    ['the commutator [H, P] \u2260 0 for this lattice', 'the commutator [H, P] = 0 for this lattice'],
    ['x \u2209 S belongs to the boundary', 'x \u2208 S belongs to the boundary'],
    ['the effective potential is U\u2212V in this regime', 'the effective potential is UV in this regime'],
    ['order 10\u00b3 kelvin in the trap', 'order 103 kelvin in the trap'],
  ])('%s does not contain "%s"', (page, quote) => expect(found(page, quote)).toBe(false));

  it.each([
    ['the gap closes at 5 meV, not 115 meV in the bulk sample', '115 meV in the bulk sample'],
    ['stable is not unstable: it is stable under small perturbations', 'stable under small perturbations'],
    ['a density of 10\u207b\u00b3 per site at most', 'a density of 10-^3 per site'],
    ['for a system of N = L\u00b2 = 10\u00b2 spins', 'a system of $N = L^2 = 10^2$ spins'],
    ['at the temperature T c of the transition', 'at the temperature $T_c$ of the transition'],
    ['the Adam method for stochastic optimization [18]. As shown', 'method for stochastic optimization.'],
    ['the same entanglement entropy.9 In the basis', 'the same entanglement entropy [9].'],
    ['the deco-\nherence time grows with size', 'herence time grows'.replace('herence', 'decoherence')],
    ['in the low-\ntemperature phase of the model', 'in the low-temperature phase of the model'],
    ['the Ising variables \u03c3\nz\ni = \u00b11 so that', 'the Ising variables \u03c3^z_i = \u00b11 so that'],
  ])('%s contains "%s"', (page, quote) => expect(found(page, quote)).toBe(true));

  it.each([
    ['the coupling \u03bb = 0.5 and the width \u03c3 of the kernel', 'the coupling $\\lambda = 0.5$ and the width $\\sigma$'],
    ['for \u03d5 \u2264 \u03c0 the energy E \u223c L\u00b7\u2206 stays small', 'for $\\varphi \\leq \\pi$ the energy $E \\sim L \\cdot \\Delta$ stays'],
    ['the effective width \u03b3eff of the resonance is', 'the effective width $\\gamma_{\\mathrm{eff}}$ of the resonance'],
    ['we sum \u2211i \u03b1i over all sites', 'we sum $\\sum_i \\alpha_i$ over all sites'],
  ])('reads the LaTeX of a quote: %s', (page, quote) => expect(found(page, quote)).toBe(true));

  it('does not take one LaTeX symbol for another, or for its name', () => {
    expect(found('the coupling \u03bc = 0.5 of the model', 'the coupling $\\lambda = 0.5$ of the model')).toBe(false);
    expect(found('the ratio a \u2265 b of the model holds', 'the ratio $a \\leq b$ of the model')).toBe(false);
    expect(found('the ratio a = b of the model holds', 'the ratio $a \\neq b$ of the model')).toBe(false);
    expect(found('the coupling \u03bb of the model', 'the coupling lambda of the model')).toBe(false);
    expect(found('the coupling of the model is', 'the coupling \\constructor of the model')).toBe(false);
  });

  it('sets aside only a page number at the foot of a page', () => {
    expect(withoutPageNumber('the rest\n - 12 -\n')).toBe(`the rest\n${' '.repeat(8)}`);
    for (const same of ['the rest\nin 12', '12', 'x = 1\n0.5', 'no line break 12']) expect(withoutPageNumber(same)).toBe(same);
    const across = (pages: string[], quote: string) => joinedPages(pages).some((x) => locateQuote(foldQuoteText(x), quote) !== null);
    expect(across(['the spins are deco-\n12', `A running head of ${'some '.repeat(8)}length\nherent at late times`], 'the spins are decoherent at late times')).toBe(true);
    expect(across(['the chain has a length of\n12', 'sites and open ends'], 'the chain has a length of 12 sites')).toBe(true);
    expect(across(['the chain is long\nand open', 'at both of its ends'], 'the chain is long at both')).toBe(false);
  });

  it('keeps the parts of an omission close, and warns about a negation it leaves out', () => {
    expect(found(`Model A fails completely here. ${'filler text '.repeat(500)} Model B reproduces all the measured data.`, 'Model A fails completely \u2026 reproduces all the measured data')).toBe(false);
    const caution = (raw: string, q: string) => quoteCaution(raw, locateQuote(foldQuoteText(raw), q)!);
    expect(caution('We find that the theory is not consistent with the experiment.', 'We find that the theory is \u2026 consistent with the experiment')).toBe('negation');
    expect(caution('These data do not support the existence of a spin liquid.', 'support the existence of a spin liquid')).toBe('negation');
    expect(caution('Non \u00e8 vero. N\u00e9 si osserva una transizione di fase netta.', 'si osserva una transizione di fase')).toBe('negation');
    expect(caution('This is not new. The data support the existence of a spin liquid.', 'support the existence of a spin liquid')).toBeUndefined();
    expect(caution('A notable and nonlinear response appears in the sample.', 'response appears in the sample')).toBeUndefined();
  });

  it('gives the sentence around the quote, at most 400 characters', () => {
    const raw = 'First one. These data do not\nsupport the existence of a liquid. Last one.';
    const at = locateQuote(foldQuoteText(raw), 'support the existence')!;
    expect(quoteContext(raw, at)).toBe('These data do not support the existence of a liquid.');
    const long = `${'word '.repeat(200)}the target of the quote ${'word '.repeat(200)}`;
    const context = quoteContext(long, locateQuote(foldQuoteText(long), 'the target of the quote')!);
    expect(context.length).toBeLessThanOrEqual(400);
    expect(context).toContain('the target of the quote');
  });

  it('blanks a short first line only, keeping the offsets', () => {
    expect(withoutFirstLine('4\nthe rest')).toBe(' \nthe rest');
    const long = `${'x'.repeat(100)}\nrest`;
    expect(withoutFirstLine(long)).toBe(long);
  });

  it('reads the links the app shows: not those in code, with brackets in the label, bold, nested quotation', () => {
    const id = '0123456789abcdef';
    const link = `[p. 1](lab://doc/${id}?page=1)`;
    expect(citedLinks(`\`«in code, not a link» ${link}\`\n\n\`\`\`\n«fenced, not a link either» ${link}\n\`\`\`\n`)).toEqual([]);
    expect(citedLinks(`«the entropy grows fast» [Smith [3], p. 1](lab://doc/${id}?page=1)`)).toEqual([{ docId: id, page: 1, quote: 'the entropy grows fast' }]);
    expect(citedLinks(`**«the entropy grows fast»** ${link}`)[0]!.quote).toBe('the entropy grows fast');
    expect(citedLinks(`«the so-called «area law» holds here» ${link}`)[0]!.quote).toBe('the so-called «area law» holds here');
    const hostile = performance.now();
    citedLinks('['.repeat(200_000) + '«'.repeat(20_000) + '`'.repeat(1000));
    expect(performance.now() - hostile).toBeLessThan(5000);
  });
});
