import { describe, expect, it } from 'vitest';

import { gameChainOf } from './erase-game-chain';

import type { ChainEntry } from './erase-game-chain';

type Rows = Parameters<typeof gameChainOf>[0];
type Entry = Rows['entries'][number];
type Change = Rows['updates'][number];

const EVENT = 71;
const OTHER_EVENT = 72;
const START = Date.UTC(2026, 10, 20, 12, 0);
const HOUR_MS = 3_600_000;
const NOTHING = { entries: [], updateIds: [] };
const MOVED = { reason: 'reference_date_moved' };
const POSTPONED = { reason: 'postponed' };
const OFFSEASON = { unknownReason: 'offseason', reason: 'reference_date_moved' };

/** The instant a number of hours after the start, and milliseconds after that. */
const at = (hours: number, milliseconds = 0): Date =>
  new Date(START + hours * HOUR_MS + milliseconds);

const entry = (id: number, from: number, to: number | null): Entry => ({
  id,
  recordedAt: at(from),
  supersededAt: to === null ? null : at(to),
});

const change = (
  id: number,
  made: Readonly<{ hours: number; event: number | null }>,
  detail: unknown,
): Change => ({
  id,
  kind: 'expected_game_changed',
  playerEventId: made.event,
  occurredAt: at(made.hours),
  detail,
});

/** The answer for the erased event, on a sheet that the remaining events joined at the instants given. */
const chainOf = (rows: Omit<Rows, 'eventId' | 'joinedAt'>, joinedAt: readonly Date[] = []) =>
  gameChainOf({ eventId: EVENT, joinedAt, ...rows });

// Four games in a row: the event's date gave the second, and the schedule the next two.
const ENTRIES = [entry(1, 0, 10), entry(2, 10, 20), entry(3, 20, 30), entry(4, 30, null)];
const BY_EVENT = change(
  11,
  { hours: 10, event: EVENT },
  { fromEntryId: 1, toEntryId: 2, ...MOVED },
);
const BY_SCHEDULE = change(
  12,
  { hours: 20, event: null },
  { fromEntryId: 2, toEntryId: 3, ...POSTPONED },
);
const BY_SCHEDULE_AGAIN = change(
  13,
  { hours: 30, event: null },
  { fromEntryId: 3, toEntryId: 4, ...POSTPONED },
);
const UPDATES = [BY_EVENT, BY_SCHEDULE, BY_SCHEDULE_AGAIN];
const SECOND: ChainEntry = { entryId: 2, replacedEntryId: 1, firstChange: BY_EVENT };
const THIRD: ChainEntry = { entryId: 3, replacedEntryId: 1, firstChange: BY_EVENT };
const FOURTH: ChainEntry = { entryId: 4, replacedEntryId: 1, firstChange: BY_EVENT };

