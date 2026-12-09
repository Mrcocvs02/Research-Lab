import type { Network, NetNode } from './forceSim';
import { REST } from './forceSim';
import { boundsOf } from './geometry';

/**
 * Packs the connected pieces of the settled layout in rows, the biggest first, so that small pieces do not drift far away,
 * and puts the papers without links in a grid under them (held there). Stops the simulation.
 */
export function pack(net: Network, isolated: ReadonlySet<string>): void {
  const seen = new Set<string>();
  const pieces: NetNode[][] = [];
  for (const n of net.nodes.values()) {
    if (seen.has(n.key) || isolated.has(n.key)) continue;
    const piece: NetNode[] = [];
    const stack = [n.key];
    seen.add(n.key);
    while (stack.length > 0) {
      const k = stack.pop()!;
      piece.push(net.nodes.get(k)!);
      for (const m of net.neighbors(k)) if (!seen.has(m)) seen.add(m) && stack.push(m);
    }
    pieces.push(piece);
  }
  pieces.sort((a, b) => b.length - a.length);
  const gap = REST * 0.9;
  const boxes = pieces.map((p) => {
    const b = boundsOf(p.map((n) => n.x), p.map((n) => n.y), p.length);
    return { p, b, w: b.maxX - b.minX + gap, h: b.maxY - b.minY + gap };
  });
  const rowW = Math.max(boxes[0]?.w ?? 0, Math.sqrt(boxes.reduce((s, b) => s + b.w * b.h, 0)) * 1.3);
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const b of boxes) {
    if (x > 0 && x + b.w > rowW) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    for (const n of b.p) {
      n.x += x - b.b.minX;
      n.y += y - b.b.minY;
    }
    x += b.w;
    rowH = Math.max(rowH, b.h);
  }
  const loners = [...net.nodes.values()].filter((n) => isolated.has(n.key)).sort((a, b) => a.label.localeCompare(b.label));
  const step = REST * 1.6;
  const cols = Math.max(1, Math.floor(Math.max(rowW, step) / step));
  const top = y + rowH + REST * 0.4;
  loners.forEach((n, i) => {
    n.x = (i % cols) * step;
    n.y = top + Math.floor(i / cols) * REST * 0.7;
    n.vx = 0;
    n.vy = 0;
    n.fixed = true;
  });
  net.alpha = 0;
}
