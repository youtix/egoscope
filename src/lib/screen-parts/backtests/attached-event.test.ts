import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { attachedEventText } from './attached-event';

import type { AttachedEvent } from '@/lib/backtests';

// The game of 10 November 2026 in the US, at 19:30 in New York, 01:30 on the 11th in Paris.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
// 00:00 US Eastern time on 11 November, the deemed start of a game whose time is to be
// determined, and 18:00 in Paris the day before.
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 11, 5));
const DAY_BEFORE = toEpochMs(Date.UTC(2026, 10, 10, 17));
const BEFORE_TIP_OFF = toEpochMs(TIP_OFF - 320 * 60_000);
const PARIS = 'Europe/Paris';
const IN_PARIS = 'Wed 11 Nov 2026, 01:30 — Tuesday evening in the US';

/** An attached event of a media storm, its expected game and timing as given. */
function eventOf(
  given: Pick<AttachedEvent, 'expectedGame' | 'timing'> &
    Partial<Pick<AttachedEvent, 'isDismissed'>>,
): AttachedEvent {
  return {
    id: 7,
    description: 'Every outlet covered him on the same day.',
    eventType: { id: 'media-storm', name: 'Media storm' },
    referenceAt: toEpochMs(Date.UTC(2026, 10, 9, 8)),
    isDismissed: false,
    ...given,
  };
}

/** The expected game starting at `scheduledStartAt`, its time set unless said otherwise. */
const game = (scheduledStartAt = TIP_OFF, isStartTimeTbd = false) =>
  ({ kind: 'game', gameId: 3, scheduledStartAt, isStartTimeTbd }) as const;

const LINK = 'Media storm: Every outlet covered him on the same day.';

describe('the line of an event attached to a request', () => {
  it('[BKT-18] [CL-IHM-04] shows an upcoming game in the short form in the owner zone, with the time remaining, and no mention', () => {
    const event = eventOf({ expectedGame: game(), timing: 'upcoming' });

    expect(attachedEventText(event, BEFORE_TIP_OFF, PARIS)).toStrictEqual({
      link: LINK,
      timing: 'Upcoming',
      mention: null,
      game: IN_PARIS,
      timeRemaining: 'in 5 h 20',
    });
    expect(attachedEventText(event, BEFORE_TIP_OFF, 'Asia/Tokyo').game).toBe(
      'Wed 11 Nov 2026, 09:30 — Tuesday evening in the US',
    );
  });

  it('[BKT-18] [CL-BKT-24] shows a time to be determined as "time TBD", never 00:00, with the time remaining in whole days', () => {
    const event = eventOf({ expectedGame: game(DEEMED_START, true), timing: 'upcoming' });

    expect(attachedEventText(event, DAY_BEFORE, PARIS)).toStrictEqual({
      link: LINK,
      timing: 'Upcoming',
      mention: null,
      game: 'Wed 11 Nov 2026, time TBD',
      timeRemaining: 'tomorrow',
    });
  });

  it('[CA-BKT-11] [BKT-18] shows a played game as "Played", with the mention that the backtest comes after it and no time remaining', () => {
    const event = eventOf({ expectedGame: game(), timing: 'played' });

    expect(attachedEventText(event, TIP_OFF, PARIS)).toStrictEqual({
      link: LINK,
      timing: 'Played',
      mention: 'the backtest will come after the game',
      game: IN_PARIS,
      timeRemaining: null,
    });
  });

  it('[CL-BKT-23] says that no game is scheduled, with its reason, and gives neither timing, mention nor time remaining', () => {
    const event = eventOf({
      expectedGame: { kind: 'no_game_scheduled', reason: 'offseason' },
      timing: null,
    });

    expect(attachedEventText(event, BEFORE_TIP_OFF, PARIS)).toStrictEqual({
      link: LINK,
      timing: null,
      mention: null,
      game: 'No game scheduled: Offseason',
      timeRemaining: null,
    });
  });

  it('[CL-STA-28] says why the schedule cannot tell the game, never that no game is scheduled', () => {
    const event = eventOf({
      expectedGame: { kind: 'schedule_not_read', candidates: ['2026-27', '2027-28'] },
      timing: null,
    });

    expect(attachedEventText(event, BEFORE_TIP_OFF, PARIS)).toStrictEqual({
      link: LINK,
      timing: null,
      mention: null,
      game: 'Not known yet: the schedule of the season is not read. It shows after the next statistics update.',
      timeRemaining: null,
    });
  });
});