describe('the chain of an erased event', () => {
  it('[ALE-30] [CL-ALE-16] takes the entry that the change of the event produced', () => {
    const rows = { entries: [entry(1, 0, 10), entry(2, 10, null)], updates: [BY_EVENT] };
    expect(chainOf(rows)).toStrictEqual({ entries: [SECOND], updateIds: [11] });
  });

  it('[ALE-30] [CL-ALE-16] takes nothing when no change names the event', () => {
    const updates = [
      change(11, { hours: 10, event: null }, { fromEntryId: 1, toEntryId: 2, ...POSTPONED }),
      change(12, { hours: 20, event: OTHER_EVENT }, { fromEntryId: 2, toEntryId: 3, ...MOVED }),
      BY_SCHEDULE_AGAIN,
    ];
    expect(chainOf({ entries: ENTRIES, updates })).toStrictEqual(NOTHING);
    expect(chainOf({ entries: [entry(1, 0, null)], updates: [] })).toStrictEqual(NOTHING);
  });

  it('[ALE-30] [CL-ALE-16] follows a schedule change made from the game of the event', () => {
    const entries = [entry(1, 0, 10), entry(2, 10, 20), entry(3, 20, null)];
    expect(chainOf({ entries, updates: [BY_EVENT, BY_SCHEDULE] })).toStrictEqual({
      entries: [SECOND, THIRD],
      updateIds: [11, 12],
    });
  });

  it('[ALE-30] [CL-ALE-16] follows a chain of three, whatever the order of the rows', () => {
    const expected = { entries: [SECOND, THIRD, FOURTH], updateIds: [11, 12, 13] };
    expect(chainOf({ entries: ENTRIES, updates: UPDATES })).toStrictEqual(expected);
    expect(chainOf({ entries: ENTRIES.toReversed(), updates: UPDATES.toReversed() })).toStrictEqual(
      expected,
    );
  });

  it('[ALE-30] [CL-ALE-16] gives the entries by ascending id, not by the order of the changes', () => {
    const updates = [
      change(11, { hours: 10, event: EVENT }, { fromEntryId: 1, toEntryId: 9, ...MOVED }),
      change(12, { hours: 20, event: null }, { fromEntryId: 9, toEntryId: 5, ...POSTPONED }),
    ];
    const entries = [entry(1, 0, 10), entry(9, 10, 20), entry(5, 20, null)];
    expect(chainOf({ entries, updates })).toStrictEqual({
      entries: [
        { entryId: 5, replacedEntryId: 1, firstChange: updates[0] },
        { entryId: 9, replacedEntryId: 1, firstChange: updates[0] },
      ],
      updateIds: [11, 12],
    });
  });

  it('[ALE-30] [CL-ALE-16] leads two moves of the date back to the unknown entry of the first', () => {
    // entry 1, unknown, went when a game became known: it has no row
    const first = change(
      11,
      { hours: 10, event: EVENT },
      { fromEntryId: 1, toEntryId: 2, ...OFFSEASON },
    );
    const second = change(
      12,
      { hours: 20, event: EVENT },
      { fromEntryId: 2, toEntryId: 3, ...MOVED },
    );
    const answer = chainOf({
      entries: [entry(2, 10, 20), entry(3, 20, null)],
      updates: [first, second],
    });
    expect(answer).toStrictEqual({
      entries: [
        { entryId: 2, replacedEntryId: 1, firstChange: first },
        { entryId: 3, replacedEntryId: 1, firstChange: first },
      ],
      updateIds: [11, 12],
    });
    expect(answer.entries[1]?.firstChange.detail).toStrictEqual({
      fromEntryId: 1,
      toEntryId: 2,
      unknownReason: 'offseason',
      reason: 'reference_date_moved',
    });
  });

  it('[ALE-30] [CL-ALE-16] gives the change of the event as first change, the very row', () => {
    const first = change(
      11,
      { hours: 10, event: EVENT },
      { fromEntryId: 1, toEntryId: 2, ...OFFSEASON },
    );
    const answer = chainOf({
      entries: ENTRIES.slice(1),
      updates: [first, BY_SCHEDULE, BY_SCHEDULE_AGAIN],
    });
    expect(answer.entries.map((gone) => gone.entryId)).toStrictEqual([2, 3, 4]);
    expect(answer.entries.every((gone) => gone.firstChange === first)).toBe(true);
  });
});

describe('an entry with no row', () => {
  // entry 3 was unknown: a game became known and replaced it, or a new start deleted it
  const TO_UNKNOWN = change(
    12,
    { hours: 20, event: null },
    { fromEntryId: 2, toEntryId: 3, reason: 'canceled' },
  );
  const WITHOUT_THIRD = [entry(1, 0, 10), entry(2, 10, 20), entry(4, 30, null)];

  it('[ALE-30] [CL-ALE-16] passes the chain on and is named in the answer', () => {
    const known = change(
      13,
      { hours: 30, event: null },
      {
        fromEntryId: 3,
        toEntryId: 4,
        unknownReason: 'offseason',
      },
    );
    expect(
      chainOf({ entries: WITHOUT_THIRD, updates: [BY_EVENT, TO_UNKNOWN, known] }),
    ).toStrictEqual({ entries: [SECOND, THIRD, FOURTH], updateIds: [11, 12, 13] });
  });

  it('[ALE-30] [CL-ALE-16] is named when a change of another event starts from it', () => {
    const known = change(
      13,
      { hours: 30, event: OTHER_EVENT },
      { fromEntryId: 3, toEntryId: 4, ...OFFSEASON },
    );
    expect(
      chainOf({ entries: WITHOUT_THIRD, updates: [BY_EVENT, TO_UNKNOWN, known] }),
    ).toStrictEqual({ entries: [SECOND, THIRD], updateIds: [11, 12] });
  });

  it('[ALE-30] [CL-ALE-16] has a span with no end when no change replaced it', () => {
    const rows = { entries: ENTRIES.slice(0, 2), updates: [BY_EVENT, TO_UNKNOWN] };
    expect(chainOf(rows, [at(900)])).toStrictEqual({ entries: [SECOND], updateIds: [11] });
    expect(chainOf(rows)).toStrictEqual({ entries: [SECOND, THIRD], updateIds: [11, 12] });
  });
});

