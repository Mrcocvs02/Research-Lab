import { randomUUID } from 'node:crypto';
import { AppError, TAG_META_MAX, tagMetaOf, type DocumentId, type DocumentRecord, type TagMeta } from '@rl/core';
import type { OrganizerStore } from '@rl/data';
import type { LibraryRuntime } from '../../library/library-runtime.js';
import type { MainServices } from '../../ipc/handlers/services.js';

/**
 * The weight of one tag of a paper set by hand (D-591). The paper must carry the tag (or an id merged into it) among its own tags.
 * The new detail starts from the best one of the tag and its merged ids (aspect, role and quote stay), says `model: 'user'`, and the
 * keys of the merged ids go (`tagWeightOf` takes the highest, so an old heavier key would win). `tagOrigin` stays: it says where the
 * tag came from, `model` only who gave the weight. ONE logged change, so undo puts `tagMeta` back as it was.
 */
export async function setTagWeight(s: MainServices, rt: LibraryRuntime, r: { docId: string; tagId: string; relevance: number }): Promise<{ changeId: string }> {
  const node = (await rt.store.readTaxonomy()).nodes.find((n) => n.id === r.tagId);
  const merged = node?.mergedFrom ?? [];
  const keys = [r.tagId, ...merged];
  const store = rt.store as OrganizerStore;
  const changeId = `chg-${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const cs = store.withChange({ changeId, summary: 'Tag weight' });
  const now = new Date().toISOString();
  let before: DocumentRecord['tagMeta'] | null = null;
  const after = await cs.documents.update(r.docId as DocumentId, (cur) => {
    if (!cur) throw new AppError('NOT_FOUND', 'Unknown document');
    if (!keys.some((k) => cur.tags.includes(k))) throw new AppError('INVALID_REQUEST', 'The document does not carry this tag');
    before = cur.tagMeta ?? null;
    const best = tagMetaOf(cur, r.tagId, merged);
    const tagMeta: Record<string, TagMeta> = { ...cur.tagMeta };
    for (const k of merged) delete tagMeta[k];
    if (!tagMeta[r.tagId] && Object.keys(tagMeta).length >= TAG_META_MAX) throw new AppError('INVALID_REQUEST', 'Too many weighted tags on this document');
    tagMeta[r.tagId] = { ...best, relevance: r.relevance, model: 'user', at: now };
    return { ...cur, tagMeta, updatedAt: now };
  });
  const deviceId = (await s.settings.get()).deviceId;
  // The store logs only the tags; the weights are logged here so that undo restores them.
  await cs.appendLog({ type: 'change', at: now, deviceId, actor: 'user', target: { kind: 'document', id: r.docId }, action: 'tags.update', before: { tagMeta: before }, after: { tagMeta: after.tagMeta ?? null } });
  rt.organizer.invalidate();
  await rt.reindexDocuments([r.docId as DocumentId]).catch((e: unknown) => s.log.warn('index refresh after a tag weight failed', { error: e }));
  s.emit('library:changed', { kind: 'documents', ids: [r.docId] });
  return { changeId };
}
