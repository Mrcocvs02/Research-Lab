import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { ipcData } from './phase1';

/**
 * Annotation files for e2e runs without RL_ANNOTATIONS_DIR (wave B of tagging v2): the 22 papers of the network parity fixture
 * (arXiv ids or DOIs, weighted concepts, labels from `names`), written one file per paper, then imported over IPC after the
 * documents of a test library receive those ids. No AI and no network.
 */
const FIXTURE = path.resolve(import.meta.dirname, '../../packages/graph/test-fixtures/network_v3_parity.json');

/** Writes one annotation file per paper of the fixture into `dir`; returns the paper ids (`arxiv:<id>` or `doi:<doi>`) in file order. */
export async function writeFixtureAnnotations(dir: string): Promise<string[]> {
  const fx = JSON.parse(await readFile(FIXTURE, 'utf8')) as { papers: Record<string, Record<string, number>>; names: Record<string, string> };
  const ids = Object.keys(fx.papers).sort();
  for (const [i, paperId] of ids.entries()) {
    const tags = Object.entries(fx.papers[paperId]!).map(([cid, relevance]) => ({ label: fx.names[cid] ?? cid.replace(/^s:/, ''), relevance }));
    await writeFile(path.join(dir, `paper-${String(i).padStart(2, '0')}.json`), JSON.stringify({ paper_id: paperId, source: 'e2e', tags }));
  }
  return ids;
}

/** Gives the documents of the library (by id order) the ids of the papers; returns the document of each paper. */
export async function assignPaperIds(window: Page, paperIds: readonly string[]): Promise<Map<string, string>> {
  const docs = (await ipcData<{ items: Array<{ docId: string }> }>(window, 'documents:list', { limit: 100 })).items.map((d) => d.docId).sort();
  if (docs.length !== paperIds.length) throw new Error(`expected ${paperIds.length} documents, found ${docs.length}`);
  const docOf = new Map<string, string>();
  for (const [i, paperId] of paperIds.entries()) {
    const at = paperId.indexOf(':');
    const value = paperId.slice(at + 1);
    await ipcData(window, 'documents:update', { docId: docs[i], patch: paperId.slice(0, at) === 'arxiv' ? { arxivId: value } : { doi: value } });
    docOf.set(paperId, docs[i]!);
  }
  return docOf;
}

/**
 * Gives the documents the ids of the papers (`assignPaperIds`), approves `dir` through the overridden folder dialog and imports it
 * as one change. Returns the document of each paper and the result of the import.
 */
export async function importFixtureAnnotations(window: Page, dir: string, paperIds: readonly string[]): Promise<{ docOf: Map<string, string>; result: { changeId: string | null; documentsChanged: number } }> {
  const docOf = await assignPaperIds(window, paperIds);
  await ipcData(window, 'dialog:chooseFolder', { purpose: 'resource-folder' });
  const result = await ipcData<{ changeId: string | null; documentsChanged: number }>(window, 'tagging:import', { paths: [dir] });
  return { docOf, result };
}
