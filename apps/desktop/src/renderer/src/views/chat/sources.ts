import type { Channels, ResponseOf } from '@rl/core';
import type { Turn } from './ChatParts';

/** Sources of a conversation (D-661) and the checked links of an answer (D-662): the pure parts. */
export type ChatScope = NonNullable<ResponseOf<Channels, 'chat:get'>['turns'][number]['scope']>;
export type Citation = NonNullable<Turn['citations']>[number];

export const LIBRARY: ChatScope = { kind: 'library' };

/** The sources of a conversation are those of its last question. */
export const lastScope = (turns: readonly Turn[]): ChatScope => [...turns].reverse().find((x) => x.role === 'user')?.scope ?? LIBRARY;

export const scopeKey = (s: ChatScope | undefined): string =>
  !s || s.kind === 'library' ? '' : s.kind === 'project' ? `p:${s.projectId}` : s.kind === 'folder' ? `f:${s.folder}` : `d:${s.docIds.join(',')}`;

export const inFolder = (folder: string, paths: readonly string[]): boolean => paths.some((p) => p.startsWith(`${folder}/`));

/** Citations are in the order of the text: each link takes the next one of its document and page. Build one per render. */
export function citationTaker(citations: readonly Citation[]) {
  const left = [...citations];
  return (docId: string, page: number | undefined): Citation | undefined => {
    const at = left.findIndex((c) => c.docId === docId && c.page === (page ?? null));
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
}

export function citationCounts(citations: readonly Citation[]) {
  const n = { verified: 0, moved: 0, 'not-found': 0, unquoted: 0, unavailable: 0 };
  for (const c of citations) n[c.status]++;
  // A quote found on another page is still a quote of the document.
  return { found: n.verified + n.moved, moved: n.moved, notFound: n['not-found'], unquoted: n.unquoted, unavailable: n.unavailable };
}
