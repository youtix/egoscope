import { describe, expect, it } from 'vitest';

import { sheetErasurePlan } from './erase-plan-sheet';

import type { ConcernedSheet } from './erase-plan-rows';
import type { SheetErasurePlan } from './erase-plan-sheet';
import type { SheetStart } from './erase-plan-start';
import type {
  AlertSheetEventRow,
  AlertSheetExpectedGameRow,
  AlertSheetSectionRow,
  AlertSheetUpdateRow,
} from './types';

const HOUR_MS = 3_600_000;
// The instant the sheet was produced; the hours of these tests count from it.
const PRODUCED_MS = Date.UTC(2026, 10, 20, 12);
const at = (hours: number): Date => new Date(PRODUCED_MS + hours * HOUR_MS);

const SHEET_ID = 5;
// The sections: the initial one, and one for each of two more event types.
const INITIAL = 11;
const LATER = 12;
const LAST = 13;
// The events: the erased one, and two others.
const ERASED = 71;
const OTHER = 72;
const THIRD = 73;

const sectionRow = (id: number, vacatedByEventId: number | null = null): AlertSheetSectionRow => ({
  id,
  alertSheetId: SHEET_ID,
  kind: id === INITIAL ? 'initial' : 'later_event',
  eventTypeId: `type-${String(id)}`,
  addedAt: at(0),
  profileState: 'frozen',
  frozenAt: at(0),
  profileStatusNotice: null,
  typeNotCovered: false,
  profileChangedSinceIssueAt: null,
  vacatedByEventId,
});

/** The event on the section, which joined the sheet `hours` after its production. */
const joined = (
  playerEventId: number,
  alertSheetSectionId: number,
  hours: number,
): AlertSheetEventRow => ({
  id: playerEventId + 100,
  alertSheetSectionId,
  playerEventId,
  addedAt: at(hours),
  detectionConfidenceAtIssue: null,
});

/** An update entry: an event added, which names none and no section unless told. */
const updateRow = (
  id: number,
  hours: number,
  overrides: Partial<AlertSheetUpdateRow> = {},
): AlertSheetUpdateRow => ({
  id,
  alertSheetId: SHEET_ID,
  occurredAt: at(hours),
  kind: 'event_added',
  playerEventId: null,
  alertSheetSectionId: null,
  detail: {},
  ...overrides,
});

const CORRECTED = { kind: 'attachment_corrected', detail: { correction: 'player' } } as const;

/** An expected game live from one hour on, or until another. */
const gameRow = (
  id: number,
  from: number,
  until: number | null = null,
): AlertSheetExpectedGameRow => ({
  id,
  alertSheetId: SHEET_ID,
  state: until === null ? 'current' : 'superseded',
  gameId: 900 + id,
  scheduledStartAt: at(48),
  opponentTeamId: 3,
  isHome: true,
  passedGameId: null,
  unknownReason: null,
  recordedAt: at(from),
  supersededAt: until === null ? null : at(until),
  supersessionReason: until === null ? null : 'reference_date_moved',
  isStartTimeTbd: false,
});

/** The change from an expected game to another, by the event or by none. */
const gameChange = (
  id: number,
  hours: number,
  { by, from, to }: Readonly<{ by: number | null; from: number; to: number }>,
): AlertSheetUpdateRow =>
  updateRow(id, hours, {
    kind: 'expected_game_changed',
    playerEventId: by,
    detail: { fromEntryId: from, toEntryId: to, reason: 'reference_date_moved' },
  });

/** The entry that records the outcome of the event, dated `hours` after the production. */
const recording = (id: number, hours: number, playerEventId: number): AlertSheetUpdateRow =>
  updateRow(id, hours, { kind: 'outcome_recorded', playerEventId });

const rowsOf = (overrides: Partial<ConcernedSheet>): ConcernedSheet => ({
  sheet: {
    id: SHEET_ID,
    playerId: '3f0c9a52-6f1e-4c52-9a53-0d6f6f0a7b11',
    teamIdAtProduction: null,
    producedAt: at(0),
    profileValuesEnteredAt: null,
    status: 'open',
    cancellationReason: null,
    isLate: false,
    caveatsFrozenAt: null,
  },
  sections: [],
  sheetEvents: [],
  updates: [],
  expectedGames: [],
  outcomes: [],
  ...overrides,
});

/** The plan of a sheet that stays and loses nothing, but for what the scenario says. */
const stays = (
  rows: ConcernedSheet,
  losses: Partial<Extract<SheetErasurePlan, { fate: 'stays' }>>,
): SheetErasurePlan => ({
  fate: 'stays',
  rows,
  sectionIds: [],
  unmarkedSectionIds: [],
  start: null,
  updateIds: [],
  detachedUpdateIds: [],
  outcomeMove: null,
  expectedGameIds: [],
  gameChain: [],
  ...losses,
});

