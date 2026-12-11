import { render, within } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { cases, createTestDatabase, games, trackedCases } from '@/lib/db';
import { resetParam, setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCategoryChange,
  insertDetectedTrackedCase,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertTrackedDecision,
  insertTrackedGameResult,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Sunday 8 November 2026, noon in New York: the league's 2026-27 season is played up to the
// 7th, and team 1 plays next on the 10th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR_MS = 3_600_000;
// The detected event's reference instant and its case's creation, that morning: 13:00 and
// 14:00 Paris time.
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 12));
const CREATED = toEpochMs(Date.UTC(2026, 10, 8, 13));
// A reference instant after the season's last game: Thursday 1 July 2027.
const AFTER_SEASON = toEpochMs(Date.UTC(2027, 6, 1));
const PLAYER = leaguePlayerId('p01');
// Team 1's game of Tuesday 10 November 2026 in the US starts at 01:30 on the 11th in Paris.
const GAME_IN_FULL = 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US';
const EXPECTED_NOTE = 'Expected only: the measured game is set once the game has been played';
const FORECAST_COLUMNS = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'increase',
  announcedMeanGap: 0.6,
  forecastCaseCount: 12,
  forecastProfileConfidence: 'medium',
} as const;

/** The block of a build that serves `lot`, which reads the lot when it loads. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { TrackingBlock } = await import('./tracking-block');
  return TrackingBlock;
}

/** The block of case `caseId` of the Lot 2 build, rendered as the page renders it. */
async function openCase(caseId: number | string): Promise<HTMLElement> {
  const TrackingBlock = await blockOfLot('2');
  return render(await TrackingBlock({ caseId: String(caseId) })).container;
}

type Fact = readonly [string, string];

/** The facts of the block in their order: the label, a glossary term's own button when it is one, and the text of the value. */
function factsOf(view: HTMLElement): readonly Fact[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index): Fact => [
      within(term).queryByRole('button')?.textContent ?? term.textContent,
      values[index]?.textContent ?? '',
    ]);
}

