import { definition } from '@/lib/wording';

import type { CaseListLabel } from '@/lib/ui';
import type { DefinedTerm } from '@/lib/wording';

/** Whether a term's label is plain: false at its first label in the block, true after (IHM-15, CL-IHM-26). */
export type IsPlain = (term: DefinedTerm) => boolean;

/**
 * The tracker of the terms labeled so far in one render of a block, which every part of
 * the block shares, so that a term opens its definition at its first label in the block
 * alone, whichever part writes it (IHM-15, CL-IHM-26).
 */
export function firstLabels(): IsPlain {
  const shown = new Set<DefinedTerm>();
  return (term) => {
    const isPlain = shown.has(term);
    shown.add(term);
    return isPlain;
  };
}

/**
 * The label of `term`, in the glossary's words unless `text` gives another form, plain
 * once the block's tracker has seen the term (IHM-15, CL-IHM-26).
 */
export function termLabel(
  term: DefinedTerm,
  isPlain: IsPlain,
  text = definition(term).label,
): CaseListLabel {
  return { text, term, plain: isPlain(term) };
}