describe('an entry that a remaining event joined', () => {
  const ALL_GONE = { entries: [SECOND, THIRD, FOURTH], updateIds: [11, 12, 13] };
  // the third entry is live from hour 20, included, to hour 30, excluded; joined, it stays
  // with its change and the change made from it
  const THIRD_KEPT = { entries: [SECOND], updateIds: [11] };
  const WITHOUT_THIRD = ENTRIES.filter(({ id }) => id !== 3);

  it.each([
    { when: 'at its recording', joined: at(20), expected: THIRD_KEPT },
    { when: 'one millisecond before its end', joined: at(30, -1), expected: THIRD_KEPT },
  ])('[ALE-30] [CL-ALE-16] stays, joined $when, with a row or without', ({ joined, expected }) => {
    expect(chainOf({ entries: ENTRIES, updates: UPDATES }, [joined])).toStrictEqual(expected);
    expect(chainOf({ entries: WITHOUT_THIRD, updates: UPDATES }, [joined])).toStrictEqual(expected);
  });

  it('[ALE-30] [CL-ALE-16] goes, joined one millisecond before its recording', () => {
    // that instant is in the span of the second entry, which stays and starts a new chain
    const byEvent = change(
      12,
      { hours: 20, event: EVENT },
      { fromEntryId: 2, toEntryId: 3, ...MOVED },
    );
    const updates = [BY_EVENT, byEvent, BY_SCHEDULE_AGAIN];
    const expected = {
      entries: [
        { entryId: 3, replacedEntryId: 2, firstChange: byEvent },
        { entryId: 4, replacedEntryId: 2, firstChange: byEvent },
      ],
      updateIds: [11, 12, 13],
    };
    expect(chainOf({ entries: ENTRIES, updates }, [at(20, -1)])).toStrictEqual(expected);
    expect(chainOf({ entries: WITHOUT_THIRD, updates }, [at(20, -1)])).toStrictEqual(expected);
  });

  it('[ALE-30] [CL-ALE-16] goes, joined at its supersession, when the next entry begins', () => {
    const expected = { entries: [SECOND, THIRD], updateIds: [11, 12] };
    expect(chainOf({ entries: ENTRIES, updates: UPDATES }, [at(30)])).toStrictEqual(expected);
    expect(chainOf({ entries: WITHOUT_THIRD, updates: UPDATES }, [at(30)])).toStrictEqual(expected);
  });

  it('[ALE-30] [CL-ALE-16] reads the span of the row, not of its changes, when there is one', () => {
    // the changes alone would date the third entry from hour 20 to hour 30
    const entries = [ENTRIES[0], ENTRIES[1], entry(3, 22, 28), ENTRIES[3]].filter(
      (row) => row !== undefined,
    );
    expect(chainOf({ entries, updates: UPDATES }, [at(21)])).toStrictEqual(ALL_GONE);
    expect(chainOf({ entries, updates: UPDATES }, [at(29)])).toStrictEqual(ALL_GONE);
    expect(chainOf({ entries, updates: UPDATES }, [at(22)])).toStrictEqual(THIRD_KEPT);
  });

  it('[ALE-30] [CL-ALE-16] stays when it was never superseded, joined long after', () => {
    expect(chainOf({ entries: ENTRIES, updates: UPDATES }, [at(900)])).toStrictEqual({
      entries: [SECOND, THIRD],
      updateIds: [11, 12],
    });
  });

  it('[ALE-30] [CL-ALE-16] stays when one of two remaining events joined it, in any order', () => {
    const joinedAt = [at(5), at(25)];
    const rows = { entries: ENTRIES, updates: UPDATES };
    expect(chainOf(rows, joinedAt)).toStrictEqual(THIRD_KEPT);
    expect(chainOf(rows, joinedAt.toReversed())).toStrictEqual(THIRD_KEPT);
  });

  it('[ALE-30] [CL-ALE-16] stays without the change of the event that produced it', () => {
    // the schedule changes made from it name no event, and stay with their entries
    expect(chainOf({ entries: ENTRIES, updates: UPDATES }, [at(15)])).toStrictEqual({
      entries: [],
      updateIds: [11],
    });
  });

  it('[ALE-30] [CL-ALE-16] starts a new chain at a later change of the event', () => {
    const later = change(
      12,
      { hours: 20, event: EVENT },
      { fromEntryId: 2, toEntryId: 3, ...MOVED },
    );
    const entries = [entry(1, 0, 10), entry(2, 10, 20), entry(3, 20, null)];
    expect(chainOf({ entries, updates: [BY_EVENT, later] }, [at(15)])).toStrictEqual({
      entries: [{ entryId: 3, replacedEntryId: 2, firstChange: later }],
      updateIds: [11, 12],
    });
  });
});