describe('the tracking block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** A tracked case of a detected event dated that morning, created at `createdAt`, its measured game `measuredGameId` if any. */
  async function trackedCaseOf(
    options: Readonly<{ createdAt?: number; measuredGameId?: number }> = {},
  ) {
    const { createdAt = CREATED, measuredGameId } = options;
    return insertDetectedTrackedCase(db, {
      playerId: PLAYER,
      overrides: {
        createdAt: new Date(createdAt),
        computedAt: new Date(createdAt),
        referenceInstantAt: new Date(REFERENCE),
        ...(measuredGameId !== undefined && {
          measuredGameId,
          statusReason: 'baseline_building' as const,
        }),
      },
    });
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: PLAYER, source: 'p01', season: '2026-27' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-16] is absent while the build serves Lot 1, before any database read', async () => {
    const tracked = await trackedCaseOf();
    const TrackingBlock = await blockOfLot('1');

    await expect(TrackingBlock({ caseId: String(tracked.caseId) })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it.each(['0', '-1', 'abc', '12x', '2147483648', '1.5', '1e0', '0x1', '01', ''])(
    '[CL-IHM-19] is absent for the address %j, which holds no case number, and sends nothing to the database',
    async (caseId) => {
      const TrackingBlock = await blockOfLot('2');

      await expect(TrackingBlock({ caseId })).resolves.toBeNull();
      expect(harness.getDb).not.toHaveBeenCalled();
    },
  );

  it('[SUI-03] is absent for a historical case and for a number that names no case', async () => {
    await trackedCaseOf();
    const historical = await insertAwaitingCase(db, {
      playerId: PLAYER,
      overrides: { origin: 'historical' },
    });
    const TrackingBlock = await blockOfLot('2');

    await expect(TrackingBlock({ caseId: String(historical.id) })).resolves.toBeNull();
    await expect(TrackingBlock({ caseId: '9999' })).resolves.toBeNull();
  });

  it('[SUI-03] [SUI-06] [CL-SUI-12] shows a case that awaits its game: its creation, its expected game after the reference instant as expected only, and the status instead of a forecast', async () => {
    const tracked = await trackedCaseOf();
    await insertForecastVersion(db, {
      trackedCaseId: tracked.id,
      overrides: {
        source: 'player_profile',
        level: 'probable',
        direction: 'increase',
        announcedMeanGap: 0.6,
        caseCount: 12,
        profileConfidence: 'medium',
      },
    });

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)).toStrictEqual([
      ['Created', 'Sunday 8 November 2026, 14:00 Paris time'],
      ['Recording', 'Recorded in time'],
      ['Expected game', `${GAME_IN_FULL}${EXPECTED_NOTE}`],
    ]);
    expect(within(view).getByRole('region', { name: 'Awaiting game' })).toHaveTextContent(
      /^Awaiting game$/u,
    );
    expect(view).not.toHaveTextContent(/forecast|probable|increase|Player profile/iu);
  });

  it('[SUI-03] says that no game is in the calendar for a case whose reference instant follows the last game of the season', async () => {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: PLAYER,
      overrides: {
        createdAt: new Date(CREATED),
        computedAt: new Date(CREATED),
        referenceInstantAt: new Date(AFTER_SEASON),
      },
    });

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)).toStrictEqual([
      ['Created', 'Sunday 8 November 2026, 14:00 Paris time'],
      ['Expected game', 'No upcoming game in the calendar'],
    ]);
  });

  it('[SUI-03] [IHM-14] writes the expected game whose time is to be determined with its day and "time TBD", never 00:00', async () => {
    const tracked = await trackedCaseOf();
    const next = await teamOneGameOn(db, '2026-11-10');
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, next.gameId));

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)[2]).toStrictEqual([
      'Expected game',
      `Tuesday 10 November 2026, time TBD${EXPECTED_NOTE}`,
    ]);
  });

  it('[CL-IHM-04] [SUI-03] writes the expected game in the zone the owner set', async () => {
    const tracked = await trackedCaseOf();
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 }),
    );
    onTestFinished(async () => {
      await db.transaction(async (tx) =>
        resetParam(tx, { key: 'display.timeZone', expectedVersion: 1 }),
      );
    });

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)).toStrictEqual([
      ['Created', 'Sunday 8 November 2026, 08:00 New York time'],
      ['Recording', 'Recorded in time'],
      ['Expected game', `Tuesday 10 November 2026, 19:30 New York time${EXPECTED_NOTE}`],
    ]);
  });

  it('[SUI-03] [SUI-06] [SUI-09] [SUI-17] [SUI-19] [SUI-22] shows a measured case: its game as measured, its frozen forecast with its versions, its category, its results and its decisions after tip-off, and passes axe', async () => {
    const game = await teamOneGameOn(db, '2026-11-10');
    const tracked = await trackedCaseOf({ measuredGameId: game.gameId });
    const start = game.scheduledStartAt;
    await insertForecastVersion(db, {
      trackedCaseId: tracked.id,
      overrides: {
        effectiveAt: new Date(CREATED),
        source: 'player_profile',
        level: 'probable',
        direction: 'increase',
        announcedMeanGap: 0.6,
        caseCount: 12,
        profileConfidence: 'medium',
      },
    });
    await db
      .update(trackedCases)
      .set({ ...FORECAST_COLUMNS, forecastFrozenAt: new Date(start) })
      .where(eq(trackedCases.id, tracked.id));
    await insertCategoryChange(db, {
      trackedCaseId: tracked.id,
      overrides: {
        changedAt: new Date(start + 2 * HOUR_MS),
        category: 'neutral',
        normalizedGap: 0.1,
        gapStatus: 'provisional',
      },
    });
    await insertTrackedGameResult(db, {
      trackedCaseId: tracked.id,
      overrides: { kind: 'indicative', transmittedAt: new Date(start + 3 * HOUR_MS) },
    });
    await insertTrackedDecision(db, {
      trackedCaseId: tracked.id,
      overrides: { kind: 'event_dismissed', decidedAt: new Date(start - HOUR_MS) },
    });
    await insertTrackedDecision(db, {
      trackedCaseId: tracked.id,
      overrides: {
        kind: 'case_excluded',
        effect: 'exit',
        decidedAt: new Date(start + 4 * HOUR_MS),
      },
    });

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)).toStrictEqual([
      ['Created', 'Sunday 8 November 2026, 14:00 Paris time'],
      ['Recording', 'Recorded in time'],
      ['Measured game', GAME_IN_FULL],
      ['Forecast source', 'Player profile'],
      ['Level', 'probable'],
      ['Direction', 'increase'],
      ['Announced gap', '+0.60'],
      ['Cases', '12 valid cases'],
      ['Profile confidence', 'Medium'],
      [
        'Sun 8 Nov 2026, 14:00',
        'Player profileprobable, increaseAnnounced gap +0.6012 valid casesProfile confidence Medium',
      ],
      ['Wed 11 Nov 2026, 03:30', 'Neutral+0.10 Provisional'],
      ['Wed 11 Nov 2026, 04:30', 'Indicative'],
      ['Wed 11 Nov 2026, 05:30', 'Case excludedLeft the counts'],
    ]);
    const texts: string[] = [];
    within(view).queryAllByText((text) => {
      texts.push(text);
      return false;
    });
    await expect(axe.run(view, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    expect(() => {
      assertNoBettingWords(texts.join(' / '));
    }).not.toThrow();
  });

  it('[SUI-17] [CL-SUI-19] [CL-SUI-10] shows the decisions after tip-off in their recording order, a measured-game change decided after the start of the game it replaced included', async () => {
    const replaced = await teamOneGameOn(db, '2026-11-10');
    const measured = await teamOneGameOn(db, '2026-11-13');
    const tracked = await trackedCaseOf({ measuredGameId: measured.gameId });
    // Recorded first, decided last: after the start of the game now measured.
    await insertTrackedDecision(db, {
      trackedCaseId: tracked.id,
      overrides: {
        kind: 'case_excluded',
        effect: 'exit',
        decidedAt: new Date(measured.scheduledStartAt + HOUR_MS),
      },
    });
    // Recorded second, decided between the two games: after the start of the game it
    // replaced and before the start of the game now measured, so that only the replaced
    // game places it after tip-off.
    await insertTrackedDecision(db, {
      trackedCaseId: tracked.id,
      overrides: {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        decidedAt: new Date(replaced.scheduledStartAt + HOUR_MS),
        replacedGameStartAt: new Date(replaced.scheduledStartAt),
      },
    });
    // Recorded third, decided before both games: not after tip-off.
    await insertTrackedDecision(db, {
      trackedCaseId: tracked.id,
      overrides: {
        kind: 'event_dismissed',
        effect: 'exit',
        decidedAt: new Date(replaced.scheduledStartAt - HOUR_MS),
      },
    });

    const view = await openCase(tracked.caseId);

    const decisions = within(view).getByRole('region', { name: 'Decisions after tip-off' });
    expect(factsOf(decisions)).toStrictEqual([
      ['Sat 14 Nov 2026, 02:30', 'Case excludedLeft the counts'],
      ['Wed 11 Nov 2026, 02:30', 'Reference date correctedMeasured game changed'],
    ]);
  });

  it('[IHM-50] [SUI-09] shows nothing of a forecast for a case that is not measurable, has none frozen and holds a version in force at its tip-off', async () => {
    const game = await teamOneGameOn(db, '2026-11-10');
    const tracked = await trackedCaseOf({ measuredGameId: game.gameId });
    await db
      .update(cases)
      .set({ status: 'not_measurable', statusReason: 'insufficient_baseline' })
      .where(eq(cases.id, tracked.caseId));
    await insertForecastVersion(db, {
      trackedCaseId: tracked.id,
      overrides: {
        effectiveAt: new Date(game.scheduledStartAt - HOUR_MS),
        source: 'player_profile',
        level: 'probable',
        direction: 'increase',
        announcedMeanGap: 0.6,
        caseCount: 12,
        profileConfidence: 'medium',
      },
    });

    const view = await openCase(tracked.caseId);

    expect(factsOf(view)).toStrictEqual([
      ['Created', 'Sunday 8 November 2026, 14:00 Paris time'],
      ['Recording', 'Recorded in time'],
      ['Measured game', GAME_IN_FULL],
    ]);
    expect(view).not.toHaveTextContent(/forecast|player profile|probable|increase|Awaiting game/iu);
  });

  it('refuses to show a case without a database, a deployment fault that the error screen shows', async () => {
    const TrackingBlock = await blockOfLot('2');
    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(TrackingBlock({ caseId: '1' })).rejects.toThrow(
      'The tracking block cannot reach the database: database-not-configured.',
    );
  });
});
