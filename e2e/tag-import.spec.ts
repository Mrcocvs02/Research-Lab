import { expect, test, type Page } from '@playwright/test';
import { assignPaperIds, writeFixtureAnnotations } from './helpers/annotations';
import { launchApp, type LaunchedApp } from './helpers/launch';
import { createLibraryViaWizard, ipcData, openSearch, waitForScan } from './helpers/phase1';

/**
 * Wave B of tagging v2 (T3, D-591, D-593, D-594), offline and without AI: the annotation files of the network parity fixture are
 * imported through the dialog of the tag manager (preview, report, "Sort the new concepts" opens step 4 of the cleanup); a search
 * with a tag and the minimum weight 0.8 finds fewer papers, each with its "Tag 0.8" badge; a chip of the card changes its weight
 * by hand and Undo puts it back; a second import has nothing to change.
 */
const DOCS = 22;

interface Doc { tags: string[]; tagMeta?: Record<string, { relevance: number }> }

const summaryCount = async (window: Page): Promise<number> => Number(/(\d+)/.exec((await window.getByTestId('search-summary').textContent()) ?? '')?.[1] ?? -1);
const openTagManager = async (window: Page) => {
  await window.getByTestId('library-more').click();
  await window.getByRole('menuitem', { name: /Manage tags|Gestisci tag/ }).click();
  await expect(window.getByTestId('taxonomy-manager')).toBeVisible();
};

