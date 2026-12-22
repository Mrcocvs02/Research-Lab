import { describe, expect, it } from 'vitest';
import { citedDocIds, escapeLatex, toLatex } from './latex';
import { stripPage } from './labLinks';
import { citationCounts, citationState, markParts, toCheck, type Citation } from './sources';

const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const keys = new Map([
  [A, 'rossi2020'],
  [B, 'bianchi2021'],
]);
const doc = (id: string, page?: number) => `lab://doc/${id}${page ? `?page=${page}` : ''}`;
const cite = (over: Partial<Citation> = {}): Citation => ({ docId: A, page: 7, quote: 'q', status: 'verified', ...over });

describe('copy as LaTeX', () => {
  it('turns document links into \\cite, quotes into LaTeX quotes, and leaves no lab link', () => {
    const out = toLatex(`It says «a 50% gain» [p. 7](${doc(A, 7)}), [Bianchi [2021]](${doc(B)})[x](${doc(A, 2)}) and [a note](lab://note/${A}).`, keys);
    expect(out).toBe("It says ``a 50\\% gain'' \\cite[p.~7]{rossi2020}, \\cite{bianchi2021}\\cite[p.~2]{rossi2020} and a note.");
    expect(out).not.toContain('lab://');
  });

  it('escapes what LaTeX reserves and leaves math alone', () => {
    expect(escapeLatex('a_b & c#d {e} ~^\\')).toBe('a\\_b \\& c\\#d \\{e\\} \\textasciitilde{}\\textasciicircum{}\\textbackslash{}');
    expect(toLatex('With $E_0 = \\hbar\\omega$ and $$\n- x_1 & y\n$$ at 5% of x_1.', keys)).toBe('With $E_0 = \\hbar\\omega$ and $$\n- x_1 & y\n$$ at 5\\% of x\\_1.');
    expect(toLatex('It costs $5 and $10.', keys)).toBe('It costs \\$5 and \\$10.');
    expect(toLatex('Use `a_b` here.', keys)).toBe('Use \\texttt{a\\_b} here.');
  });

  it('keeps the structure, uses the found page of a moved quote, and says when there is no key', () => {
    expect(toLatex(`## Uno\n\n- **x** [p. 2](${doc(A, 2)})\n- _y_`, keys, [cite({ page: 2, status: 'moved', foundPage: 3 })])).toBe(
      '\\subsection*{Uno}\n\n\\begin{itemize}\n\\item \\textbf{x} \\cite[p.~3]{rossi2020}\n\\item \\emph{y}\n\\end{itemize}',
    );
    expect(toLatex(`[Verdi](${doc('c'.repeat(16), 1)})`, keys)).toBe('Verdi [?]');
    expect(citedDocIds(`[a](${doc(A, 1)}) [b](${doc(A, 2)}) [c](${doc(B)})`)).toEqual([A, B]);
  });
});

describe('states of a quote', () => {
  it('counts a negation apart from the plain verified, and what to check', () => {
    const list = [cite(), cite({ status: 'moved', foundPage: 8 }), cite({ caution: 'negation' }), cite({ status: 'not-found' }), cite({ status: 'unquoted' })];
    expect(list.map(citationState)).toEqual(['verified', 'moved', 'check', 'not-found', undefined]);
    expect(citationCounts(list)).toMatchObject({ found: 2, moved: 1, check: 1, notFound: 1, unquoted: 1 });
    expect(toCheck(list)).toBe(3);
  });

  it('marks the quoted words of a context, and drops the wrong page of a label', () => {
    expect(markParts('We do not see a gain here.', 'see a gain here')).toEqual([
      { text: 'We do not ', mark: false },
      { text: 'see a gain here', mark: true },
      { text: '.', mark: false },
    ]);
    expect(markParts('something else entirely', 'not in the context at all')).toBeNull();
    expect(stripPage('Torlai 2016, p. 2')).toBe('Torlai 2016');
    expect(stripPage('Step 4 (pag. 12)')).toBe('Step 4');
    expect(stripPage('p. 3')).toBe('p. 3');
  });
});
