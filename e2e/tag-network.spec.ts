import { copyFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, type LaunchedApp } from './helpers/launch';
import { createLibraryViaWizard, ipcData, waitForScan } from './helpers/phase1';

/**
 * Weighted tags end to end (D-581..D-584), without AI and offline: a test library gets one document per annotation file, each
 * document receives the arXiv id or DOI of its file, the files are imported (one change), then a tag filter lists the papers by
 * the tag's relevance and `graph:network` answers strong, moderate and weak edges, the second time from the cache.
 * The annotation files (benchmark format, read-only, copied into the temporary library) come from RL_ANNOTATIONS_DIR.
 */
const SOURCE = process.env.RL_ANNOTATIONS_DIR;

interface Annotation {
  file: string;
  paperId: string;
  tags: Array<{ label: string; relevance: number }>;
}

async function annotations(dir: string): Promise<Annotation[]> {
  const out: Annotation[] = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.json') && !f.startsWith('taxonomy')).sort()) {
    const raw = JSON.parse(await readFile(path.join(dir, file), 'utf8')) as { paper_id?: string; tags?: Array<{ label: string; relevance: number }> };
    if (typeof raw.paper_id === 'string' && Array.isArray(raw.tags)) out.push({ file, paperId: raw.paper_id, tags: raw.tags });
  }
  return out;
}

test.skip(!SOURCE, 'RL_ANNOTATIONS_DIR is not set');

test('imported weighted tags: the tag filter orders by relevance and the paper network has strong, moderate and weak edges', async () => {
  test.setTimeout(300_000);
  const files = await annotations(SOURCE!);
  expect(files.length).toBeGreaterThanOrEqual(10);
  let ctx: LaunchedApp | undefined;
  try {
    ctx = await launchApp({ library: { corpus: files.length }, dialogPath: true, offline: true });
    const { window } = ctx;
    const root = ctx.library!.root;
    await createLibraryViaWizard(window, { name: 'Weighted tags library' });
    await waitForScan(window, files.length);
    await expect(window.getByTestId('scan-status')).toHaveAttribute('data-state', 'done', { timeout: 180_000 });

    // One document per annotation file, identified like the paper of the file.
    const docs = (await ipcData<{ items: Array<{ docId: string }> }>(window, 'documents:list', { limit: 100 })).items.map((d) => d.docId).sort();
    expect(docs.length).toBe(files.length);
    const paperOf = new Map<string, Annotation>();
    for (const [i, a] of files.entries()) {
      const [kind, value] = [a.paperId.slice(0, a.paperId.indexOf(':')), a.paperId.slice(a.paperId.indexOf(':') + 1)];
      await ipcData(window, 'documents:update', { docId: docs[i], patch: kind === 'arxiv' ? { arxivId: value } : { doi: value } });
      paperOf.set(docs[i]!, a);
      await copyFile(path.join(SOURCE!, a.file), path.join(root, a.file));
    }

    // The import: the folder is approved through the (overridden) dialog, previewed, then written as one change.
    await ipcData(window, 'dialog:chooseFolder', { purpose: 'resource-folder' });
    const preview = await ipcData<{ matched: number; unmatched: unknown[] }>(window, 'tagging:importPreview', { paths: [root] });
    expect(preview.matched).toBe(files.length);
    const imported = await ipcData<{ changeId: string | null; documentsChanged: number }>(window, 'tagging:import', { paths: [root] });
    expect(imported.changeId).not.toBeNull();
    expect(imported.documentsChanged).toBe(files.length);

    // A leaf tag held by several papers at different relevances.
    const { nodes } = await ipcData<{ nodes: Array<{ id: string; label: string; parents: string[] }> }>(window, 'taxonomy:get', {});
    const parents = new Set(nodes.flatMap((n) => n.parents));
    const weightOf = (docId: string, label: string): number | undefined => {
      const ws = paperOf.get(docId)!.tags.filter((t) => t.label.toLowerCase() === label.toLowerCase()).map((t) => t.relevance);
      return ws.length > 0 ? Math.max(...ws) : undefined;
    };
    const candidates = nodes
      .filter((n) => !parents.has(n.id))
      .map((n) => ({ n, ws: docs.map((d) => weightOf(d, n.label)).filter((w): w is number => w !== undefined) }))
      .filter((c) => c.ws.length >= 3 && new Set(c.ws).size >= 2)
      .sort((a, b) => b.ws.length - a.ws.length);
    expect(candidates.length, 'a tag shared at different relevances').toBeGreaterThan(0);
    const tag = candidates[0]!.n;
    let hits: string[] = [];
    await expect
      .poll(async () => {
        hits = (await ipcData<{ hits: Array<{ docId: string }> }>(window, 'search:query', { text: '', filters: { tags: [tag.id] }, sort: 'relevance', limit: 100 })).hits.map((h) => h.docId);
        return hits.length;
      }, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(3);
    const order = hits.map((d) => weightOf(d, tag.label)).filter((w): w is number => w !== undefined);
    for (let i = 1; i < order.length; i++) expect(order[i]!, `relevance order of "${tag.label}": ${order.join(', ')}`).toBeLessThanOrEqual(order[i - 1]!);

    // The paper network of the library, then the same answer from the cache.
    const net = await ipcData<{ edges: Array<{ strength: string; reasons: unknown[] }>; cached: boolean; mode: string; papers: number }>(window, 'graph:network', {});
    expect(net.papers).toBe(files.length);
    expect(net.cached).toBe(false);
    expect(new Set(net.edges.map((e) => e.strength))).toEqual(new Set(['strong', 'moderate', 'weak']));
    expect(net.edges.every((e) => e.reasons.length > 0)).toBe(true);
    const again = await ipcData<{ edges: unknown[]; cached: boolean }>(window, 'graph:network', {});
    expect(again.cached).toBe(true);
    expect(again.edges.length).toBe(net.edges.length);
    console.log(`tag network e2e: ${net.edges.length} edges, mode ${net.mode}, tag "${tag.label}" order ${order.join(' >= ')}`);
  } finally {
    await ctx?.close();
  }
});
