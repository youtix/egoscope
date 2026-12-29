'use client';

import { useState } from 'react';

import type { ReactElement, ReactNode } from 'react';

export type MergeKeptProps = Readonly<{
  /** The chosen types and their form, when this read of the address still finds the choice to hold. */
  chosen: ReactElement | undefined;
  /** What the screen shows for an address whose choice never held: the first step. */
  children: ReactNode;
}>;

/**
 * The chosen types and the form of their merge, kept through every later read of the same
 * address (TAX-27, IHM-04): the route is read again whenever the owner returns to the app, and
 * a merge, or a change made elsewhere, leaves a type that is no longer validated, whose reason
 * would otherwise replace the result, or the sheet being typed, by the first step. Its key, the
 * choice of the address, lets another choice start afresh; a reload shows what the address now
 * gives.
 */
export function MergeKept({ chosen, children }: MergeKeptProps): ReactNode {
  const [last, setLast] = useState(chosen);
  if (chosen !== undefined && chosen !== last) {
    setLast(chosen);
  }
  return chosen ?? last ?? children;
}
