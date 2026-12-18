import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { measuredGameTiming, movedDeadline, orderAttachedEvents, urgentEvent } from './urgency';

import type { AttachedEventGame, UrgencyGame } from './urgency';

// The instant of the read, Sunday 8 November 2026 at noon in New York.
const NOW = Date.UTC(2026, 10, 8, 17, 0);
// Tuesday 10 November 2026, 19:30 New York time, and the game of that day.
const NOV_10_START = Date.UTC(2026, 10, 11, 0, 30);
const NOV_10: UrgencyGame = { gameId: 110, scheduledStartAt: NOV_10_START };
// Friday 13 November 2026, whose time is to be determined: its deemed start is 00:00 New
// York time that day (STA-31, CL-STA-14), five hours behind UTC in winter.
const NOV_13_TBD: UrgencyGame = { gameId: 113, scheduledStartAt: Date.UTC(2026, 10, 13, 5, 0) };
// Saturday 7 November 2026, 19:30 New York time: started before NOW.
const NOV_7: UrgencyGame = { gameId: 107, scheduledStartAt: Date.UTC(2026, 10, 8, 0, 30) };

/** An attached event, neither dismissed nor withdrawn unless said, with its expected game. */
function attached(
  playerEventId: number,
  expectedGame: UrgencyGame | null,
  isDismissed = false,
): AttachedEventGame {
  return { playerEventId, isDismissed, expectedGame };
}

const ids = (events: readonly AttachedEventGame[]) => events.map((event) => event.playerEventId);

// Events with distinct identifiers over a few starts and read instants, so that ties abound.
const instant = fc.integer({ min: 0, max: 4 });
const game = fc.record({ gameId: fc.integer({ min: 1, max: 5 }), scheduledStartAt: instant });
const attachedEvents = fc.uniqueArray(
  fc.record({
    playerEventId: fc.integer({ min: 1, max: 40 }),
    isDismissed: fc.boolean(),
    expectedGame: fc.option(game, { nil: null }),
  }),
  { selector: ({ playerEventId }) => playerEventId, maxLength: 12, size: 'max' },
);

/**
 * The order found another way: one sort per key, the last key first, each keeping on ties
 * the order of the sort before, then the events without a known game moved to the end.
 */
function orderedByPasses(events: readonly AttachedEventGame[]): readonly AttachedEventGame[] {
  const sorted = events
    .toSorted((one, other) => one.playerEventId - other.playerEventId)
    .toSorted(
      (one, other) =>
        (one.expectedGame?.scheduledStartAt ?? 0) - (other.expectedGame?.scheduledStartAt ?? 0),
    );
  return [
    ...sorted.filter((event) => event.expectedGame !== null),
    ...sorted.filter((event) => event.expectedGame === null),
  ];
}

/** The urgent event found another way: the first of the upcoming, by start then identifier. */
function urgentByFilter(events: readonly AttachedEventGame[], at: number) {
  const upcoming = events.filter(
    (event) =>
      !event.isDismissed && event.expectedGame !== null && event.expectedGame.scheduledStartAt > at,
  );
  return orderedByPasses(upcoming)[0];
}

describe('measuredGameTiming', () => {
  it('[BKT-18] [CL-BKT-23] is upcoming until the scheduled start of the expected game, played from that start', () => {
    expect(measuredGameTiming(NOV_10, NOW)).toBe('upcoming');
    expect(measuredGameTiming(NOV_10, NOV_10_START - 1)).toBe('upcoming');
    expect(measuredGameTiming(NOV_10, NOV_10_START)).toBe('played');
    expect(measuredGameTiming(NOV_10, NOV_10_START + 1)).toBe('played');
  });

  it('[BKT-18] [CL-BKT-24] judges a game whose time is to be determined from its deemed start', () => {
    const deemedStart = NOV_13_TBD.scheduledStartAt;
    expect(measuredGameTiming(NOV_13_TBD, deemedStart - 1)).toBe('upcoming');
    expect(measuredGameTiming(NOV_13_TBD, deemedStart)).toBe('played');
  });
});

