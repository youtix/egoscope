// The labels of the values of the sets of glossary section 4.1 that are not state sets
// (the sets that `states.ts` reads are the ones named `…Status`), by the glossary's type
// name, with the UI label of each value in the order of its table. A value whose UI label
// the glossary leaves out ("—", or a note in parentheses) is never shown, so it has none
// here. A set joins this table when a screen first shows it, in the pull request of that
// screen, as a fixed sentence joins its `sentences/` file: the table does not hold all
// the sets of section 4.1 at once.
import { labelReader } from './states';

import type { FillArgs } from './template';

/** Each set of glossary section 4.1 that a screen shows, by its type name, and its values: code value, UI label. */
export const VALUE_LABELS = {
  // --- Event taxonomy ------------------------------------------------------------
  EventTypeOrigin: [
    ['scoping', 'Scoping'],
    ['exploration', 'Exploration'],
    ['detection', 'Detection'],
  ],

  // --- Automatic tracking and validation ------------------------------------------
  CaseCategory: [
    ['confirmed', 'Confirmed'],
    ['refuted', 'Refuted'],
    ['neutral', 'Neutral'],
    ['no_forecast', 'No forecast'],
  ],
  PostTipOffDecisionEffect: [
    ['exit', 'Left the counts'],
    ['entry', 'Entered the counts'],
    ['measured_game_change', 'Measured game changed'],
  ],
} as const;

/** A set of glossary section 4.1 that a screen shows, by its type name: `'EventTypeOrigin'`. */
export type ValueSet = keyof typeof VALUE_LABELS;

type Entry<S extends ValueSet> = (typeof VALUE_LABELS)[S][number];

/** A value of `S` that the application shows, by its stored code value: `'scoping'`. */
export type SetValue<S extends ValueSet> = Entry<S>[0];

type ValueText<S extends ValueSet, V extends SetValue<S>> = Extract<
  Entry<S>,
  readonly [V, string]
>[1];

const readLabel = labelReader(VALUE_LABELS, 'value');

/**
 * The one English label of a value of a set that is not a state set (VUE-08, TAX-15):
 * "Scoping" for the origin `scoping` of an event type. A label with a placeholder takes
 * its value already written, as `label` does.
 */
export function valueLabel<S extends ValueSet, V extends SetValue<S>>(
  set: S,
  value: V,
  ...values: FillArgs<ValueText<S, V>>
): string {
  return readLabel(set, value, values);
}
