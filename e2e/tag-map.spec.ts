import { expect, test, type Page } from '@playwright/test';
import { importFixtureAnnotations, writeFixtureAnnotations } from './helpers/annotations';
import { launchApp, type LaunchedApp } from './helpers/launch';
import { createLibraryViaWizard, ipcData, waitForScan } from './helpers/phase1';

/**
 * The Map with the paper network (D-587..D-589, D-595), without AI and offline: 22 documents get the weighted concepts of the network
 * parity fixture through an annotation import, the Map opens in blocks on the overview ("strong"), which draws every network edge
 * but the weak only; a paper in focus shows its weak neighbours; the legend and the panel of the paper say the strength and the
 * relevances; the setting "Text only" takes the network edges away. Measured with the e2e-only probe `window.__rlMapProbe`.
 */
const DOCS = 22;

interface Edge {
  a: string;
  b: string;
  kinds: string[];
  weak?: boolean;
  strength?: string;
}
interface Probe {
  nodes: Array<{ id: string; x: number; y: number }>;
  edges: Edge[];
  bundled: Edge[];
  frame: { canvas: { x: number; y: number; w: number; h: number } | null };
}

const probe = (window: Page): Promise<Probe> => window.evaluate(() => (window as unknown as { __rlMapProbe: () => unknown }).__rlMapProbe()) as Promise<Probe>;
const pair = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
const weakOnly = (e: Edge): boolean => e.weak === true && !e.kinds.includes('cites') && !e.kinds.includes('linked');
const drawn = (p: Probe): Edge[] => [...p.edges, ...p.bundled];

test('Map with the paper network: overview without weak edges, weak ones around the focus, legend, reasons, text only', async () => {
  test.setTimeout(600_000);
  let ctx: LaunchedApp | undefined;
  try {
    ctx = await launchApp({ library: { corpus: DOCS }, dialogPath: true, offline: true, env: { RL_E2E: '1', RL_AI_PROVIDER: 'mock' } });
    const { window } = ctx;
    const root = ctx.library!.root;
    await createLibraryViaWizard(window, { name: 'Tag map library' });
    await waitForScan(window, DOCS);
    await expect(window.getByTestId('scan-status')).toHaveAttribute('data-state', 'done', { timeout: 300_000 });

    // The import of the fixture's annotations (one change), then a second import has nothing to change.
    const ids = await writeFixtureAnnotations(root);
    const { result } = await importFixtureAnnotations(window, root, ids);
    expect(result.changeId).not.toBeNull();
    expect(result.documentsChanged).toBe(DOCS);
    const again = await ipcData<{ changeId: string | null; documentsChanged: number }>(window, 'tagging:import', { paths: [root] });
    expect(again.changeId, 'a second import changes nothing').toBeNull();
    expect(again.documentsChanged).toBe(0);

    // Build the model; the Map opens in blocks, on the overview since the library uses the tag network and nothing was chosen.
    await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1920, 1000));
    await window.getByTestId('nav-map').click();
    await window.getByTestId('graph-build-empty').click();
    await expect(window.getByTestId('graph-status')).toHaveAttribute('data-state', 'ready', { timeout: 600_000 });
    await expect(window.getByTestId('map-blocks')).toBeVisible({ timeout: 60_000 });
    await expect(window.getByTestId('map-side')).toBeVisible({ timeout: 15_000 });
    await expect(window.getByTestId('map-edges-mode')).toHaveText('strong', { timeout: 120_000 });
    await expect(window.getByTestId('map-edge-legend-weak')).toBeVisible();
    await expect(window.getByTestId('map-edge-legend-strong')).toBeVisible();
    await expect(window.getByTestId('map-net-mode')).toBeVisible();

    // The overview: no weak-only edge, single or bundled, and every edge of the network that is not weak.
    const net = await ipcData<{ edges: Array<{ source: string; target: string; strength: string }>; mode: string }>(window, 'graph:network', {});
    expect(net.mode).toBe('tags');
    const strongOnes = net.edges.filter((e) => e.strength !== 'weak');
    expect(strongOnes.length).toBeGreaterThan(0);
    await expect.poll(async () => drawn(await probe(window)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    let p = await probe(window);
    expect(drawn(p).filter(weakOnly), 'weak-only edges in the overview').toEqual([]);
    const seen = new Set(drawn(p).map((e) => pair(e.a, e.b)));
    for (const e of strongOnes) expect(seen.has(pair(e.source, e.target)), `${e.strength} edge ${e.source} ${e.target}`).toBe(true);
    for (const e of p.edges.filter((x) => x.kinds.includes('tags'))) expect(['strong', 'moderate', 'weak']).toContain(e.strength);

    // A paper with a weak neighbour (a weak-only edge of the evidence): selected, the edge is drawn.
    const ev = await ipcData<{ edges: Edge[] }>(window, 'graph:evidence', { strictness: 'normal' });
    const weak = ev.edges.find(weakOnly);
    expect(weak, 'a weak-only edge in the evidence').toBeTruthy();
    expect(seen.has(pair(weak!.a, weak!.b))).toBe(false);
    const node = p.nodes.find((n) => n.id === weak!.a)!;
    await window.mouse.click(p.frame.canvas!.x + node.x, p.frame.canvas!.y + node.y);
    await expect(window.getByTestId('net-detail')).toHaveAttribute('data-doc-id', weak!.a);
    await expect.poll(async () => (await probe(window)).edges.some((e) => pair(e.a, e.b) === pair(weak!.a, weak!.b)), { timeout: 15_000 }).toBe(true);

    // The panel of the paper: rows by strength, the relevances in words, the whole library.
    const reasons = window.getByTestId('net-reasons');
    await expect(reasons).toBeVisible({ timeout: 30_000 });
    await expect(reasons.getByTestId('net-reasons-scope')).toHaveText('In the network of the whole library');
    const row = reasons.locator(`[data-testid="net-reason-row"][data-doc-id="${weak!.b}"]`);
    await expect(row).toHaveAttribute('data-strength', 'weak');
    const concept = row.getByTestId('net-reason-concept').first();
    await expect(concept).toHaveAttribute('aria-label', /relevance \d\.\d here and \d\.\d in the other document/);
    await expect(concept).toContainText(/\d\.\d · \d\.\d/);
    for (const s of await reasons.getByTestId('net-reason-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-strength')))) expect(['strong', 'moderate', 'weak']).toContain(s);

    // "Change" leads to the setting; Text only takes the network away from the Map.
    await window.getByTestId('map-net-settings').click();
    const setting = window.getByTestId('config-paper-network');
    await expect(setting).toBeVisible({ timeout: 30_000 });
    await expect(setting).toHaveValue('auto');
    await setting.selectOption('text');
    await expect(setting).toHaveValue('text', { timeout: 15_000 });
    await window.getByTestId('nav-map').click();
    await expect(window.getByTestId('map-edges-mode')).toHaveText('selected', { timeout: 120_000 });
    await expect(window.getByTestId('map-edge-legend-weak')).toHaveCount(0);
    await expect.poll(async () => drawn(await probe(window)).some((e) => e.kinds.includes('tags')), { timeout: 30_000 }).toBe(false);
  } finally {
    await ctx?.close();
  }
});
