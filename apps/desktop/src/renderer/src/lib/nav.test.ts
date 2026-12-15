// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { NAV_SIDEBAR_IDS, NAV_VIEW_OF } from '@rl/core';
import { NAV_ORDER, NavProvider, sameLocation, useNav } from './nav';

describe('navigation', () => {
  it('follows the sidebar order of the contracts (Alt+1..5)', () => {
    expect(NAV_ORDER.map((n) => n.id)).toEqual([...NAV_SIDEBAR_IDS]);
    expect(NAV_ORDER.map((n) => n.view)).toEqual(NAV_SIDEBAR_IDS.map((id) => NAV_VIEW_OF[id]));
  });
  it('compares places', () => {
    expect(sameLocation({ view: 'review', tab: 'files' }, { view: 'review', tab: 'files' })).toBe(true);
    expect(sameLocation({ view: 'review', tab: 'files' }, { view: 'review', tab: 'proposals' })).toBe(false);
  });
});

describe('one history with the steps of a view (D-633)', () => {
  it('Back and Forward walk the inner steps first, then the places of the window', () => {
    const { result } = renderHook(() => useNav(), { wrapper: ({ children }: { children: ReactNode }) => createElement(NavProvider, null, children) });
    act(() => result.current.navigate({ view: 'map' }));
    // The Map has three steps (Overview, Whole network, a paper), at the last one.
    let at = 2;
    const publish = (): void => result.current.setInner({ canBack: at > 0, canForward: at < 2, back: () => (at--, publish()), forward: () => (at++, publish()) });
    act(publish);
    expect(result.current.canBack).toBe(true);
    act(() => result.current.back());
    act(() => result.current.back());
    expect([at, result.current.loc.view]).toEqual([0, 'map']);
    act(() => result.current.back());
    expect(result.current.loc.view).toBe('library');
    // The Map goes away with the window; coming back it publishes its steps again.
    act(() => result.current.setInner(null));
    act(() => result.current.forward());
    expect(result.current.loc.view).toBe('map');
    act(publish);
    expect(result.current.canForward).toBe(true);
    act(() => result.current.forward());
    expect(at).toBe(1);
  });
});
