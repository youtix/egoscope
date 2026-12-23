// The precedence of each event of an evaluation (IMP-18, SEN-44, CL-IMP-17, CL-SEN-05,
// CL-SEN-07): the class that its case's attachment used, which the recalculation stores in
// `events.precedence`, never a second classification.

import { isDecidedBeforeWalk } from './case-state';

import type { Precedence } from '../measured-game/precedence';
import type { PlayerEventId } from '../types';
import type { CaseStateInput } from './case-state';

/** An event with the precedence that its case was decided with, null when it has none. */
type EventWithPrecedence = Readonly<{ eventId: PlayerEventId; precedence: Precedence | null }>;

/** The entry of one historical event in the map of an evaluation's precedences. */
type PrecedenceEntry = readonly [PlayerEventId, Precedence];

/**
 * The precedence of the event of `input` (IMP-18, SEN-44, CL-IMP-17, CL-SEN-05,
 * CL-SEN-07): none when its attachment has none, as for a calendar-derived or a detected
 * event; to verify when a rule before the walk decides its case (CL-SEN-05 steps 2 to 5),
 * since the case did not use the attachment and its game dates are not known; otherwise
 * the attachment's own, uncertain after its one shift included, and to verify while the
 * walk reaches no game and no source precedes the first one.
 */
export function eventPrecedence(input: CaseStateInput): Precedence | null {
  const { precedence } = input.attachment;
  if (precedence === null) {
    return null;
  }
  return isDecidedBeforeWalk(input) ? 'to_verify' : precedence;
}

/**
 * The entries of the `events` that have a precedence (IMP-18, CL-IMP-17), each with its
 * event, in their order: those of an evaluation's historical events.
 */
export function precedenceEntries(
  events: readonly EventWithPrecedence[],
): readonly PrecedenceEntry[] {
  return events.flatMap(({ eventId, precedence }): readonly PrecedenceEntry[] =>
    precedence === null ? [] : [[eventId, precedence]],
  );
}
