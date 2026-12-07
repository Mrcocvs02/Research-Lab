import { ARXIV_SHAPE, arxivLinks } from '@rl/core';

/**
 * The arXiv HTML full text of a paper (D-578): `GET https://arxiv.org/html/<id>` with an injected `fetch`. https only, the host
 * `arxiv.org` only (a redirect inside it is followed, up to 3 hops; one to another host is refused), no cookies, a byte cap counted on
 * what arrives, a timeout. A 404, a body that is not HTML or any failure is a fallback reason (the caller then uses the PDF text),
 * never an exception.
 */
export const ARXIV_HTML_HOST = 'arxiv.org';
export const HTML_MAX_BYTES = 15 * 1024 * 1024;
export const HTML_TIMEOUT_MS = 30_000;

export type HtmlFallback = 'shape' | 'not-found' | 'redirect' | 'status' | 'too-large' | 'not-html' | 'network' | 'cancelled';
export type HtmlResult = { ok: true; html: string; url: string } | { ok: false; reason: HtmlFallback };

export async function fetchArxivHtml(id: string, f: typeof fetch, o: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<HtmlResult> {
  if (!ARXIV_SHAPE.test(id)) return { ok: false, reason: 'shape' };
  const maxBytes = o.maxBytes ?? HTML_MAX_BYTES;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? HTML_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let url = arxivLinks(id).html;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      res = await f(url, { signal: ctl.signal, credentials: 'omit', redirect: 'manual', headers: { Accept: 'text/html', 'User-Agent': 'ResearchLab' } } as RequestInit);
      if (res.status < 300 || res.status >= 400) break;
      const next = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      const u = next ? new URL(next, url) : null;
      if (!u || u.protocol !== 'https:' || u.host !== ARXIV_HTML_HOST) return { ok: false, reason: 'redirect' };
      url = u.href;
      res = null;
    }
    if (!res) return { ok: false, reason: 'redirect' };
    if (res.status === 404) return { ok: false, reason: 'not-found' };
    if (!res.ok || !res.body) return { ok: false, reason: 'status' };
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body.cancel().catch(() => {});
      return { ok: false, reason: 'too-large' };
    }
    const type = res.headers.get('content-type') ?? '';
    if (type && !/html/i.test(type)) {
      await res.body.cancel().catch(() => {});
      return { ok: false, reason: 'not-html' };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: 'too-large' };
      }
      chunks.push(value);
    }
    const html = new TextDecoder('utf-8').decode(Buffer.concat(chunks));
    if (!/<html[\s>]|<!doctype html/i.test(html.slice(0, 4096))) return { ok: false, reason: 'not-html' };
    return { ok: true, html, url };
  } catch {
    return { ok: false, reason: o.signal?.aborted ? 'cancelled' : 'network' };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
  }
}
