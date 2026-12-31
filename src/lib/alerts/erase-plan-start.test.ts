import { describe, expect, it } from 'vitest';

import { recordedUpTo, sheetStartOf } from './erase-plan-start';

import type { SheetRows, SheetStart } from './erase-plan-start';
import type {
  AlertSheetEventRow,
  AlertSheetExpectedGameRow,
  AlertSheetRow,
  AlertSheetSectionRow,
  AlertSheetUpdateRow,
} from './types';

const HOUR_MS = 3_600_000;
// The instant the sheet was produced, and the one its earliest remaining event joined it.
const PRODUCED_MS = Date.UTC(2026, 10, 12, 18);
const JOINED_MS = PRODUCED_MS + 2 * HOUR_MS;
const at = (milliseconds: number): Date => new Date(milliseconds);

const SHEET_ID = 5;
const INITIAL_ID = 11;
const LATER_ID = 12;
// The events: the erased one, the one that remains, and one more.
const ERASED = 71;
const REMAINING = 72;
const OTHER = 73;

const SHEET: AlertSheetRow = {
  id: SHEET_ID,
  playerId: '3f0c9a52-6f1e-4c52-9a53-0d6f6f0a7b11',
  teamIdAtProduction: null,
  producedAt: at(PRODUCED_MS),
  profileValuesEnteredAt: null,
  status: 'open',
  cancellationReason: null,
  isLate: false,
  caveatsFrozenAt: null,
};

const sectionRow = (overrides: Partial<AlertSheetSectionRow>): AlertSheetSectionRow => ({
  id: LATER_ID,
  alertSheetId: SHEET_ID,
  kind: 'later_event',
  eventTypeId: 'trade-rumor',
  addedAt: at(JOINED_MS),
  profileState: 'frozen',
  frozenAt: at(JOINED_MS),
  profileStatusNotice: null,
  typeNotCovered: false,
  profileChangedSinceIssueAt: null,
  vacatedByEventId: null,
  ...overrides,
});

const sheetEventRow = (overrides: Partial<AlertSheetEventRow>): AlertSheetEventRow => ({
  id: 32,
  alertSheetSectionId: LATER_ID,
  playerEventId: REMAINING,
  addedAt: at(JOINED_MS),
  detectionConfidenceAtIssue: null,
  ...overrides,
});

const updateRow = (overrides: Partial<AlertSheetUpdateRow>): AlertSheetUpdateRow => ({
  id: 1,
  alertSheetId: SHEET_ID,
  occurredAt: at(JOINED_MS),
  kind: 'event_added',
  playerEventId: REMAINING,
  alertSheetSectionId: null,
  detail: {},
  ...overrides,
});

const correctionRow = (
  correction: 'player' | 'type' | 'merge',
  overrides: Partial<AlertSheetUpdateRow>,
): AlertSheetUpdateRow =>
  updateRow({ kind: 'attachment_corrected', detail: { correction }, ...overrides });

const gameRow = (overrides: Partial<AlertSheetExpectedGameRow>): AlertSheetExpectedGameRow => ({
  id: 1,
  alertSheetId: SHEET_ID,
  state: 'unknown',
  gameId: null,
  scheduledStartAt: null,
  opponentTeamId: null,
  isHome: null,
  passedGameId: null,
  unknownReason: 'offseason',
  recordedAt: at(PRODUCED_MS),
  supersededAt: null,
  supersessionReason: null,
  isStartTimeTbd: false,
  ...overrides,
});

const INITIAL = sectionRow({ id: INITIAL_ID, kind: 'initial', addedAt: at(PRODUCED_MS) });
const LATER = sectionRow({});
const ERASED_FIRST = sheetEventRow({
  id: 31,
  alertSheetSectionId: INITIAL_ID,
  playerEventId: ERASED,
  addedAt: at(PRODUCED_MS),
});
// The erased event when the sheet was not produced for it: it joined one hour later.
const ERASED_LATER = { ...ERASED_FIRST, addedAt: at(PRODUCED_MS + HOUR_MS) };
const REMAINING_LATER = sheetEventRow({});