/** The start of a sheet from an event that joined it, its other parts empty unless told. */
const startFrom = (
  sheetEvent: AlertSheetEventRow,
  section: AlertSheetSectionRow,
  parts: Partial<SheetStart> = {},
): SheetStart => ({
  sheetEvent,
  section,
  producedAt: sheetEvent.addedAt,
  formerInitial: null,
  firstGame: null,
  ...parts,
});

describe('a sheet that an erasure leaves with no event', () => {
  it.each([
    ['holds the event alone', [sectionRow(INITIAL)], [joined(ERASED, INITIAL, 0)]],
    [
      'holds the event alone, its initial section vacated by another event',
      [sectionRow(INITIAL, OTHER), sectionRow(LATER)],
      [joined(ERASED, LATER, 1)],
    ],
    ['has an initial section that the event vacated', [sectionRow(INITIAL, ERASED)], []],
    [
      'has an initial section that the event vacated, and a later one that another event did',
      [sectionRow(INITIAL, ERASED), sectionRow(LATER, OTHER)],
      [],
    ],
    ['has no section but one that the event vacated', [sectionRow(LATER, ERASED)], []],
    ['has no section', [], []],
  ])('[ALE-30] [CL-ALE-16] goes whole when it %s', (_state, sections, sheetEvents) => {
    const updates = [updateRow(1, 0, { playerEventId: ERASED }), updateRow(2, 1)];
    const rows = rowsOf({ sections, sheetEvents, updates });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual({ fate: 'goes', rows });
  });

  it('[ALE-30] [CL-ALE-16] stays without the section of the event when another event vacated its initial section', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL, OTHER), sectionRow(LATER, ERASED)],
      updates: [
        updateRow(1, 1, { ...CORRECTED, playerEventId: OTHER, alertSheetSectionId: INITIAL }),
        updateRow(2, 2, { ...CORRECTED, playerEventId: ERASED, alertSheetSectionId: LATER }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, { sectionIds: [LATER], updateIds: [2] }),
    );
  });
});

describe('a sheet that keeps its start', () => {
  it('[ALE-30] loses the section of the event with its entries, and no entry of the other event', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL), sectionRow(LATER)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, LATER, 1)],
      updates: [
        updateRow(1, 0, { playerEventId: OTHER, alertSheetSectionId: INITIAL }),
        updateRow(2, 1, { kind: 'caveats_changed' }),
        updateRow(3, 1, { playerEventId: ERASED }),
        updateRow(4, 2, { kind: 'profile_values_entered', alertSheetSectionId: LATER }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, { sectionIds: [LATER], updateIds: [3, 4] }),
    );
  });

  it('[ALE-30] keeps the section that the event shares with another event', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, INITIAL, 1)],
      updates: [
        updateRow(1, 1, { playerEventId: ERASED, alertSheetSectionId: INITIAL }),
        updateRow(2, 2, { kind: 'profile_values_entered', alertSheetSectionId: INITIAL }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(stays(rows, { updateIds: [1] }));
  });

  it('[ALE-30] [CL-ALE-16] loses the empty section that the event vacated, not the one that another event did', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL), sectionRow(LATER, ERASED), sectionRow(LAST, OTHER)],
      sheetEvents: [joined(THIRD, INITIAL, 0)],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(stays(rows, { sectionIds: [LATER] }));
  });

  it('[ALE-30] [CL-ALE-16] clears the mark of the event on a section that holds another event, and no mark of another event', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL, OTHER), sectionRow(LATER, ERASED)],
      sheetEvents: [joined(THIRD, INITIAL, 0), joined(THIRD + 1, LATER, 1)],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, { unmarkedSectionIds: [LATER] }),
    );
  });

  it('[ALE-30] [CL-ALE-16] keeps, with no section, the entries of an event that a correction took out and the drop of a calendar-derived one', () => {
    const inLater = { alertSheetSectionId: LATER };
    const typeCorrection = { ...CORRECTED, detail: { correction: 'type' } };
    const rows = rowsOf({
      sections: [sectionRow(INITIAL), sectionRow(LATER)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, LATER, 1)],
      updates: [
        updateRow(1, 1, inLater),
        updateRow(2, 2, { ...typeCorrection, ...inLater, playerEventId: OTHER }),
        updateRow(3, 2, { ...inLater, kind: 'event_no_longer_applies' }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, { sectionIds: [LATER], updateIds: [1], detachedUpdateIds: [2, 3] }),
    );
  });

  it('[ALE-30] [CL-ALE-16] loses the games that the event gave it, through an unknown one that has no row any more', () => {
    const first = gameChange(1, 2, { by: ERASED, from: 21, to: 22 });
    const rows = rowsOf({
      sections: [sectionRow(INITIAL)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, INITIAL, 1)],
      updates: [first, gameChange(2, 3, { by: null, from: 22, to: 23 })],
      expectedGames: [gameRow(21, 0, 2), gameRow(23, 3)],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        updateIds: [1, 2],
        expectedGameIds: [23],
        gameChain: [
          { entryId: 22, replacedEntryId: 21, firstChange: first },
          { entryId: 23, replacedEntryId: 21, firstChange: first },
        ],
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] loses a game that a merge attributes to the event, though the event joined while it was live', () => {
    const absorbed = gameChange(1, 1, { by: ERASED, from: 21, to: 22 });
    const rows = rowsOf({
      sections: [sectionRow(INITIAL)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, INITIAL, 5)],
      updates: [absorbed],
      expectedGames: [gameRow(21, 0, 1), gameRow(22, 1)],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        updateIds: [1],
        expectedGameIds: [22],
        gameChain: [{ entryId: 22, replacedEntryId: 21, firstChange: absorbed }],
      }),
    );
  });
});

