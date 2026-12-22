import { parseBlocks, type Block } from '../../lib/markdown';
import { parseLabLink } from './labLinks';
import { citationTaker, type Citation } from './sources';

/** An answer as text for a LaTeX manuscript (D-673): document links become `\cite`, the rest is escaped, math is left alone. */

const SPECIAL: Record<string, string> = { '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '«': '``', '»': "''", '“': '``', '”': "''" };
export const escapeLatex = (s: string): string => s.replace(/[\\&%$#_{}~^«»“”]/g, (c) => SPECIAL[c] ?? `\\${c}`);

// Fences are matched first so that nothing inside them is taken for code or math; math does not cross a blank line.
const PROTECTED =
  /(^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\2|(?![\s\S])))|`([^`\n]+)`|((?<!\\)\$\$(?:(?!\n\s*\n)[\s\S])+?\$\$|\\\[(?:(?!\n\s*\n)[\s\S])+?\\\]|\\\((?:(?!\n\s*\n)[\s\S])+?\\\)|(?<![\\$])\$(?=[^\s$])(?:\\.|[^$\\\n])*?(?<=[^\s\\])\$(?!\d))/gm;

// A label may hold one level of brackets.
const INLINE =
  /\u0001(\d+)\u0001|!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\(([^)\s]+)\)|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\p{L}\p{N}])_([^_\s][^_]*?)_(?![\p{L}\p{N}])|\\([\\`*_{}[\]()#+\-.!$%&])/u;

export function citedDocIds(markdown: string): string[] {
  const ids = [...markdown.matchAll(/\]\(lab:\/\/doc\/([0-9a-f]{16})/g)].map((m) => m[1]!);
  return [...new Set(ids)];
}

export function toLatex(markdown: string, keys: ReadonlyMap<string, string>, citations: readonly Citation[] = []): string {
  const kept: string[] = [];
  const source = markdown.replace(/\r\n?/g, '\n').replace(PROTECTED, (all, fence: string | undefined, _mark, code: string | undefined) => {
    if (fence !== undefined) return all;
    kept.push(code === undefined ? all : `\\texttt{${escapeLatex(code)}}`);
    return `\u0001${kept.length - 1}\u0001`;
  });
  const take = citationTaker(citations);

  const link = (label: string, href: string): string => {
    const to = parseLabLink(href);
    if (to?.kind !== 'doc') return /^(https?:\/\/|mailto:)/i.test(href) ? `${inline(label)} (\\url{${href}})` : inline(label);
    const c = take(to.docId, to.page);
    const page = c?.foundPage ?? to.page;
    const key = keys.get(to.docId);
    // No key: the document is not in the library. Said in the text rather than lost.
    if (!key) return `${inline(label)} [?]`;
    return page ? `\\cite[p.~${page}]{${key}}` : `\\cite{${key}}`;
  };

  const inline = (text: string): string => {
    let out = '';
    let rest = text;
    for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
      const [all, held, label, href, b1, b2, i1, i2, escaped] = m;
      out += escapeLatex(rest.slice(0, m.index));
      if (held !== undefined) out += kept[Number(held)];
      else if (href !== undefined) out += link(label!, href);
      else if (b1 !== undefined || b2 !== undefined) out += `\\textbf{${inline((b1 ?? b2)!)}}`;
      else if (i1 !== undefined || i2 !== undefined) out += `\\emph{${inline((i1 ?? i2)!)}}`;
      else out += escapeLatex(escaped!);
      rest = rest.slice(m.index + all.length);
    }
    return out + escapeLatex(rest);
  };

  const list = (b: Extract<Block, { t: 'ul' | 'ol' }>): string => {
    const env = b.t === 'ul' ? 'itemize' : 'enumerate';
    return `\\begin{${env}}\n${b.items.map((it) => `\\item ${inline(it.text)}${it.children ? `\n${list(it.children)}` : ''}`).join('\n')}\n\\end{${env}}`;
  };

  return parseBlocks(source)
    .map((b) => {
      switch (b.t) {
        case 'h':
          return `\\${b.level <= 2 ? 'subsection*' : 'paragraph*'}{${inline(b.text)}}`;
        case 'p':
          return inline(b.text);
        case 'quote':
          return `\\begin{quote}\n${inline(b.text)}\n\\end{quote}`;
        case 'code':
          return `\\begin{verbatim}\n${b.text}\n\\end{verbatim}`;
        case 'hr':
          return '\\medskip';
        default:
          return list(b);
      }
    })
    .join('\n\n')
    .replace(/lab:\/\/[^\s)}]*/g, '');
}