// A sheet produced for the erased event, which another event joined two hours later.
const rowsWith = (overrides: Partial<SheetRows>): SheetRows => ({
  sheet: SHEET,
  sections: [INITIAL, LATER],
  sheetEvents: [ERASED_FIRST, REMAINING_LATER],
  updates: [],
  expectedGames: [],
  ...overrides,
});

const START: SheetStart = {
  sheetEvent: REMAINING_LATER,
  section: LATER,
  producedAt: at(JOINED_MS),
  formerInitial: { section: INITIAL, goes: true },
  firstGame: null,
};

const reversed = (rows: SheetRows): SheetRows => ({
  sheet: rows.sheet,
  sections: rows.sections.toReversed(),
  sheetEvents: rows.sheetEvents.toReversed(),
  updates: rows.updates.toReversed(),
  expectedGames: rows.expectedGames.toReversed(),
});

const lostUpdates = (
  updates: readonly AlertSheetUpdateRow[],
  overrides: Partial<SheetRows> = {},
): readonly number[] => {
  const lost = recordedUpTo(rowsWith({ updates, ...overrides }), START);
  expect(lost.expectedGameIds).toStrictEqual([]);
  return lost.updateIds;
};

describe('sheetStartOf', () => {
  const VACATED = { ...INITIAL, vacatedByEventId: ERASED };
  const JOINED_SINCE = sheetEventRow({
    id: 33,
    alertSheetSectionId: INITIAL_ID,
    playerEventId: OTHER,
    addedAt: at(JOINED_MS + HOUR_MS),
  });

  it('[ALE-30] [CL-ALE-16] starts again a sheet produced for the erased event', () => {
    expect(sheetStartOf(rowsWith({}), ERASED, [])).toStrictEqual(START);
  });

  it('[ALE-30] [CL-ALE-16] starts again a sheet whose initial section the event vacated, empty', () => {
    const rows = rowsWith({ sections: [VACATED, LATER], sheetEvents: [REMAINING_LATER] });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({
      ...START,
      formerInitial: { section: VACATED, goes: true },
    });
  });

  it('[ALE-30] [CL-ALE-16] starts again a sheet whose vacated initial section holds another event, and keeps that section', () => {
    const rows = rowsWith({
      sections: [VACATED, LATER],
      sheetEvents: [JOINED_SINCE, REMAINING_LATER],
    });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({
      ...START,
      formerInitial: { section: VACATED, goes: false },
    });
  });

  it('[ALE-30] [CL-ALE-16] starts again a sheet that has no initial section', () => {
    const rows = rowsWith({ sections: [LATER], sheetEvents: [REMAINING_LATER] });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({ ...START, formerInitial: null });
  });

  it('[ALE-30] [CL-ALE-16] starts again a sheet whose initial section the erasure deletes', () => {
    const rows = rowsWith({ sheetEvents: [ERASED_LATER, REMAINING_LATER] });
    expect(sheetStartOf(rows, ERASED, [INITIAL_ID])).toStrictEqual(START);
  });

  it.each<[string, Partial<SheetRows>, readonly number[]]>([
    [
      'the event joined one millisecond after its production',
      {
        sheetEvents: [{ ...ERASED_FIRST, addedAt: at(PRODUCED_MS + 1) }, REMAINING_LATER],
      },
      [],
    ],
    [
      'the event vacated a later section only',
      {
        sections: [INITIAL, { ...LATER, vacatedByEventId: ERASED }],
        sheetEvents: [{ ...REMAINING_LATER, alertSheetSectionId: INITIAL_ID }],
      },
      [],
    ],
    [
      'another event vacated its initial section, which stays',
      {
        sections: [{ ...INITIAL, vacatedByEventId: OTHER }, LATER],
        sheetEvents: [{ ...ERASED_LATER, alertSheetSectionId: LATER_ID }, REMAINING_LATER],
      },
      [],
    ],
    [
      'the erasure deletes a later section only',
      {
        sheetEvents: [
          { ...ERASED_LATER, alertSheetSectionId: LATER_ID },
          { ...REMAINING_LATER, alertSheetSectionId: INITIAL_ID },
        ],
      },
      [LATER_ID],
    ],
    [
      'it was produced for another event, which the erased one joined later',
      {
        sheetEvents: [
          { ...ERASED_LATER, alertSheetSectionId: LATER_ID },
          { ...REMAINING_LATER, alertSheetSectionId: INITIAL_ID, addedAt: at(PRODUCED_MS) },
        ],
      },
      [LATER_ID],
    ],
    ['no other event is on it', { sheetEvents: [ERASED_FIRST] }, []],
  ])('[ALE-30] [CL-ALE-16] leaves a sheet its start when %s', (_, overrides, goneSectionIds) => {
    expect(sheetStartOf(rowsWith(overrides), ERASED, goneSectionIds)).toBeNull();
  });

  it('[ALE-30] [CL-ALE-16] takes the event that joined first, whatever its section and its identifier', () => {
    const joinedAfter = sheetEventRow({
      id: 30,
      alertSheetSectionId: INITIAL_ID,
      playerEventId: OTHER,
      addedAt: at(JOINED_MS + 1),
    });
    const rows = rowsWith({ sheetEvents: [joinedAfter, ERASED_FIRST, REMAINING_LATER] });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({
      ...START,
      formerInitial: { section: INITIAL, goes: false },
    });
  });

  it('[ALE-30] [CL-ALE-16] takes the lowest sheet event of those that joined at the same instant', () => {
    const lowest = sheetEventRow({ id: 32, playerEventId: OTHER });
    const highest = sheetEventRow({ id: 33, playerEventId: REMAINING });
    const rows = rowsWith({ sheetEvents: [highest, lowest, ERASED_FIRST] });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({ ...START, sheetEvent: lowest });
  });

  it('[ALE-30] [CL-ALE-16] deletes an empty former initial section that another event vacated', () => {
    const vacatedByOther = { ...INITIAL, vacatedByEventId: OTHER };
    const rows = rowsWith({
      sections: [vacatedByOther, LATER],
      sheetEvents: [{ ...ERASED_FIRST, alertSheetSectionId: LATER_ID }, REMAINING_LATER],
    });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({
      ...START,
      formerInitial: { section: vacatedByOther, goes: true },
    });
  });

  it('[ALE-30] [CL-ALE-16] names no former initial section when the initial one holds the new start', () => {
    const inInitial = { ...REMAINING_LATER, alertSheetSectionId: INITIAL_ID };
    const rows = rowsWith({ sections: [INITIAL], sheetEvents: [ERASED_FIRST, inInitial] });
    expect(sheetStartOf(rows, ERASED, [])).toStrictEqual({
      ...START,
      sheetEvent: inInitial,
      section: INITIAL,
      formerInitial: null,
    });
  });

  it.each([
    { bound: 'superseded one millisecond after it', supersededAt: at(JOINED_MS + 1), isLive: true },
    { bound: 'superseded at it', supersededAt: at(JOINED_MS), isLive: false },
    { bound: 'recorded at it', recordedAt: at(JOINED_MS), isLive: true },
    { bound: 'recorded one millisecond after it', recordedAt: at(JOINED_MS + 1), isLive: false },
  ])(
    '[ALE-30] [CL-ALE-16] judges whether a game was live at the new production instant: $bound',
    ({ recordedAt = at(PRODUCED_MS), supersededAt = null, isLive }) => {
      const game = gameRow({ recordedAt, supersededAt });
      expect(sheetStartOf(rowsWith({ expectedGames: [game] }), ERASED, [])).toStrictEqual({
        ...START,
        firstGame: isLive ? game : null,
      });
    },
  );

  it('throws on a sheet event whose section is not among the rows', () => {
    expect(() => sheetStartOf(rowsWith({ sections: [INITIAL] }), ERASED, [])).toThrow(
      new Error('The section of alert sheet event 32 is not among the rows.'),
    );
  });
});

