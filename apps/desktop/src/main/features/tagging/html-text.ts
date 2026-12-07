/**
 * Plain text of an arXiv (LaTeXML) HTML paper for tagging v2, without dependencies (no HTML parser in the repo): drops head, scripts,
 * styles, navigation, page header and footer and the bibliography (`ltx_bibliography`), writes formulas as their `alttext`, keeps the
 * section headings as `## <heading>` lines (they become `evidence.section`). Then `fitTaggingText` keeps the text under the size cap.
 */

/** About 60 thousand tokens. */
export const TAGGING_TEXT_MAX_CHARS = 240_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', thinsp: ' ', ensp: ' ', emsp: ' ' };

export function decodeEntities(t: string): string {
  return t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Removes every element (with its content) whose opening tag matches `open`, honouring nesting of the same tag name. */
function removeElements(html: string, open: RegExp): string {
  let out = html;
  for (let guard = 0; guard < 10_000; guard++) {
    open.lastIndex = 0;
    const m = open.exec(out);
    if (!m) break;
    const tag = (m[1] ?? '').toLowerCase();
    const start = m.index;
    const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
    re.lastIndex = start + m[0].length;
    let depth = 1;
    let end = out.length;
    for (let t = re.exec(out); t; t = re.exec(out)) {
      depth += t[1] === '/' ? -1 : t[0].endsWith('/>') ? 0 : 1;
      if (depth === 0) {
        end = t.index + t[0].length;
        break;
      }
    }
    out = `${out.slice(0, start)} ${out.slice(end)}`;
  }
  return out;
}

const BLOCK = /<\/?(?:p|div|section|article|br|li|ul|ol|tr|table|tbody|thead|figure|figcaption|blockquote|pre|dd|dt|dl|caption)\b[^>]*>/gi;

/** The text of a LaTeXML page; headings become `## ` lines. */
export function htmlToText(html: string): string {
  let h = html.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<(script|style|head|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  h = removeElements(h, /<(nav|header|footer)\b[^>]*>/gi);
  h = removeElements(h, /<(\w+)\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:ltx_bibliography|ltx_page_header|ltx_page_footer|ltx_page_logo)\b[^"']*["'][^>]*>/gi);
  // Formulas: their LaTeX source (`alttext`) instead of the MathML tree.
  h = h.replace(/<math\b([^>]*)>[\s\S]*?<\/math\s*>/gi, (_m, attrs: string) => {
    const alt = /\balttext\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\balttext\s*=\s*'([^']*)'/i.exec(attrs)?.[1] ?? '';
    return ` ${alt} `;
  });
  h = h.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, _l: string, inner: string) => `\n\n## ${inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()}\n`);
  h = h.replace(BLOCK, '\n').replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '');
  const lines = decodeEntities(h)
    .split('\n')
    .map((l) => l.replace(/[ \t\f\v ]+/g, ' ').trim());
  const out: string[] = [];
  for (const l of lines) {
    if (l === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    if (l === '## ') continue;
    out.push(l);
  }
  return out.join('\n').trim();
}

interface Sec {
  heading: string;
  text: string;
}

function splitHeadings(text: string): Sec[] {
  const secs: Sec[] = [];
  let cur: Sec = { heading: '', text: '' };
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      if (cur.heading || cur.text.trim()) secs.push(cur);
      cur = { heading: line.slice(3), text: '' };
    } else cur.text += `${line}\n`;
  }
  if (cur.heading || cur.text.trim()) secs.push(cur);
  return secs;
}

const join = (secs: readonly Sec[]): string => secs.map((s) => `${s.heading ? `## ${s.heading}\n` : ''}${s.text.trim()}`).join('\n\n');
const DROP = /^(?:[A-Z]\.?\s+|\d+\s+)?(?:acknowledg|appendi|supplementa|funding|author contributions|data availability|competing interests)/i;
const KEEP = /abstract|introduction|conclusion|summary|outlook|discussion/i;

/**
 * Keeps the text under `max` characters: first acknowledgements and appendices go, then every section is shortened (its start and its
 * end) while abstract, introduction and conclusions stay whole (as long as they fit). The front matter before the first heading stays.
 */
export function fitTaggingText(text: string, max = TAGGING_TEXT_MAX_CHARS): string {
  if (text.length <= max) return text;
  let secs = splitHeadings(text);
  // Everything after the first appendix heading is appendix (its subsections have no word to recognise them by).
  const firstDrop = secs.findIndex((s, i) => i > 0 && /appendi/i.test(s.heading));
  secs = secs.filter((s, i) => !DROP.test(s.heading) && (firstDrop < 0 || i < firstDrop || KEEP.test(s.heading)));
  if (join(secs).length <= max) return join(secs);
  const whole = secs.filter((s, i) => i === 0 || KEEP.test(s.heading));
  const wholeLen = whole.reduce((n, s) => n + s.text.length + s.heading.length + 8, 0);
  const rest = secs.filter((s) => !whole.includes(s));
  const restLen = rest.reduce((n, s) => n + s.text.length, 0);
  const room = max - wholeLen - rest.reduce((n, s) => n + s.heading.length + 16, 0);
  const shorten = (s: Sec, limit: number): Sec => {
    const t = s.text.trim();
    if (t.length <= limit) return s;
    const head = Math.max(0, Math.floor(limit * 0.7));
    return { heading: s.heading, text: `${t.slice(0, head)}\n[...]\n${t.slice(t.length - Math.max(0, limit - head))}` };
  };
  if (room > 0 && restLen > 0) {
    const ratio = Math.min(1, room / restLen);
    const out = secs.map((s) => (whole.includes(s) ? s : shorten(s, Math.floor(s.text.length * ratio))));
    const t = join(out);
    if (t.length <= max) return t;
  }
  // Even the kept sections do not fit: shorten everything evenly.
  const all = secs.reduce((n, s) => n + s.text.length, 0);
  const ratio = Math.max(0, (max - secs.reduce((n, s) => n + s.heading.length + 16, 0)) / Math.max(1, all));
  return join(secs.map((s) => shorten(s, Math.floor(s.text.length * ratio)))).slice(0, max);
}
