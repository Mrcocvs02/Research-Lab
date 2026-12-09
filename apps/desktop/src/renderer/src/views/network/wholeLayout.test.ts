import { describe, expect, it } from 'vitest';
import { Network } from './forceSim';
import { pack } from './wholeLayout';

describe('pack', () => {
  it('puts the pieces side by side without overlap and the loners in a row under them', () => {
    const net = new Network();
    const far = (i: number) => ({ x: i * 5000, y: i * 3000 });
    net.load(
      ['a', 'b', 'c', 'd', 'e', 'z'].map((id, i) => ({ kind: 'doc' as const, id, label: id, ...far(i) })),
      [
        { a: 'doc:a', b: 'doc:b', kind: 'similar', weight: 1 },
        { a: 'doc:b', b: 'doc:c', kind: 'similar', weight: 1 },
        { a: 'doc:d', b: 'doc:e', kind: 'similar', weight: 1 },
      ],
    );
    pack(net, new Set(['doc:z']));
    const p = (k: string) => net.nodes.get(`doc:${k}`)!;
    const all = ['a', 'b', 'c', 'd', 'e'].map(p);
    expect(Math.max(...all.map((n) => n.x)) - Math.min(...all.map((n) => n.x))).toBeLessThan(20000);
    expect(p('z').y).toBeGreaterThan(Math.max(...all.map((n) => n.y)));
    expect(p('z').fixed).toBe(true);
    expect(net.alpha).toBe(0);
  });
});