describe('recordedUpTo', () => {
  const ADDED = updateRow({ id: 1, playerEventId: OTHER, occurredAt: at(PRODUCED_MS) });
  const OTHER_BACK = sheetEventRow({
    id: 33,
    playerEventId: OTHER,
    addedAt: at(JOINED_MS + HOUR_MS),
  });

  it('[ALE-30] [CL-ALE-16] takes the update entries dated up to the new production instant', () => {
    const updates = [
      updateRow({ id: 1 }),
      updateRow({ id: 2, kind: 'source_added', occurredAt: at(JOINED_MS + 1) }),
      updateRow({ id: 3, kind: 'caveats_changed', playerEventId: null }),
    ];
    expect(lostUpdates(updates)).toStrictEqual([1, 3]);
  });

  it('[ALE-30] [CL-ALE-16] takes the expected games recorded up to that instant, but for the first one', () => {
    const first = gameRow({ id: 2, recordedAt: at(PRODUCED_MS + HOUR_MS) });
    const rows = rowsWith({
      expectedGames: [
        gameRow({ id: 1 }),
        first,
        gameRow({ id: 3, recordedAt: at(JOINED_MS) }),
        gameRow({ id: 4, recordedAt: at(JOINED_MS + 1) }),
      ],
    });
    const lost = { updateIds: [], expectedGameIds: [1, 3] };
    expect(recordedUpTo(rows, { ...START, firstGame: first })).toStrictEqual(lost);
    expect(recordedUpTo(rows, START)).toStrictEqual({ ...lost, expectedGameIds: [1, 2, 3] });
  });

  it.each<{ correction: 'player' | 'merge'; offset: number; expected: readonly number[] }>([
    { correction: 'player', offset: -1, expected: [] },
    { correction: 'player', offset: 0, expected: [1, 2] },
    { correction: 'player', offset: 1, expected: [1] },
    { correction: 'merge', offset: -1, expected: [] },
    { correction: 'merge', offset: 0, expected: [1, 2] },
    { correction: 'merge', offset: 1, expected: [1] },
  ])(
    '[ALE-30] [CL-ALE-16] judges the entries of an event that a $correction correction took off the sheet $offset ms from that instant',
    ({ correction, offset, expected }) => {
      const occurredAt = at(JOINED_MS + offset);
      const left = correctionRow(correction, { id: 2, playerEventId: OTHER, occurredAt });
      expect(lostUpdates([ADDED, left])).toStrictEqual(expected);
    },
  );

  it.each<['player' | 'type', number, number]>([
    ['type', 2, 3],
    ['player', 2, 3],
    ['player', 3, 2],
  ])(
    '[ALE-30] [CL-ALE-16] judges an event by its last departure, after an earlier %s correction (entry %i, then entry %i)',
    (earlier, earlierId, lastId) => {
      const updates = [
        ADDED,
        correctionRow(earlier, {
          id: earlierId,
          playerEventId: OTHER,
          occurredAt: at(PRODUCED_MS + HOUR_MS),
        }),
        correctionRow('player', {
          id: lastId,
          playerEventId: OTHER,
          occurredAt: at(JOINED_MS + 1),
        }),
      ];
      expect(lostUpdates(updates)).toStrictEqual([1, earlierId]);
    },
  );

  it('[ALE-30] [CL-ALE-16] takes the entries of an event that left before that instant and is back', () => {
    const left = correctionRow('player', {
      id: 2,
      playerEventId: OTHER,
      occurredAt: at(JOINED_MS - 1),
    });
    const sheetEvents = [ERASED_FIRST, REMAINING_LATER, OTHER_BACK];
    expect(lostUpdates([ADDED, left], { sheetEvents })).toStrictEqual([1, 2]);
  });

  it('[ALE-30] [CL-ALE-16] counts no type correction as a departure', () => {
    const moved = correctionRow('type', {
      id: 2,
      playerEventId: OTHER,
      occurredAt: at(JOINED_MS - 1),
    });
    expect(lostUpdates([ADDED, moved])).toStrictEqual([1, 2]);
  });

  it('[ALE-30] [CL-ALE-16] takes the entries that name no event, a departure among them', () => {
    const nameless = { playerEventId: null, occurredAt: at(JOINED_MS - 1) };
    const updates = [
      updateRow({ ...nameless, id: 1 }),
      correctionRow('player', { ...nameless, id: 2 }),
    ];
    expect(lostUpdates(updates)).toStrictEqual([1, 2]);
  });

  it.each<[string, number, readonly number[]]>([
    ['keeps the entry of a merge one millisecond before', JOINED_MS - 1, [1, 2]],
    ['takes the entry of a merge at', JOINED_MS, [1, 2, 3]],
  ])(
    '[ALE-30] [CL-ALE-16] %s that instant, and takes the other entries of the kept event',
    (_, mergedMs, expected) => {
      const updates = [
        updateRow({ id: 1, occurredAt: at(PRODUCED_MS) }),
        correctionRow('player', { id: 2, occurredAt: at(PRODUCED_MS + HOUR_MS) }),
        correctionRow('merge', { id: 3, occurredAt: at(mergedMs) }),
      ];
      expect(lostUpdates(updates)).toStrictEqual(expected);
    },
  );

  it('[ALE-30] [CL-ALE-16] keeps the drop of a calendar-derived event before that instant alone', () => {
    const dropped = updateRow({ kind: 'event_no_longer_applies', playerEventId: null });
    const updates = [
      updateRow({ id: 1, playerEventId: null, occurredAt: at(PRODUCED_MS) }),
      { ...dropped, id: 2, occurredAt: at(JOINED_MS - 1) },
      { ...dropped, id: 3 },
    ];
    expect(lostUpdates(updates)).toStrictEqual([1, 3]);
  });

  it.each([JOINED_MS - 1, JOINED_MS, JOINED_MS + 1])(
    '[ALE-30] throws on an unreadable correction, dated %i, and quotes none of it',
    (occurredMs) => {
      const occurredAt = at(occurredMs);
      const unreadable = updateRow({ kind: 'attachment_corrected', occurredAt });
      const updates = [
        { ...unreadable, id: 9, detail: {} },
        { ...unreadable, id: 8, detail: { correction: 'secret' } },
      ];
      expect(() => recordedUpTo(rowsWith({ updates }), START)).toThrow(
        new Error('The attachment correction of alert sheet update 8 is unreadable.'),
      );
    },
  );

  it('[ALE-30] reads the detail of no other kind of entry', () => {
    const updates = [updateRow({ id: 1, detail: null }), updateRow({ id: 2, detail: 'merge' })];
    expect(lostUpdates(updates)).toStrictEqual([1, 2]);
  });

  it('[ALE-30] [CL-ALE-16] answers the same whatever the order of the rows', () => {
    const first = gameRow({ id: 3, recordedAt: at(JOINED_MS) });
    const rows = rowsWith({
      sheetEvents: [ERASED_FIRST, REMAINING_LATER, OTHER_BACK],
      updates: [
        updateRow({ id: 1 }),
        correctionRow('player', { id: 2, playerEventId: 74, occurredAt: at(PRODUCED_MS) }),
        correctionRow('player', { id: 3, playerEventId: 74, occurredAt: at(JOINED_MS + 1) }),
      ],
      expectedGames: [
        gameRow({ id: 1, supersededAt: at(PRODUCED_MS + HOUR_MS) }),
        gameRow({
          id: 2,
          recordedAt: at(PRODUCED_MS + HOUR_MS),
          supersededAt: at(JOINED_MS),
        }),
        first,
      ],
    });
    const start: SheetStart = { ...START, firstGame: first };
    for (const given of [rows, reversed(rows)]) {
      expect(sheetStartOf(given, ERASED, [])).toStrictEqual(start);
      expect(recordedUpTo(given, start)).toStrictEqual({
        updateIds: [1, 2],
        expectedGameIds: [1, 2],
      });
    }
  });
});
