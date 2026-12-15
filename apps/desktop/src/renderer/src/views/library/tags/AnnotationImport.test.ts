// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { LibraryEventsProvider } from '../../../lib/events';
import { callsTo, setHandlers } from '../../../testing/mockRl';
import AnnotationImport from './AnnotationImport';

vi.mock('../../../lib/rl', async () => (await import('../../../testing/mockRl')).rlModule);

const counts = (matched: number) => ({ files: 3, invalid: [{ file: 'bad.json', reason: 'json' }], matched, unmatched: [{ file: 'x.json', paperId: 'arxiv:0000.00000', reason: 'none' }], newTags: 4, reusedTags: 2, alreadyPresent: 1, nodesToCreate: 3 });

function setup(matched: number, changeId: string | null) {
  setHandlers({
    'dialog:chooseFolder': () => ({ path: '/data/annotations/run-3', name: 'annotations' }),
    'tagging:importPreview': () => counts(matched),
    'tagging:import': () => ({ ...counts(matched), changeId, documentsChanged: changeId ? 2 : 0, createdNodeIds: changeId ? ['n1', 'n2'] : [] }),
    'history:undo': () => ({ summary: 'import' }),
  });
  const onSort = vi.fn();
  const onClose = vi.fn();
  render(createElement(LibraryEventsProvider, null, createElement(AnnotationImport, { onClose, onSort })));
  return { onSort, onClose };
}
const confirm = () => screen.getByTestId('annot-confirm') as HTMLButtonElement;

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => cleanup());

describe('annotation import dialog (D-594)', () => {
  it('previews without importing; Import stays off with no paper matched', async () => {
    setup(0, null);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('annot-choose-folder'));
    await screen.findByTestId('annot-preview');
    expect(callsTo('dialog:chooseFolder')).toEqual([expect.objectContaining({ purpose: 'resource-folder' })]);
    expect(callsTo('tagging:importPreview')).toEqual([{ paths: ['/data/annotations/run-3'] }]);
    expect(screen.getByTestId('annot-matched').textContent).toBe('Documents matched: 0');
    expect(screen.getByText('…/annotations/run-3')).toBeTruthy();
    expect(screen.getByTestId('annot-unmatched').textContent).toContain('x.json · arxiv:0000.00000 · no document');
    expect(screen.getByTestId('annot-invalid').textContent).toContain('bad.json · Invalid JSON');
    expect(confirm().disabled).toBe(true);
    expect(callsTo('tagging:import')).toEqual([]);
  });

  it('imports, reports, undoes the change and offers to sort the new concepts', async () => {
    const { onSort } = setup(2, 'chg-1');
    fireEvent.click(screen.getByTestId('annot-choose-folder'));
    await waitFor(() => expect(confirm().disabled).toBe(false));
    expect(screen.getByTestId('annot-new').textContent).toBe('New tag assignments, to new concepts: 4');
    fireEvent.click(confirm());
    expect((await screen.findByTestId('annot-report')).textContent).toBe('Documents changed: 2 · concepts created: 2');
    fireEvent.click(screen.getByTestId('annot-sort'));
    expect(onSort).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('annot-undo'));
    await waitFor(() => expect(callsTo('history:undo')).toEqual([{ changeId: 'chg-1' }]));
    expect(await screen.findByText('Import undone')).toBeTruthy();
  });

  it('says there is nothing to change when the files were already imported (changeId null)', async () => {
    setup(2, null);
    fireEvent.click(screen.getByTestId('annot-choose-folder'));
    await waitFor(() => expect(confirm().disabled).toBe(false));
    fireEvent.click(confirm());
    expect((await screen.findByTestId('annot-report')).textContent).toBe('Nothing to change: these files were already imported');
    expect(screen.queryByTestId('annot-undo')).toBeNull();
    expect(screen.queryByTestId('annot-sort')).toBeNull();
  });
});
