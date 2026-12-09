import { cp } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, realLibrarySkipReason, type LaunchedApp } from './helpers/launch';
import { createLibraryViaWizard } from './helpers/phase1';

// The whole paper network (D-600..D-606) on a copy of the real library: loading, focus, Esc, a local drag, the legend.

interface Probe {
  id: string;
  key: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  fixed: boolean;
  nb: string[];
}

const probe = (w: Page): Promise<Probe[]> => w.evaluate(() => (window as unknown as { __rlWholeProbe: () => unknown }).__rlWholeProbe()) as Promise<Probe[]>;

test.describe('whole network on the real library copy', () => {
  test.skip(!!realLibrarySkipReason(), realLibrarySkipReason() ?? '');
  test.setTimeout(600_000);

  let ctx: LaunchedApp;
  test.afterEach(async () => {
    await ctx?.close();
  });

  test('loads, focuses, releases, drags locally and lights a group', async () => {
    ctx = await launchApp({ library: 'real', dialogPath: true, offline: true });
    const w = ctx.window;
    // The copy leaves the data folder out; the tags the network needs live there, so the copy gets the source's own.
    await cp(path.join(process.env.RL_FIXTURE_LIBRARY!, '.lab'), path.join(ctx.library!.root, '.lab'), { recursive: true });
    await createLibraryViaWizard(w, { name: 'Copy' });
    await w.getByTestId('nav-map').click();
    await w.getByTestId('net-tab-whole').click();
    const c = w.getByTestId('whole-canvas');
    await expect
      .poll(
        async () => {
          const build = w.getByTestId('graph-build-empty');
          if (await build.isVisible()) await build.click();
          return (await c.isVisible()) && (await c.getAttribute('data-loading')) === 'false' ? Number(await c.getAttribute('data-nodes')) : 0;
        },
        { timeout: 400_000, intervals: [1000] },
      )
      .toBeGreaterThan(10);
    expect(Number(await c.getAttribute('data-groups'))).toBeGreaterThan(1);
    await w.waitForTimeout(1500);

    const box = (await c.boundingBox())!;
    const inside = (n: Probe, m = 80) => n.sx > box.x + m && n.sx < box.x + box.width - m && n.sy > box.y + m && n.sy < box.y + box.height - m;
    const nodes = (await probe(w)).filter((n) => n.nb.length > 0 && inside(n));
    const hub = nodes.sort((a, b) => b.nb.length - a.nb.length)[0]!;

    // A click focuses the paper; Esc releases it.
    await w.mouse.click(hub.sx, hub.sy);
    await expect(c).toHaveAttribute('data-focus', hub.id);
    await c.press('Escape');
    await expect(c).toHaveAttribute('data-focus', '');

    // A drag moves the paper and pins it, selects nothing and leaves a far paper where it was.
    const before = await probe(w);
    const near = new Set([hub.key, ...hub.nb, ...hub.nb.flatMap((k) => before.find((n) => n.key === k)?.nb ?? [])]);
    const far = before.filter((n) => !near.has(n.key)).sort((a, b) => Math.hypot(b.x - hub.x, b.y - hub.y) - Math.hypot(a.x - hub.x, a.y - hub.y))[0]!;
    const h0 = before.find((n) => n.key === hub.key)!;
    await w.mouse.move(h0.sx, h0.sy);
    await w.mouse.down();
    for (let i = 1; i <= 12; i++) await w.mouse.move(h0.sx + 5 * i, h0.sy + 3 * i);
    await w.mouse.up();
    await w.waitForTimeout(2500);
    const after = await probe(w);
    const h1 = after.find((n) => n.key === hub.key)!;
    const f1 = after.find((n) => n.key === far.key)!;
    expect(Math.hypot(h1.x - h0.x, h1.y - h0.y)).toBeGreaterThan(10);
    expect(h1.fixed).toBe(true);
    expect(Math.hypot(f1.x - far.x, f1.y - far.y)).toBeLessThan(0.5);
    await expect(c).toHaveAttribute('data-focus', '');

    // The legend holds a group lit (with many groups its list starts folded).
    const fold = w.locator('.whole-groups-box');
    if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
    const g = w.getByTestId('whole-group').first();
    await g.click();
    await expect(g).toHaveAttribute('aria-pressed', 'true');
    await c.press('Escape');
    await expect(g).toHaveAttribute('aria-pressed', 'false');
  });
});
