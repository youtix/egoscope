import { describe, expect, it } from 'vitest';

import { outcomeMoveOf } from './erase-plan-outcome';

import type { OutcomeMove } from './erase-plan-outcome';
import type { ConcernedSheet } from './erase-plan-rows';
import type { AlertSheetUpdateRow } from './types';

type Outcome = ConcernedSheet['outcomes'][number];

const CASE = 41;
// The erased event, and two others of the sheet, in the order of their ids.
const ERASED = 71;
const NEXT = 72;
const LAST = 73;

/** The outcome of an event, whose id is that of the event plus 100: of the case, with no profile. */
const outcomeOf = (eventId: number, overrides: Partial<Outcome> = {}): Outcome => ({
  outcomeId: eventId + 100,
  eventId,
  caseId: CASE,
  snapshotId: null,
  ...overrides,
});

/** The entry that records the outcome of an event. */
const recordingOf = (
  id: number,
  playerEventId: number,
  overrides: Partial<AlertSheetUpdateRow> = {},
): AlertSheetUpdateRow => ({
  id,
  alertSheetId: 5,
  occurredAt: new Date(Date.UTC(2026, 10, 20, 12)),
  kind: 'outcome_recorded',
  playerEventId,
  alertSheetSectionId: null,
  detail: {},
  ...overrides,
});

/** What moves to the outcome of `eventId`, nothing but for `moved`. */
const moveTo = (eventId: number, moved: Partial<OutcomeMove>): OutcomeMove => ({
  toOutcomeId: eventId + 100,
  toEventId: eventId,
  snapshotId: null,
  updateId: null,
  ...moved,
});

const SHOWN = outcomeOf(ERASED, { snapshotId: 9 });

describe('the outcome of a case that an erased event shares', () => {
  it('[ALE-30] [CL-ALE-25] moves the profile after the game and its entry to the next outcome of the case', () => {
    const updates = [recordingOf(1, ERASED)];

    expect(outcomeMoveOf({ outcomes: [SHOWN, outcomeOf(NEXT)], updates }, ERASED)).toStrictEqual(
      moveTo(NEXT, { snapshotId: 9, updateId: 1 }),
    );
  });

  it('[ALE-30] [CL-ALE-25] takes the lowest event id among the other outcomes of the case, below or above the erased event', () => {
    const updates = [recordingOf(1, NEXT)];
    const ofAnotherCase = outcomeOf(ERASED, { caseId: CASE + 1 });
    const own = outcomeOf(NEXT, { snapshotId: 9 });
    const outcomes = [outcomeOf(LAST), own, ofAnotherCase, outcomeOf(LAST + 1)];

    expect(outcomeMoveOf({ outcomes, updates }, NEXT)).toStrictEqual(
      moveTo(LAST, { snapshotId: 9, updateId: 1 }),
    );
    expect(
      outcomeMoveOf({ outcomes: [...outcomes, outcomeOf(ERASED - 1)], updates }, NEXT),
    ).toStrictEqual(moveTo(ERASED - 1, { snapshotId: 9, updateId: 1 }));
  });

  it('[ALE-30] [CL-ALE-25] moves the entry alone of an outcome recorded without a profile', () => {
    const outcomes = [outcomeOf(ERASED), outcomeOf(NEXT)];

    expect(outcomeMoveOf({ outcomes, updates: [recordingOf(1, ERASED)] }, ERASED)).toStrictEqual(
      moveTo(NEXT, { updateId: 1 }),
    );
    expect(outcomeMoveOf({ outcomes, updates: [] }, ERASED)).toBeNull();
  });

  it('[ALE-30] [CL-ALE-25] moves the entry with the highest id of several that name the event, as a merge can leave', () => {
    const updates = [recordingOf(1, ERASED), recordingOf(3, ERASED), recordingOf(2, ERASED)];

    expect(outcomeMoveOf({ outcomes: [SHOWN, outcomeOf(NEXT)], updates }, ERASED)).toStrictEqual(
      moveTo(NEXT, { snapshotId: 9, updateId: 3 }),
    );
  });

  it('[ALE-30] [CL-ALE-25] moves no entry of another kind, and counts none as the entry of the next event', () => {
    const updates = [
      recordingOf(1, ERASED),
      recordingOf(2, ERASED, { kind: 'outcome_value_changed' }),
      recordingOf(3, NEXT, { kind: 'outcome_value_changed' }),
    ];

    expect(outcomeMoveOf({ outcomes: [SHOWN, outcomeOf(NEXT)], updates }, ERASED)).toStrictEqual(
      moveTo(NEXT, { snapshotId: 9, updateId: 1 }),
    );
  });

  it.each([
    ['the event has no outcome', [outcomeOf(NEXT)]],
    ['no other event has an outcome', [SHOWN]],
    ['the other event is of another case', [SHOWN, outcomeOf(NEXT, { caseId: CASE + 1 })]],
    [
      'the events have no case',
      [outcomeOf(ERASED, { caseId: null, snapshotId: 9 }), outcomeOf(NEXT, { caseId: null })],
    ],
  ])('[ALE-30] [CL-ALE-25] moves nothing when %s', (_reason, outcomes) => {
    expect(outcomeMoveOf({ outcomes, updates: [recordingOf(1, ERASED)] }, ERASED)).toBeNull();
  });

  it('[CL-ALE-26] leaves the next outcome its own profile and its own entry, each on its own', () => {
    const own = recordingOf(1, ERASED);
    const withProfile = outcomeOf(NEXT, { snapshotId: 10 });
    const withEntry = [own, recordingOf(2, NEXT)];

    expect(
      outcomeMoveOf({ outcomes: [SHOWN, withProfile], updates: withEntry }, ERASED),
    ).toBeNull();
    expect(outcomeMoveOf({ outcomes: [SHOWN, withProfile], updates: [own] }, ERASED)).toStrictEqual(
      moveTo(NEXT, { updateId: 1 }),
    );
    expect(
      outcomeMoveOf({ outcomes: [SHOWN, outcomeOf(NEXT)], updates: withEntry }, ERASED),
    ).toStrictEqual(moveTo(NEXT, { snapshotId: 9 }));
  });
});