describe('the changes around the chain', () => {
  it('[ALE-30] [CL-ALE-16] keeps the change of another event, between two chains', () => {
    const byOther = change(
      12,
      { hours: 20, event: OTHER_EVENT },
      { fromEntryId: 2, toEntryId: 3, ...MOVED },
    );
    const again = change(
      13,
      { hours: 30, event: EVENT },
      { fromEntryId: 3, toEntryId: 4, ...MOVED },
    );
    expect(chainOf({ entries: ENTRIES, updates: [BY_EVENT, byOther, again] })).toStrictEqual({
      entries: [SECOND, { entryId: 4, replacedEntryId: 3, firstChange: again }],
      updateIds: [11, 13],
    });
  });

  it('[ALE-30] [CL-ALE-16] takes a change in place exactly when its entry goes', () => {
    const previous = { scheduledStartAt: at(48).toISOString(), isStartTimeTbd: true };
    const updates = [
      change(10, { hours: 5, event: null }, { entryId: 1, previous }),
      BY_EVENT,
      change(12, { hours: 15, event: null }, { entryId: 2, previous }),
    ];
    const entries = [entry(1, 0, 10), entry(2, 10, null)];
    expect(chainOf({ entries, updates })).toStrictEqual({
      entries: [SECOND],
      updateIds: [11, 12],
    });
    // joined, the second entry stays, and the move of its start with it
    expect(chainOf({ entries, updates }, [at(12)])).toStrictEqual({
      entries: [],
      updateIds: [11],
    });
  });

  it('[ALE-30] [CL-ALE-16] never reads an update of another kind', () => {
    const updates: Change[] = [
      { ...change(9, { hours: 5, event: EVENT }, 'no known shape'), kind: 'event_added' },
      { ...BY_EVENT, id: 10, kind: 'source_added' },
      BY_EVENT,
    ];
    const entries = [entry(1, 0, 10), entry(2, 10, null)];
    expect(chainOf({ entries, updates })).toStrictEqual({ entries: [SECOND], updateIds: [11] });
  });

  it.each([
    { detail: {} },
    { detail: null },
    { detail: { fromEntryId: 1, reason: 'secret-value' } },
    { detail: { fromEntryId: 'secret-value', toEntryId: 2 } },
    { detail: { fromEntryId: 1.5, toEntryId: 2 } },
    { detail: { entryId: 'secret-value', previous: {} } },
  ])('[ALE-30] throws on the unknown shape $detail and quotes nothing of it', ({ detail }) => {
    const updates = [BY_EVENT, change(1208, { hours: 20, event: null }, detail)];
    let thrown: unknown;
    try {
      chainOf({ entries: ENTRIES, updates });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toStrictEqual(
      new Error('The expected-game change 1208 has a detail of an unknown shape'),
    );
    expect(thrown).not.toHaveProperty('cause');
  });
});
