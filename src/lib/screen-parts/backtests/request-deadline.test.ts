import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { requestDeadlineShortText, requestDeadlineText } from './request-deadline';

import type { ShownDeadline } from './request-deadline';
import type { NoNextGameReason } from '@/lib/stats-engine';

// The game of 10 November 2026 in the US, at 19:30 in New York, 01:30 on the 11th in Paris.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const GAME: ShownDeadline = { kind: 'game', scheduledStartAt: TIP_OFF, isStartTimeTbd: false };
// 00:00 US Eastern time on 10 November, the deemed start of a game whose time is to be
// determined, and 18:00 in Paris the day before.
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 5));
const DAY_BEFORE = toEpochMs(Date.UTC(2026, 10, 9, 17));
// 23:30 UTC on 9 November: already the 10th in Paris, still the 9th in New York.
const LATE_ON_THE_NINTH = toEpochMs(Date.UTC(2026, 10, 9, 23, 30));
const TO_BE_DETERMINED: ShownDeadline = {
  kind: 'game',
  scheduledStartAt: DEEMED_START,
  isStartTimeTbd: true,
};
const MINUTE = 60_000;
const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';
const IN_FULL = 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US';

describe('the deadline of a request to do', () => {
  it('[BKT-16] [IHM-20] writes the game in full in the owner zone, with the time remaining before it', () => {
    expect(requestDeadlineText(GAME, toEpochMs(TIP_OFF - 320 * MINUTE), PARIS)).toStrictEqual({
      deadline: IN_FULL,
      timeRemaining: 'in 5 h 20',
    });
    expect(requestDeadlineText(GAME, toEpochMs(TIP_OFF - 320 * MINUTE), NEW_YORK)).toStrictEqual({
      deadline: 'Tuesday 10 November 2026, 19:30 New York time',
      timeRemaining: 'in 5 h 20',
    });
  });

  it('[BKT-16] [CL-BKT-24] writes a time to be determined in whole days', () => {
    expect(requestDeadlineText(TO_BE_DETERMINED, DAY_BEFORE, PARIS)).toStrictEqual({
      deadline: 'Tuesday 10 November 2026, time TBD',
      timeRemaining: 'tomorrow',
    });
  });

  it('[BKT-16] [CL-BKT-24] [CL-IHM-04] counts the whole days of a time to be determined from the owner day in his zone', () => {
    expect(
      [PARIS, NEW_YORK].map((zone) =>
        requestDeadlineText(TO_BE_DETERMINED, LATE_ON_THE_NINTH, zone),
      ),
    ).toStrictEqual([
      { deadline: 'Tuesday 10 November 2026, time TBD', timeRemaining: 'today' },
      { deadline: 'Tuesday 10 November 2026, time TBD', timeRemaining: 'tomorrow' },
    ]);
  });

  it('[BKT-16] [CL-BKT-23] keeps the game and shows no time remaining from its start on', () => {
    expect(requestDeadlineText(GAME, toEpochMs(TIP_OFF - 1), PARIS)).toStrictEqual({
      deadline: IN_FULL,
      timeRemaining: 'in less than 1 min',
    });
    expect(requestDeadlineText(GAME, TIP_OFF, PARIS)).toStrictEqual({
      deadline: IN_FULL,
      timeRemaining: null,
    });
  });

  it('[STA-26] says that no game is scheduled, with its reason, and no time remaining', () => {
    const reasons: readonly (readonly [NoNextGameReason, string])[] = [
      ['offseason', 'Offseason'],
      ['team_eliminated', 'Team eliminated'],
      ['player_without_team', 'Player without a team'],
      ['schedule_not_published', 'Schedule not published'],
    ];

    expect(
      reasons.map(([reason]) =>
        requestDeadlineText({ kind: 'no_game_scheduled', reason }, TIP_OFF, PARIS),
      ),
    ).toStrictEqual(
      reasons.map(([, text]) => ({
        deadline: `No game scheduled: ${text}`,
        timeRemaining: null,
      })),
    );
  });

  it('[CL-STA-28] says why the schedule cannot tell, never that no game is scheduled', () => {
    expect(
      requestDeadlineText(
        { kind: 'schedule_not_read', candidates: ['2026-27', '2027-28'] },
        TIP_OFF,
        PARIS,
      ),
    ).toStrictEqual({
      deadline:
        'Not known yet: the schedule of the season is not read. It shows after the next statistics update.',
      timeRemaining: null,
    });
    expect(requestDeadlineText({ kind: 'player_not_found' }, TIP_OFF, PARIS)).toStrictEqual({
      deadline:
        'Not known: the player of this request could not be found. Reload the screen to see the request as it stands.',
      timeRemaining: null,
    });
  });
});

describe('the deadline text of a list of games, in the short form', () => {
  it('[BKT-18] [CL-IHM-04] [IHM-14] writes the game in the short form in the owner zone, with the time remaining before it', () => {
    expect(requestDeadlineShortText(GAME, toEpochMs(TIP_OFF - 320 * MINUTE), PARIS)).toStrictEqual({
      deadline: 'Wed 11 Nov 2026, 01:30 — Tuesday evening in the US',
      timeRemaining: 'in 5 h 20',
    });
    expect(requestDeadlineShortText(GAME, TIP_OFF, NEW_YORK)).toStrictEqual({
      deadline: 'Tue 10 Nov 2026, 19:30',
      timeRemaining: null,
    });
  });

  it('[BKT-18] [CL-BKT-24] writes a time to be determined as its short date and "time TBD"', () => {
    expect(requestDeadlineShortText(TO_BE_DETERMINED, DAY_BEFORE, PARIS)).toStrictEqual({
      deadline: 'Tue 10 Nov 2026, time TBD',
      timeRemaining: 'tomorrow',
    });
  });

  it('[CL-BKT-23] says why there is no game as the full form does, with no time remaining', () => {
    expect(
      requestDeadlineShortText(
        { kind: 'no_game_scheduled', reason: 'team_eliminated' },
        TIP_OFF,
        PARIS,
      ),
    ).toStrictEqual({ deadline: 'No game scheduled: Team eliminated', timeRemaining: null });
  });
});
