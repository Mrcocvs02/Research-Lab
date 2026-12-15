// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaperNetworkEdge, PaperNetworkResult } from '@rl/core';
import i18n, { loadStrings } from '../../i18n';
import { NetworkReasons } from './NetworkReasons';

const app = vi.hoisted(() => ({ config: { graph: { paperNetwork: 'auto' } } }));
vi.mock('../../state/app-context', () => ({ useApp: () => ({ activeLibraryId: 'lib', config: app.config }) }));

const reason = (name: string, relevance: [number, number], anchor = false) => ({ conceptId: `c-${name}`, name, relevance, papersWithIt: 3, anchor });
const edge = (source: string, target: string, strength: PaperNetworkEdge['strength'], score: number, reasons = [reason('Quantum walks', [1, 0.8], true)]): PaperNetworkEdge => ({ source, target, score, strength, displayWeight: 0.5, belowFloor: false, sharedConcepts: reasons.length, reasons });
const result = (over: Partial<PaperNetworkResult>): PaperNetworkResult => ({ mode: 'tags', edges: [], isolated: [], floor: 0.05, papers: 10, cached: true, ...over });

let answer: PaperNetworkResult;
const asked: unknown[] = [];

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadStrings(['network']);
  asked.length = 0;
  (window as unknown as { rlBridge: unknown }).rlBridge = {
    invokeRaw: async (channel: string, payload: unknown) => {
      if (channel === 'graph:network') {
        asked.push(payload);
        return { ok: true, data: answer };
      }
      return { ok: true, data: { title: `Title of ${(payload as { docId: string }).docId}` } };
    },
    subscribe: () => () => {},
  };
});
afterEach(cleanup);

describe('NetworkReasons (D-588)', () => {
  it('groups the neighbours by strength, best score first, with both relevances and their key, no anchor mark, the whole library', async () => {
    answer = result({ edges: [edge('p', 'w1', 'weak', 0.1), edge('s1', 'p', 'strong', 0.3, [reason('Spin chains', [0.6, 1])]), edge('p', 's2', 'strong', 0.5), edge('p', 'm1', 'moderate', 0.2)] });
    render(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    expect(await screen.findByTestId('net-reasons')).toBeTruthy();
    expect(asked).toEqual([{ paper: 'p' }]);
    expect(screen.getByTestId('net-reasons-scope').textContent).toBe('In the network of the whole library');
    const rows = screen.getAllByTestId('net-reason-row');
    expect(rows.map((r) => [r.dataset['docId'], r.dataset['strength']])).toEqual([['s2', 'strong'], ['s1', 'strong'], ['m1', 'moderate'], ['w1', 'weak']]);
    const [anchored, other] = [rows[0]!, rows[1]!].map((r) => r.querySelector('[data-testid="net-reason-concept"]')!);
    expect(anchored!.getAttribute('aria-label')).toBe('Quantum walks: relevance 1.0 here and 0.8 in the other document; in 3 documents');
    expect(anchored!.getAttribute('data-anchor')).toBe('true');
    expect(anchored!.textContent).toBe('Quantum walks 1.0 · 0.8 · in 3 documents');
    expect(screen.getByTestId('net-reasons-key').textContent).toBe('Numbers: relevance of the concept here · in the other document');
    // "Here" is the paper of the panel, also when it is the target of the edge.
    expect(other!.getAttribute('aria-label')).toBe('Spin chains: relevance 1.0 here and 0.6 in the other document; in 3 documents');
    // The group heading says the strength: no badge repeats it on each row.
    expect(rows[0]!.querySelector('.badge')).toBeNull();
  });

  it('asks again when the setting of the paper network changes', async () => {
    answer = result({ edges: [edge('p', 'x', 'strong', 0.5)] });
    const view = render(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    app.config = { graph: { paperNetwork: 'tags' } };
    view.rerender(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    app.config = { graph: { paperNetwork: 'auto' } };
  });

  it('says when the network is not ready, or when the paper has no link', async () => {
    answer = result({ pending: true });
    render(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    expect(await screen.findByTestId('net-reasons-pending')).toBeTruthy();
    cleanup();
    answer = result({});
    render(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    expect(await screen.findByTestId('net-reasons-none')).toBeTruthy();
    expect(screen.getByTestId('net-reasons-scope')).toBeTruthy();
  });

  it('is hidden when the library uses the textual similarity', async () => {
    answer = result({ mode: 'text', edges: [edge('p', 'x', 'strong', 0.5)] });
    render(createElement(NetworkReasons, { docId: 'p', onOpen: () => {} }));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId('net-reasons')).toBeNull();
  });
});