test('annotation import in the tag manager, search by minimum tag weight, weight by hand with undo', async () => {
  test.setTimeout(600_000);
  let ctx: LaunchedApp | undefined;
  try {
    ctx = await launchApp({ library: { corpus: DOCS }, dialogPath: true, offline: true, env: { RL_E2E: '1', RL_AI_PROVIDER: 'mock' } });
    const { window } = ctx;
    const root = ctx.library!.root;
    await createLibraryViaWizard(window, { name: 'Tag import library' });
    await waitForScan(window, DOCS);
    await expect(window.getByTestId('scan-status')).toHaveAttribute('data-state', 'done', { timeout: 300_000 });
    const ids = await writeFixtureAnnotations(root);
    const docOf = await assignPaperIds(window, ids);

    // 1. Choose the folder (the dialog answers with the library root, where the files are), preview, import, report.
    await openTagManager(window);
    await window.getByTestId('tax-annot-import').click();
    const dialog = window.getByTestId('annot-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('annot-confirm')).toBeDisabled();
    await dialog.getByTestId('annot-choose-folder').click();
    await expect(dialog.getByTestId('annot-preview')).toBeVisible({ timeout: 60_000 });
    const preview = await ipcData<{ files: number; matched: number; newTags: number; nodesToCreate: number }>(window, 'tagging:importPreview', { paths: [root] });
    expect(preview).toMatchObject({ files: DOCS, matched: DOCS });
    await expect(dialog.getByTestId('annot-matched')).toContainText(String(DOCS));
    await expect(dialog.getByTestId('annot-new')).toContainText(String(preview.newTags));
    await expect(dialog.getByTestId('annot-nodes')).toContainText(String(preview.nodesToCreate));
    await dialog.getByTestId('annot-confirm').click();
    await expect(dialog.getByTestId('annot-report')).toContainText(String(DOCS), { timeout: 120_000 });
    await expect(dialog.getByTestId('annot-undo')).toBeVisible();

    // 2. "Sort the new concepts" closes the dialog and opens the guided cleanup at step 4.
    await dialog.getByTestId('annot-sort').click();
    await expect(dialog).toBeHidden();
    await expect(window.getByTestId('tag-cleanup-step-4')).toHaveAttribute('aria-current', 'step', { timeout: 60_000 });

    // A tag carried by papers above and below 0.8.
    const weights = new Map<string, Array<{ docId: string; w: number }>>();
    for (const docId of docOf.values()) {
      const d = await ipcData<Doc>(window, 'documents:get', { docId });
      for (const tag of d.tags) weights.set(tag, [...(weights.get(tag) ?? []), { docId, w: d.tagMeta?.[tag]?.relevance ?? 1 }]);
    }
    const [tagId, on] = [...weights].filter(([, l]) => l.some((x) => x.w >= 0.8) && l.some((x) => x.w < 0.8)).sort((a, b) => b[1].length - a[1].length)[0]!;
    const heavy = on.filter((x) => x.w >= 0.8);
    const { nodes } = await ipcData<{ nodes: Array<{ id: string; label: string }> }>(window, 'taxonomy:get', {});
    const label = nodes.find((n) => n.id === tagId)!.label;

    // 3. Search: the tag's name as text and the tag included; "≥ 0.8" leaves fewer papers, each with the badge of its weight.
    await window.getByTestId('taxonomy-back').click();
    await openSearch(window);
    await window.getByTestId('search-input').fill(label);
    await expect(window.getByTestId('results-pane')).toHaveAttribute('data-query', label, { timeout: 30_000 });
    await window.getByTestId('facet-chip-tags').locator('button').first().click();
    await expect(window.getByTestId('tag-min-weight-0.8')).toBeDisabled();
    await window.getByTestId('filter-include-input').fill(label);
    await window.locator(`[data-testid="tag-option"][data-tag="${tagId}"]`).click();
    await expect.poll(() => summaryCount(window), { timeout: 30_000 }).toBe(on.length);
    // Picking a tag closes the popover: open it again for the minimum weight.
    if (!(await window.getByTestId('tag-min-weight-0.8').isVisible())) await window.getByTestId('facet-chip-tags').locator('button').first().click();
    await window.getByTestId('tag-min-weight-0.8').click();
    await expect(window.getByTestId('filter-chip-min-weight')).toBeVisible();
    await expect.poll(() => summaryCount(window), { timeout: 30_000 }).toBe(heavy.length);
    expect(heavy.length).toBeLessThan(on.length);
    await expect(window.getByTestId('search-hit-weight').first()).toHaveText(/Tag (0[.,]8|1[.,]0)/);
    for (const r of await window.getByTestId('search-result').all()) await expect(r.getByTestId('search-hit-weight')).toBeVisible();

    // 4. The card: the chip shows its weight; 0.4 is saved, Undo brings the previous weight back.
    await window.getByTestId('search-clear-filters').click();
    await expect.poll(() => summaryCount(window), { timeout: 30_000 }).toBe(DOCS);
    const target = heavy[0]!;
    await window.locator(`[data-testid="search-result"][data-doc-id="${target.docId}"]`).click();
    if (!(await window.getByTestId('detail-pane').isVisible())) await window.getByTestId('detail-toggle').click();
    const panel = window.getByTestId('doc-panel');
    await expect(panel).toHaveAttribute('data-doc-id', target.docId, { timeout: 30_000 });
    const weightButton = panel.locator(`[data-testid="doc-tag-list"] [data-tag="${tagId}"] [data-testid="tag-weight"]`);
    await expect(weightButton).toHaveText(target.w === 1 ? /1[.,]0/ : /0[.,]8/);
    await weightButton.click();
    const pop = window.getByTestId('tag-weight-pop');
    await expect(pop).toBeVisible();
    await expect(pop.locator(`[data-testid="tag-weight-option"][data-value="${target.w}"]`)).toHaveAttribute('aria-pressed', 'true');
    await pop.locator('[data-testid="tag-weight-option"][data-value="0.4"]').click();
    const relevance = async () => (await ipcData<Doc>(window, 'documents:get', { docId: target.docId })).tagMeta?.[tagId]?.relevance;
    await expect.poll(relevance, { timeout: 30_000 }).toBe(0.4);
    await expect(weightButton).toHaveText(/0[.,]4/);
    await window.getByTestId('toast-action').filter({ hasText: /Annulla|Undo/ }).last().click();
    await expect.poll(relevance, { timeout: 30_000 }).toBe(target.w);

    // 5. A second import of the same files has nothing to change.
    await openTagManager(window);
    await window.getByTestId('tax-annot-import').click();
    await dialog.getByTestId('annot-choose-folder').click();
    await expect(dialog.getByTestId('annot-preview')).toBeVisible({ timeout: 60_000 });
    await dialog.getByTestId('annot-confirm').click();
    await expect(dialog.getByTestId('annot-report')).toContainText(/Nulla da cambiare|Nothing to change/, { timeout: 60_000 });
    await expect(dialog.getByTestId('annot-undo')).toHaveCount(0);
  } finally {
    await ctx?.close();
  }
});