describe('orderAttachedEvents', () => {
  it('[BKT-18] [CL-BKT-24] lists the events by the start of their expected game, those without a known game last, then by identifier', () => {
    const events = [
      attached(9, null),
      attached(8, NOV_13_TBD),
      attached(3, null),
      attached(7, NOV_10),
      attached(5, NOV_7, true),
      attached(4, NOV_10),
    ];

    expect(ids(orderAttachedEvents(events))).toStrictEqual([5, 4, 7, 8, 3, 9]);
  });

  it('[BKT-18] gives the order of the sorts key by key, whatever the order given', () => {
    fc.assert(
      fc.property(
        attachedEvents.chain((events) =>
          fc.tuple(fc.constant(events), fc.shuffledSubarray(events, { minLength: events.length })),
        ),
        ([events, reordered]) => {
          expect(orderAttachedEvents(reordered)).toStrictEqual(orderedByPasses(events));
        },
      ),
    );
  });
});

describe('urgentEvent', () => {
  it('[BKT-18] [CL-BKT-23] gives the upcoming event whose expected game starts first', () => {
    const events = [attached(1, NOV_13_TBD), attached(2, NOV_10), attached(3, NOV_7)];

    expect(urgentEvent(events, NOW)).toStrictEqual(attached(2, NOV_10));
  });

  it('[BKT-14] [BKT-18] leaves out a dismissed event, whose request loses the urgency it gave', () => {
    const events = [attached(2, NOV_10, true), attached(1, NOV_13_TBD)];

    expect(urgentEvent(events, NOW)).toStrictEqual(attached(1, NOV_13_TBD));
    expect(urgentEvent([attached(2, NOV_10, true)], NOW)).toBeUndefined();
  });

  it('[BKT-18] [CA-BKT-11] gives no urgency once every expected game has started', () => {
    const events = [attached(1, NOV_7), attached(2, NOV_10)];

    expect(urgentEvent(events, NOV_10_START - 1)).toStrictEqual(attached(2, NOV_10));
    expect(urgentEvent(events, NOV_10_START)).toBeUndefined();
  });

  it('[BKT-18] [CL-BKT-23] gives no urgency for an event whose expected game is not known', () => {
    const none: readonly AttachedEventGame[] = [];

    expect(urgentEvent([attached(1, null)], NOW)).toBeUndefined();
    expect(urgentEvent(none, NOW)).toBeUndefined();
  });

  it('[BKT-18] gives the lowest identifier of the events of the earliest game', () => {
    const events = [attached(6, NOV_10), attached(4, NOV_10), attached(5, NOV_13_TBD)];

    expect(urgentEvent(events, NOW)).toStrictEqual(attached(4, NOV_10));
  });

  it('[BKT-18] gives the first upcoming event that is neither dismissed nor without a game, whatever the instant', () => {
    fc.assert(
      fc.property(attachedEvents, instant, (events, at) => {
        expect(urgentEvent(events, at)).toStrictEqual(urgentByFilter(events, at));
      }),
    );
  });
});

describe('movedDeadline', () => {
  it('[BKT-07] [TEL-09] gives the added event when the request had no urgent deadline', () => {
    const added = attached(2, NOV_13_TBD);

    expect(movedDeadline([], added, NOW)).toStrictEqual(added);
    expect(movedDeadline([attached(1, NOV_7), attached(3, null)], added, NOW)).toStrictEqual(added);
  });

  it('[BKT-07] [TEL-09] gives the added event whose game comes before the deadline', () => {
    const added = attached(2, NOV_10);

    expect(movedDeadline([attached(1, NOV_13_TBD)], added, NOW)).toStrictEqual(added);
  });

  it('[BKT-07] [TEL-09] gives none when the deadline stays the same game', () => {
    const deadline = [attached(1, NOV_10)];
    const added = [
      attached(2, NOV_13_TBD),
      attached(3, NOV_10),
      attached(4, NOV_7),
      attached(5, null),
    ];

    expect(added.map((event) => movedDeadline(deadline, event, NOW))).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('[BKT-07] [BKT-14] [TEL-09] gives none when the request gets no urgent deadline', () => {
    expect(movedDeadline([], attached(6, null), NOW)).toBeUndefined();
    expect(movedDeadline([], attached(7, NOV_10, true), NOW)).toBeUndefined();
  });

  it('[BKT-07] [TEL-09] gives the urgent event after the attachment exactly when its game differs from the one before', () => {
    fc.assert(
      fc.property(attachedEvents, instant, (events, at) => {
        const [added, ...existing] = events;
        fc.pre(added !== undefined);
        const before = urgentByFilter(existing, at);
        const after = urgentByFilter(events, at);
        const isMoved = after?.expectedGame?.gameId !== before?.expectedGame?.gameId;
        expect(movedDeadline(existing, added, at)).toStrictEqual(isMoved ? after : undefined);
      }),
    );
  });
});
