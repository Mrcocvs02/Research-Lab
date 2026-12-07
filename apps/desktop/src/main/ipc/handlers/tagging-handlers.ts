import { AppError } from '@rl/core';
import type { DomainHandlers } from '../types.js';
import type { MainServices } from './services.js';

const feature = () => import('../../features/tagging/index.js');
const importer = () => import('../../features/tagging/import-annotations.js');

/** Annotation folders and files are those the user picked in the native dialog (folder or file of the resources dialogs). */
function approvedPaths(s: MainServices, paths: readonly string[]): string[] {
  return paths.map((p) => {
    const abs = s.approved.resolve(p, 'resource-folder') ?? s.approved.resolve(p, 'resource-file');
    if (abs === null) throw new AppError('INVALID_PATH', 'Choose the annotation folder or files in the dialog first');
    return abs;
  });
}

/** Tagging v2 and annotation import: everything lives in chunks loaded on first use (`features/tagging`). */
export const taggingHandlers = (s: MainServices): DomainHandlers<'tagging'> => ({
  'tagging:estimate': async (r) => (await feature()).estimateTagging(s, r),
  'tagging:start': async (r) => (await feature()).startTagging(s, r),
  'tagging:cancel': async (r) => ({ ok: (await feature()).cancelTagging(r.runId) }),
  'tagging:deepen': async (r) => (await feature()).startTagging(s, { docIds: [r.docId], confirmed: r.confirmed }, true),
  'tagging:importPreview': async (r) => (await importer()).previewImport(await s.runtime.require(), approvedPaths(s, r.paths)),
  'tagging:import': async (r) => (await importer()).runImport(s, await s.runtime.require(), approvedPaths(s, r.paths)),
  'tagging:setWeight': async (r) => (await feature()).setTagWeight(s, await s.runtime.require(), r),
});
