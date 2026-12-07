import { expect, test } from '@playwright/test';
import { launchApp, type LaunchedApp } from './helpers/launch';
import { createLibraryViaWizard, ipcData, skipUnlessChannels, waitForScan } from './helpers/phase1';
import { enableAiWholeLibrary, waitClaudeReady } from './helpers/settings';
import { openActivity, rows } from './helpers/ui';

/**
 * Wave B of tagging v2 (T2, D-590/D-592), with the mock provider (`RL_AI_PROVIDER=mock`, no network, the arXiv HTML fails offline
 * and the PDF text is used): "Deepen the tags with Opus" on one paper shows its estimate before anything is sent, the run ends in
 * the Activity row, and the review shows the weighted groups, the details with an excerpt, and accepts part of more than 20 new tags.
 */
const CHANNELS = ['tagging:estimate', 'tagging:deepen', 'review:list', 'review:decide', 'taxonomy:apply', 'library:setConfig'];
const MOCK = { RL_AI_PROVIDER: 'mock' };

interface TaxView { revision: number; nodes: { id: string; label: string }[] }
interface Config { ai: { models: Array<{ id: string; label: string; inputPerMTok?: number; outputPerMTok?: number }> } }
interface Doc { id: string; title: string | null; tags: string[]; ai: { suggestedNewTags?: { review: { status: string }; value: unknown[] } } }

test('deepen with Opus: estimate first, progress in Activity, weighted review with partial acceptance of the new tags', async ({}, testInfo) => {
  test.setTimeout(300_000);
  let ctx: LaunchedApp | undefined;
  try {
    ctx = await launchApp({ library: 'papers', dialogPath: true, offline: true, env: MOCK });
    const window = ctx.window;
    await createLibraryViaWizard(window, { name: 'Weights library' });
    await skipUnlessChannels(window, testInfo, CHANNELS);
    const total = ctx.library!.manifest!.files.length;
    await waitForScan(window, total);
    await expect(window.getByTestId('scan-status')).toHaveAttribute('data-state', 'done', { timeout: 180_000 });
    await waitClaudeReady(window);
    await enableAiWholeLibrary(window);

    // The deep model is the Opus entry of the models: add it when the library has none.
    const cfg = await ipcData<Config>(window, 'library:getConfig', {});
    if (!cfg.ai.models.some((m) => /opus/i.test(m.id))) {
      await ipcData(window, 'library:setConfig', { patch: { ai: { models: [...cfg.ai.models, { id: 'claude-opus-5-5', label: 'Opus 5.5', inputPerMTok: 4, outputPerMTok: 20 }] } } });
    }

    // One paper; tags named after words of its title are candidates the mock reuses (the weighted groups of the review).
    await window.getByTestId('nav-library').click();
    await rows(window).first().click();
    if (!(await window.getByTestId('detail-pane').isVisible())) await window.getByTestId('detail-toggle').click();
    const panel = window.getByTestId('doc-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const docId = (await panel.getAttribute('data-doc-id'))!;
    const doc = await ipcData<Doc>(window, 'documents:get', { docId });
    const words = [...new Set((doc.title ?? '').split(/[^A-Za-z]+/).filter((w) => w.length >= 5))].slice(0, 3);
    expect(words.length).toBeGreaterThan(0);
    const tax = await ipcData<TaxView>(window, 'taxonomy:get', {});
    await ipcData(window, 'taxonomy:apply', { expectedRevision: tax.revision, ops: words.map((label) => ({ op: 'create', label })) });

    // 1. "Deepen the tags with Opus": the estimate is visible before the confirmation.
    await panel.getByTestId('doc-more').click();
    await window.getByTestId('doc-tagging-deep').click();
    const dialog = window.getByTestId('job-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByTestId('job-tagging-estimate')).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByTestId('tagging-model')).toContainText('Opus');
    await expect(dialog.getByTestId('tagging-to-send')).toContainText('1');
    await expect(dialog.getByTestId('tagging-cost')).toBeVisible();
    await expect(dialog.getByTestId('job-model')).toHaveCount(0);
    await dialog.getByTestId('job-confirm').click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });

    // 2. The run in Activity, then the review.
    await openActivity(window);
    const row = window.getByTestId('tagging-indicator');
    await expect(row).toHaveAttribute('data-state', 'done', { timeout: 120_000 });
    await row.getByTestId('tagging-review').click();
    await expect(window.getByTestId('review-view')).toBeVisible({ timeout: 30_000 });

    // 3. Weighted groups with step names, and the details with an excerpt from the text.
    const tagItem = window.locator(`[data-testid="review-item"][data-field="tags"][data-doc-id="${docId}"]`);
    await expect(tagItem).toBeVisible({ timeout: 30_000 });
    expect(await tagItem.getByTestId('review-weight-group').count()).toBeGreaterThan(0);
    const details = tagItem.getByTestId('review-tag-details');
    await details.locator('summary').click();
    await expect(details.getByTestId('review-tag-detail-row').first()).toContainText('«');

    // 4. More than 20 new tags: one unchecked, the rest accepted.
    const newItem = window.locator(`[data-testid="review-item"][data-field="newTags"][data-doc-id="${docId}"]`);
    await expect(newItem).toBeVisible();
    const newRows = newItem.getByTestId('review-newtag');
    const proposed = await newRows.count();
    expect(proposed).toBeGreaterThan(20);
    await expect(newRows.first().getByTestId('review-newtag-weight')).not.toBeEmpty();
    await newRows.nth(1).getByTestId('review-newtag-keep').uncheck();
    await newItem.getByTestId('review-accept').click();
    await expect(newItem).toHaveCount(0, { timeout: 30_000 });
    const after = await ipcData<Doc>(window, 'documents:get', { docId });
    expect(after.ai.suggestedNewTags?.review.status).toBe('edited');
    expect(after.ai.suggestedNewTags?.value).toHaveLength(proposed - 1);
    expect(after.tags.length).toBeGreaterThanOrEqual(proposed - 1);

    // The originals were never touched.
    const diff = await ctx.library!.diff();
    expect([...diff.added, ...diff.removed, ...diff.modified, ...diff.touched]).toEqual([]);
  } finally {
    await ctx?.close();
  }
});
