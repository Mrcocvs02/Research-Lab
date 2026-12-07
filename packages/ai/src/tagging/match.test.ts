import { describe, expect, it } from 'vitest';
import { dedupeIndex, indexNodes, matchTag, nameKey } from './match.js';
import { buildProposals, cleanTags } from './proposals.js';

const nodes = [
  { id: 'mps', label: 'Matrix product state', aliases: ['MPS'] },
  { id: 'nonclifford', label: 'Non-Clifford gates', aliases: ['CCZ gate'] },
  { id: 'old', label: 'Retired tag', aliases: [], status: 'deprecated' },
];
const idx = indexNodes(nodes);
const t = (label: string, synonyms: string[] = []) => ({ label, synonyms });

describe('nameKey', () => {
  it('drops case, accents, punctuation and extra spaces', () => {
    expect(nameKey('  Rényi   Entropy-based, ')).toBe('renyi entropy based');
  });
});

describe('matchTag (reuse first)', () => {
  it('label = label', () => expect(matchTag(t('matrix product  state'), idx)).toBe('mps'));
  it('label = alias', () => expect(matchTag(t('MPS'), idx)).toBe('mps'));
  it('a synonym equal to the label of a node', () => expect(matchTag(t('Tensor train', ['Matrix product state']), idx)).toBe('mps'));
  it('a shared alias alone does NOT merge (class and instance)', () => expect(matchTag(t('Multi-control Z gate', ['CCZ gate']), idx)).toBeNull());
  it('never reuses a deprecated node', () => expect(matchTag(t('Retired tag'), idx)).toBeNull());
});

describe('duplicates inside one answer', () => {
  it('merge by the same rule, never by a shared synonym only', () => {
    expect(dedupeIndex([t('Matrix product state', ['MPS']), t('MPS'), t('Multi-control Z gate', ['CCZ gate']), t('Toffoli gate', ['CCZ gate'])])).toEqual([0, 0, 2, 3]);
  });

  it('keep the best relevance and one proposal per node', () => {
    const c = cleanTags(
      [
        { label: 'Matrix product state', relevance: 0.4, synonyms: [] },
        { label: 'mps', relevance: 0.8, synonyms: [] },
        { label: 'Quantum circuits', relevance: 0.6, synonyms: ['circuits'] },
      ],
      null,
    );
    expect(c.merged).toBe(0); // two labels of one node are not duplicates of each other: they meet on the node
    const p = buildProposals(c.tags, nodes, { model: 'claude-sonnet-5-5', at: '2026-01-02T03:04:05.000Z' });
    expect(p.tagIds).toEqual(['mps']);
    expect(p.scores[0]).toMatchObject({ id: 'mps', weight: 0.8, meta: { model: 'claude-sonnet-5-5' } });
    expect(p.newTags.map((n) => n.label)).toEqual(['Quantum circuits']);
    expect(p.newTags[0]).toMatchObject({ weight: 0.6, aliases: ['circuits'], parentId: null });
  });

  it('resolve broader to an existing node or to a new tag of the same answer', () => {
    const c = cleanTags(
      [
        { label: 'Tensor networks', relevance: 0.6 },
        { label: 'Matrix product state', relevance: 1, broader: 'Tensor networks' },
        { label: 'Canonical form', relevance: 0.4, broader: 'matrix product state' },
        { label: 'Self loop', relevance: 0.2, broader: 'Self loop' },
      ],
      null,
    );
    expect(c.droppedBroader).toBe(1);
    const p = buildProposals(c.tags, nodes, { model: 'm', at: '2026-01-02T03:04:05.000Z', present: [] });
    expect(p.scores[0]).toMatchObject({ id: 'mps', broaderLabel: 'Tensor networks' });
    expect(p.newTags.find((n) => n.label === 'Canonical form')).toMatchObject({ parentId: 'mps' });
    expect(p.newTags.find((n) => n.label === 'Self loop')?.parentId).toBeNull();
  });

  it('leave out tags the paper already carries', () => {
    const c = cleanTags([{ label: 'MPS', relevance: 0.8 }], null);
    expect(buildProposals(c.tags, nodes, { model: 'm', at: '2026-01-02T03:04:05.000Z', present: ['mps'] })).toMatchObject({ tagIds: [], alreadyPresent: 1 });
  });
});
