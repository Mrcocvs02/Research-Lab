import { describe, expect, it } from 'vitest';
import { fetchArxivHtml } from './fetch-html.js';

const page = '<!DOCTYPE html><html><body><p>text</p></body></html>';
const res = (status: number, body: string | null, headers: Record<string, string> = {}) => new Response(body, { status, headers });
/** A fake fetch: answers by URL and records what was asked (no network). */
function fake(answers: Record<string, () => Response>) {
  const asked: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const a = answers[url];
    if (!a) throw new Error(`unexpected ${url}`);
    return a();
  }) as unknown as typeof fetch;
  return { f, asked };
}

describe('fetchArxivHtml', () => {
  it('gets the page over https from arxiv.org without cookies, following a same-host redirect', async () => {
    const { f, asked } = fake({
      'https://arxiv.org/html/2406.10195': () => res(301, null, { location: '/html/2406.10195v2' }),
      'https://arxiv.org/html/2406.10195v2': () => res(200, page, { 'content-type': 'text/html; charset=utf-8' }),
    });
    const r = await fetchArxivHtml('2406.10195', f);
    expect(r).toEqual({ ok: true, html: page, url: 'https://arxiv.org/html/2406.10195v2' });
    expect(asked[0]!.init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
  });

  it('falls back on 404, an off-host redirect, a body that is not HTML and a bad id', async () => {
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(404, 'no') }).f)).toEqual({ ok: false, reason: 'not-found' });
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(302, null, { location: 'https://evil.example/x' }) }).f)).toEqual({ ok: false, reason: 'redirect' });
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(302, null, { location: 'http://arxiv.org/html/2406.10195' }) }).f)).toEqual({ ok: false, reason: 'redirect' });
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(200, '%PDF-1.7', { 'content-type': 'application/pdf' }) }).f)).toEqual({ ok: false, reason: 'not-html' });
    expect(await fetchArxivHtml('../etc', fake({}).f)).toEqual({ ok: false, reason: 'shape' });
    expect(await fetchArxivHtml('2406.10195', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toEqual({ ok: false, reason: 'network' });
  });

  it('stops at the byte cap, declared or counted', async () => {
    const big = `<!DOCTYPE html><html>${'x'.repeat(5000)}</html>`;
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(200, big, { 'content-type': 'text/html', 'content-length': '5050' }) }).f, { maxBytes: 1000 })).toEqual({ ok: false, reason: 'too-large' });
    expect(await fetchArxivHtml('2406.10195', fake({ 'https://arxiv.org/html/2406.10195': () => res(200, big, { 'content-type': 'text/html' }) }).f, { maxBytes: 1000 })).toEqual({ ok: false, reason: 'too-large' });
  });
});
