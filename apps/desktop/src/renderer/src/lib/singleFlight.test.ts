import { describe, expect, it } from 'vitest';
import { singleFlight } from './singleFlight';
import { findSameName, nameKey } from './validate';

describe('singleFlight (double submit guard)', () => {
  it('drops a second call while the first runs, then accepts the next one', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const states: boolean[] = [];
    const run = singleFlight(
      () => {
        calls++;
        return new Promise<void>((r) => (release = r));
      },
      (b) => states.push(b),
    );
    const first = run();
    void run(); // the double click
    expect(calls).toBe(1);
    release();
    await first;
    const third = run();
    expect(calls).toBe(2);
    release();
    await third;
    expect(states.slice(0, 2)).toEqual([true, false]);
  });

  it('frees the guard when the call fails', async () => {
    let calls = 0;
    const run = singleFlight(async () => {
      calls++;
      throw new Error('no');
    });
    await expect(run()).rejects.toThrow('no');
    await expect(run()).rejects.toThrow('no');
    expect(calls).toBe(2);
  });
});

describe('findSameName (duplicate name check)', () => {
  const items = [{ name: 'Machine learning' }, { name: 'Wave  functions' }];
  it('ignores case, outer and repeated spaces', () => {
    expect(findSameName('  machine LEARNING ', items, (x) => x.name)).toBe(items[0]);
    expect(findSameName('wave functions', items, (x) => x.name)).toBe(items[1]);
  });
  it('finds nothing for a new or empty name', () => {
    expect(findSameName('Machine learnings', items, (x) => x.name)).toBeUndefined();
    expect(findSameName('   ', [{ name: '' }], (x) => x.name)).toBeUndefined();
  });
  it('treats composed and decomposed accents as the same', () => {
    expect(nameKey('Caffè')).toBe(nameKey('Caffè'));
  });
});
