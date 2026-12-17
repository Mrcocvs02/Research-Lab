import { FlushError } from './dirtyEditors';
import { RlError } from './rl-error';
import type { TFunction } from 'i18next';

/** Localised, user-facing text for any thrown value. Never shows stacks or raw internals. */
export function errorMessage(error: unknown, t: TFunction): string {
  // Unsaved notes stopped a library switch or a close (the text is still on screen).
  if (error instanceof FlushError) return t('notes.flushFailed');
  const err = RlError.from(error);
  // Highlights: the per-document count or the size of the file is at its limit.
  if (err.code === 'INVALID_REQUEST' && err.details?.reason === 'annotations-limit') return t('reader.annotationsLimit', { limit: err.details.limit });
  if (err.code === 'INVALID_REQUEST' && err.details?.reason === 'annotations-size') return t('reader.annotationsSize');
  // A project that would hold more documents than it can (the server's own check, for an existing project).
  if (err.code === 'INVALID_REQUEST' && err.details?.reason === 'members-limit') return t('projects.tooManyResult', { limit: err.details.limit, n: err.details.count });
  // Applying a published version that would give two documents one DOI.
  if (err.code === 'CONFLICT' && err.details?.reason === 'doi-owned') return t('errors.doiOwned');
  // A folder tag renamed, merged or moved by hand (D-657): it follows its folder.
  if (err.code === 'INVALID_REQUEST' && err.details?.reason === 'folder-tag') return t('errors.folderTag');
  // A change group that may be incomplete in the log (very large log): never undone partially.
  if (err.code === 'CONFLICT' && err.details?.reason === 'partial-group') return t('history.partialRefused');
  // An online source could not be reached: say why (offline, rate limit, an HTTP error).
  if (err.code === 'NETWORK_ERROR') {
    const reason = err.details?.reason;
    return t(reason === 'offline' ? 'errors.networkOffline' : reason === 'rate-limited' ? 'errors.networkRateLimited' : reason === 'timeout' ? 'errors.networkTimeout' : reason === 'http' ? 'errors.networkHttp' : 'errors.NETWORK_ERROR');
  }
  // Codes the dictionary does not know show the generic message.
  return t(`errors.${err.code}`, { defaultValue: t('errors.INTERNAL') });
}

/** Zod-style issues carried by INVALID_REQUEST errors (`details.issues`), as path -> message. */
export function issuesFromError(error: unknown): Record<string, string> {
  const err = RlError.from(error);
  const issues = err.details?.issues;
  const out: Record<string, string> = {};
  if (Array.isArray(issues)) {
    for (const i of issues as Array<{ path?: unknown; message?: unknown }>) {
      if (typeof i.path === 'string' && typeof i.message === 'string') out[i.path] = i.message;
    }
  }
  return out;
}