describe('a sheet that starts again', () => {
  it.each([
    ['has left it', []],
    ['came back to it', [joined(ERASED, INITIAL, 3)]],
  ])(
    '[ALE-30] [CL-ALE-16] keeps the initial section that the event vacated, without its mark, when another event is there and the event %s',
    (_place, erased) => {
      const initial = sectionRow(INITIAL, ERASED);
      const remaining = joined(OTHER, INITIAL, 2);
      const rows = rowsOf({ sections: [initial], sheetEvents: [...erased, remaining] });

      expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
        stays(rows, { unmarkedSectionIds: [INITIAL], start: startFrom(remaining, initial) }),
      );
    },
  );

  it('[ALE-30] [CL-ALE-16] loses its empty former initial section, clears the mark of a section with an event, and leaves an empty later section its mark', () => {
    const inInitial = { alertSheetSectionId: INITIAL };
    const [initial, later] = [sectionRow(INITIAL, OTHER), sectionRow(LATER, OTHER)];
    const remaining = joined(THIRD, LATER, 2);
    const rows = rowsOf({
      sections: [initial, later, sectionRow(LAST, OTHER)],
      sheetEvents: [joined(ERASED, LATER, 0), remaining],
      updates: [
        updateRow(1, 0, { ...inInitial, playerEventId: OTHER }),
        updateRow(2, 3, { ...inInitial, kind: 'profile_changed_since_issue' }),
        updateRow(3, 3, { ...inInitial, ...CORRECTED, playerEventId: OTHER }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        sectionIds: [INITIAL],
        unmarkedSectionIds: [LATER],
        start: startFrom(remaining, later, { formerInitial: { section: initial, goes: true } }),
        updateIds: [1, 2],
        detachedUpdateIds: [3],
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] starts again when its initial section, which another event vacated, held the event alone', () => {
    const [initial, later] = [sectionRow(INITIAL, OTHER), sectionRow(LATER)];
    const remaining = joined(THIRD, LATER, 2);
    const rows = rowsOf({
      sections: [initial, later],
      sheetEvents: [joined(ERASED, INITIAL, 1), remaining],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        sectionIds: [INITIAL],
        start: startFrom(remaining, later, { formerInitial: { section: initial, goes: true } }),
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] keeps its former initial section when another event is still in it', () => {
    const [initial, later] = [sectionRow(INITIAL), sectionRow(LATER)];
    const remaining = joined(OTHER, LATER, 2);
    const rows = rowsOf({
      sections: [initial, later],
      sheetEvents: [joined(ERASED, INITIAL, 0), remaining, joined(THIRD, INITIAL, 5)],
      updates: [updateRow(1, 5, { playerEventId: THIRD, alertSheetSectionId: INITIAL })],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        start: startFrom(remaining, later, { formerInitial: { section: initial, goes: false } }),
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] loses the entries of the event though a correction took it out before the new start', () => {
    const ofErased = { alertSheetSectionId: INITIAL, playerEventId: ERASED };
    const initial = sectionRow(INITIAL, ERASED);
    const remaining = joined(OTHER, INITIAL, 4);
    const rows = rowsOf({
      sections: [initial],
      sheetEvents: [remaining],
      updates: [
        updateRow(1, 0, ofErased),
        updateRow(2, 2, { ...ofErased, ...CORRECTED }),
        updateRow(3, 4, { playerEventId: OTHER, alertSheetSectionId: INITIAL }),
      ],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        unmarkedSectionIds: [INITIAL],
        start: startFrom(remaining, initial),
        updateIds: [1, 2, 3],
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] keeps, with no section, the entries of an event corrected off it before its new start', () => {
    const inInitial = { alertSheetSectionId: INITIAL, playerEventId: OTHER };
    const [initial, later] = [sectionRow(INITIAL), sectionRow(LATER)];
    const remaining = joined(THIRD, LATER, 4);
    const rows = rowsOf({
      sections: [initial, later],
      sheetEvents: [joined(ERASED, INITIAL, 0), remaining],
      updates: [updateRow(1, 1, inInitial), updateRow(2, 2, { ...inInitial, ...CORRECTED })],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        sectionIds: [INITIAL],
        start: startFrom(remaining, later, { formerInitial: { section: initial, goes: true } }),
        detachedUpdateIds: [1, 2],
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] loses what it recorded up to its new start, the entry of the event it starts from included, and a later entry of the event', () => {
    const initial = sectionRow(INITIAL);
    const remaining = joined(OTHER, INITIAL, 2);
    const live = gameRow(22, 1);
    const rows = rowsOf({
      sections: [initial],
      sheetEvents: [joined(ERASED, INITIAL, 0), remaining],
      updates: [
        updateRow(1, 2, { playerEventId: OTHER, alertSheetSectionId: INITIAL }),
        updateRow(2, 3, { kind: 'event_dismissed', playerEventId: ERASED }),
        updateRow(3, 3, { kind: 'source_added', playerEventId: OTHER }),
      ],
      expectedGames: [gameRow(21, 0, 1), live],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        start: startFrom(remaining, initial, { firstGame: live }),
        updateIds: [1, 2],
        expectedGameIds: [21],
      }),
    );
  });

  it('[ALE-30] [CL-ALE-16] keeps the game of the event live at its new start, and loses the changes of the event and its games before and after, each once', () => {
    const initial = sectionRow(INITIAL);
    const remaining = joined(OTHER, INITIAL, 3);
    const live = gameRow(23, 2, 4);
    const before = gameChange(1, 1, { by: ERASED, from: 21, to: 22 });
    const after = gameChange(3, 4, { by: ERASED, from: 23, to: 24 });
    const rows = rowsOf({
      sections: [initial],
      sheetEvents: [joined(ERASED, INITIAL, 0), remaining],
      updates: [before, gameChange(2, 2, { by: ERASED, from: 22, to: 23 }), after],
      expectedGames: [gameRow(21, 0, 1), gameRow(22, 1, 2), live, gameRow(24, 4)],
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, {
        start: startFrom(remaining, initial, { firstGame: live }),
        updateIds: [1, 2, 3],
        expectedGameIds: [21, 22, 24],
        gameChain: [
          { entryId: 22, replacedEntryId: 21, firstChange: before },
          { entryId: 24, replacedEntryId: 23, firstChange: after },
        ],
      }),
    );
  });
});

describe('a sheet where the event shares its case', () => {
  const OUTCOMES = [
    { outcomeId: 81, eventId: ERASED, caseId: 41, snapshotId: 9 },
    { outcomeId: 82, eventId: OTHER, caseId: 41, snapshotId: null },
  ];
  const TO_OTHER = { toOutcomeId: 82, toEventId: OTHER, snapshotId: 9 };

  it('[ALE-30] [CL-ALE-25] keeps the entry that moves to the next event, and loses the others that name the event', () => {
    const rows = rowsOf({
      sections: [sectionRow(INITIAL)],
      sheetEvents: [joined(OTHER, INITIAL, 0), joined(ERASED, INITIAL, 1)],
      updates: [recording(1, 2, ERASED), recording(2, 3, ERASED)],
      outcomes: OUTCOMES,
    });

    expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
      stays(rows, { updateIds: [1], outcomeMove: { ...TO_OTHER, updateId: 2 } }),
    );
  });

  it.each([
    {
      fate: 'loses its entry, dated up to the new start',
      updates: [recording(1, 1, ERASED)],
      updateIds: [1],
      updateId: null,
    },
    {
      fate: 'moves its entry too when that of the next event goes for its date',
      updates: [recording(1, 1, OTHER), recording(2, 3, ERASED)],
      updateIds: [1],
      updateId: 2,
    },
  ])(
    '[ALE-30] [CL-ALE-25] moves the profile of a sheet that starts again, and $fate',
    ({ updates, updateIds, updateId }) => {
      const initial = sectionRow(INITIAL);
      const remaining = joined(OTHER, INITIAL, 2);
      const rows = rowsOf({
        sections: [initial],
        sheetEvents: [joined(ERASED, INITIAL, 0), remaining],
        updates,
        outcomes: OUTCOMES,
      });

      expect(sheetErasurePlan(rows, ERASED)).toStrictEqual(
        stays(rows, {
          start: startFrom(remaining, initial),
          updateIds,
          outcomeMove: { ...TO_OTHER, updateId },
        }),
      );
    },
  );
});
