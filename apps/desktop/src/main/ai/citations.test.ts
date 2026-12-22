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
    expect(await one(link('under a clear sky with a portable', null))).toEqual({ docId: id, page: null, quote: 'under a clear sky with a portable', status: 'verified', foundPage: 3 });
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
