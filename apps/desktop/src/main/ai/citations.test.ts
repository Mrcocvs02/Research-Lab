import { describe, expect, it } from 'vitest';
import { checkCitations, type DocText } from './citations.js';

const id = 'a'.repeat(16);
const pages: DocText = {
  truncated: false,
  pages: [
    { page: 1, text: 'The glacier retreats by twelve metres every year.' },
    { page: 2, text: 'We measured the albedo of the sur-\nface in late sum-' },
    { page: 3, text: 'mer under a clear sky with a portable instrument.' },
    { page: 4, text: 'The glacier retreats by twelve metres every year.' },
  ],
};
const load = async (d: string) => (d === id ? pages : null);
const link = (quote: string | null, page: number | null, doc = id) => `${quote === null ? '' : `«${quote}» `}[x](lab://doc/${doc}${page === null ? '' : `?page=${page}`})`;
const one = async (md: string, l = load) => (await checkCitations(md, l))[0]!;

describe('checkCitations', () => {
  it('verified on the cited page, across a page break, and without a page', async () => {
    expect(await one(link('glacier retreats by twelve metres', 1))).toMatchObject({ status: 'verified', page: 1 });
    expect(await one(link('albedo of the surface in late summer under a clear sky', 2))).toMatchObject({ status: 'verified' });
    expect(await one(link('under a clear sky with a portable', null))).toMatchObject({ docId: id, page: null, quote: 'under a clear sky with a portable', status: 'verified', foundPage: 3 });
  });

  it('moved to the nearest page that has the quote', async () => {
    expect(await one(link('under a clear sky with a portable', 2))).toMatchObject({ status: 'moved', foundPage: 3 });
    expect(await one(link('glacier retreats by twelve metres', 3))).toMatchObject({ status: 'moved', foundPage: 4 });
    expect(await one(link('albedo of the surface in late summer under', 4))).toMatchObject({ status: 'moved', foundPage: 2 });
  });

  it('not found, unquoted, unavailable, in the order of the text', async () => {
    const md = [link('the glacier advances by forty metres', 1), link(null, 1), link('too short', 1), link('glacier retreats by twelve metres', 1, 'b'.repeat(16))].join(' then ');
    expect((await checkCitations(md, load)).map((c) => c.status)).toEqual(['not-found', 'unquoted', 'unquoted', 'unavailable']);
    // A cut text cannot say a quote is not there; a failing read never throws.
    expect(await one(link('the glacier advances by forty metres', 1), async () => ({ ...pages, truncated: true }))).toMatchObject({ status: 'unavailable' });
    expect(await one(link('glacier retreats by twelve metres', 1), () => Promise.reject(new Error('disk')))).toMatchObject({ status: 'unavailable' });
    expect(await checkCitations('No links here.', load)).toEqual([]);
  });
});

describe('checkCitations: context, caution, running heads, abort', () => {
  it('passes a quote over the running head of the next page, and tells what was left out', async () => {
    const doc: DocText = { truncated: false, pages: [{ page: 3, text: 'We do not believe the gap closes at the' }, { page: 4, text: '4\ncritical point of the model.' }] };
    const out = await one(link('the gap closes at the critical point of the model', 3), async () => doc);
    expect(out).toMatchObject({ status: 'verified', caution: 'negation' });
    expect(out.context).toContain('We do not believe');
  });

  it('passes a quote over the page number at the foot of the page', async () => {
    const doc: DocText = { truncated: false, pages: [{ page: 3, text: 'We see that the gap closes at the\n3' }, { page: 4, text: 'critical point of the model.' }] };
    expect(await one(link('the gap closes at the critical point of the model', 3), async () => doc)).toMatchObject({ status: 'verified', page: 3 });
    expect(await one(link('the gap opens at the critical point of the model', 3), async () => doc)).toMatchObject({ status: 'not-found' });
  });

  it('stops at once when aborted, even while a document is being read', async () => {
    const stop = new AbortController();
    const running = checkCitations(link('glacier retreats by twelve metres', 1), () => new Promise(() => {}), stop.signal);
    stop.abort();
    expect(await running).toEqual([]);
  });
});
