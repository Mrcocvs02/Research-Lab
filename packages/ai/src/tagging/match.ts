/**
 * Reuse-first matching of tagging v2 (D-580), the rule of the reference taxonomy builder: a tag joins an existing node only when the
 * LABEL of one side equals the label or an alias of the other (normalised by `nameKey`). Two tags that only share an alias do not
 * merge (often a class and an instance listed as its synonym). No similarity threshold, no other case. Pure.
 */

/** Lower case, accents and punctuation removed, spaces collapsed. */
export function nameKey(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The part of a taxonomy node matching needs. */
export interface MatchNode {
  id: string;
  label: string;
  aliases: readonly string[];
  status?: string | undefined;
}

/** A tag as it comes from the model or an annotation file. */
export interface MatchTag {
  label: string;
  synonyms: readonly string[];
}

export interface NodeIndex {
  /** Key of a label -> node id (the first live node with that label). */
  label: Map<string, string>;
  /** Key of an alias -> node id (the first live node with that alias). */
  alias: Map<string, string>;
}

/** Index of the live nodes (deprecated ones are never reused). */
export function indexNodes(nodes: readonly MatchNode[]): NodeIndex {
  const label = new Map<string, string>();
  const alias = new Map<string, string>();
  for (const n of nodes) {
    if (n.status === 'deprecated') continue;
    const k = nameKey(n.label);
    if (k && !label.has(k)) label.set(k, n.id);
    for (const a of n.aliases) {
      const ka = nameKey(a);
      if (ka && !alias.has(ka)) alias.set(ka, n.id);
    }
  }
  return { label, alias };
}

/** Adds a node to an index (a node created during the same import is reused by the tags that follow). */
export function addToIndex(index: NodeIndex, n: MatchNode): void {
  const k = nameKey(n.label);
  if (k && !index.label.has(k)) index.label.set(k, n.id);
  for (const a of n.aliases) {
    const ka = nameKey(a);
    if (ka && !index.alias.has(ka)) index.alias.set(ka, n.id);
  }
}

/**
 * The existing node a tag is, or null: its label equals a node's label, or its label equals a node's alias, or a node's label equals
 * one of its synonyms (in this order).
 */
export function matchTag(t: MatchTag, index: NodeIndex): string | null {
  const k = nameKey(t.label);
  if (k) {
    const byLabel = index.label.get(k) ?? index.alias.get(k);
    if (byLabel !== undefined) return byLabel;
  }
  for (const s of t.synonyms) {
    const id = index.label.get(nameKey(s));
    if (id !== undefined) return id;
  }
  return null;
}

/** True when two tags of the same answer are the same tag by the reuse-first rule. */
export function sameTag(a: MatchTag, b: MatchTag): boolean {
  const ka = nameKey(a.label);
  const kb = nameKey(b.label);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  return a.synonyms.some((s) => nameKey(s) === kb) || b.synonyms.some((s) => nameKey(s) === ka);
}

/** Groups the duplicates of one answer: `into[i]` is the index of the first tag that tag `i` is the same as (itself when none). */
export function dedupeIndex(tags: readonly MatchTag[]): number[] {
  const into: number[] = [];
  for (let i = 0; i < tags.length; i++) {
    let target = i;
    for (let j = 0; j < i; j++) {
      if (sameTag(tags[j]!, tags[i]!)) {
        target = into[j]!;
        break;
      }
    }
    into.push(target);
  }
  return into;
}
