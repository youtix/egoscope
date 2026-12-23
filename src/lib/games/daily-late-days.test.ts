import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games, incidents, outboxFacts } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertLeagueSeason, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { lateDays } from './daily-late-days';

import type { RecentRun } from './daily-timing';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const utc = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// The update due on 8 November 2026 at 15:00 in Paris, whose competition day is the 7th.
const AT = utc(8, 14);
// The pass that settles the series in the tests that name it.
const PASS_ID = '9c4f1a2e-6b3d-4e58-8a07-2d5e9b1c7f30';
const day = (on: string) => toIsoDate(on);
const late = (on: string, trigger: RecentRun['trigger'] = 'scheduled'): RecentRun => ({
  competitionDayOn: day(on),
  trigger,
  result: 'source_late',
});
const succeeded = (on: string, trigger: RecentRun['trigger'] = 'scheduled'): RecentRun => ({
  competitionDayOn: day(on),
  trigger,
  result: 'succeeded',
});

/** The series as a server instance loads it, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_daily_late_days');
  return import('./daily-late-days');
}

describe('the late days of the daily update', () => {
  beforeEach(() => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    return installFakeClock(fixedClock(AT));
  });

  it('[CL-TRV-23] breaks the series on a day with games and no run, and knows nothing before the earliest run', () => {
    const played = new Set([day('2026-11-05'), day('2026-11-04'), day('2026-11-01')]);
    expect(lateDays(day('2026-11-07'), [late('2026-11-04')], played)).toBe(1);
    expect(lateDays(day('2026-11-07'), [late('2026-11-05'), late('2026-11-04')], played)).toBe(3);
    expect(lateDays(day('2026-11-07'), [], played)).toBe(1);
    // A run without a competition day, older than any, sets no bound.
    const dayless = { competitionDayOn: null, trigger: 'on_demand', result: 'failed' } as const;
    const runs = [late('2026-11-05'), late('2026-11-04'), dayless];
    expect(lateDays(day('2026-11-07'), runs, played)).toBe(3);
  });

  it('[CL-TRV-23] ends the series on a day whose manual run succeeded after its scheduled run ended source late', () => {
    const played = new Set([day('2026-11-05')]);
    const runs = [succeeded('2026-11-05', 'on_demand'), late('2026-11-05')];
    expect(lateDays(day('2026-11-07'), runs, played)).toBe(1);
  });

  it('[CL-TRV-23] counts a late day whose manual run found no refresh either', () => {
    const played = new Set([day('2026-11-05')]);
    const runs = [late('2026-11-05', 'on_demand'), late('2026-11-05')];
    expect(lateDays(day('2026-11-07'), runs, played)).toBe(2);
  });

  describe('the series in the database', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
    let db: Database;
    let loaded: Awaited<ReturnType<typeof load>>;

    beforeEach(async () => {
      loaded = await load();
      const database = await createTestDatabase();
      db = database.db;
      onTestFinished(database.close);
      await insertLeagueSeason(db, '2026-27');
    }, DATABASE_TEST_TIMEOUT_MS);

    const sourceLate = async () =>
      db
        .select({ openedAt: incidents.openedAt, status: incidents.status })
        .from(incidents)
        .where(
          and(
            eq(incidents.kind, 'stats_source_unavailable'),
            eq(incidents.causeKey, 'source_late'),
          ),
        );
    const settle = async (input: Parameters<typeof loaded.settleLateDays>[1]) =>
      db.transaction(async (tx) => loaded.settleLateDays(tx, input));
    // "Stats source unavailable" open since the last refresh, at 12:30 UTC on the 6th.
    const OPEN_SINCE_SIXTH = [{ openedAt: new Date(utc(6, 12, 30)), status: 'open' }];
    const SERIES = {
      found: 'no_refresh',
      hasLanded: false,
      trigger: 'scheduled',
      competitionDay: day('2026-11-07'),
      lastRefreshAt: utc(6, 12, 30),
    } as const;

    it('[CL-TRV-23] [STA-37] opens the incident on the second late day, a day without games between, whose run settles no late day, since the last refresh', async () => {
      // Late on the 5th, no game on the 6th, whose run succeeded, late on the 7th.
      const beforeSixth = [late('2026-11-05'), succeeded('2026-11-04')];
      const recentRuns = [succeeded('2026-11-06'), ...beforeSixth];

      await settle({ ...SERIES, recentRuns: [succeeded('2026-11-05')] });
      await expect(sourceLate()).resolves.toStrictEqual([]);
      // The run of the 6th, a day without games, after the late 5th: nothing opens yet.
      const sixth = { found: 'no_competition_day', competitionDay: day('2026-11-06') } as const;
      await settle({ ...SERIES, ...sixth, recentRuns: beforeSixth });
      await expect(sourceLate()).resolves.toStrictEqual([]);
      await settle({ ...SERIES, recentRuns });

      await expect(sourceLate()).resolves.toStrictEqual(OPEN_SINCE_SIXTH);
    });

    it('[CL-TRV-23] [TRV-33] counts the scheduled run of a day only: a manual run neither adds a late day nor counts as one', async () => {
      const manualLate = [
        late('2026-11-05', 'on_demand'),
        { ...late('2026-11-05'), result: 'failed' } as const,
      ];

      await settle({ ...SERIES, recentRuns: manualLate });
      await settle({ ...SERIES, trigger: 'on_demand', recentRuns: [late('2026-11-05')] });
      await settle({ ...SERIES, recentRuns: [late('2026-11-05'), succeeded('2026-11-05')] });

      await expect(sourceLate()).resolves.toStrictEqual([]);
    });

    it.each(['postponed', 'canceled'] as const)(
      '[CL-TRV-23] [STA-37] takes a day whose games are all %s for a day without games',
      async (status) => {
        // The one game of the 5th is not played: late on the 4th and on the 7th.
        await db.update(games).set({ status }).where(eq(games.gameDayOn, '2026-11-05'));

        await settle({ ...SERIES, recentRuns: [succeeded('2026-11-05'), late('2026-11-04')] });

        await expect(sourceLate()).resolves.toStrictEqual(OPEN_SINCE_SIXTH);
      },
    );

    it('[CL-TRV-23] opens nothing in a scheduled run whose refresh landed after a late day', async () => {
      const landed = { found: 'refresh', hasLanded: true } as const;

      await settle({ ...SERIES, ...landed, recentRuns: [late('2026-11-05')] });

      await expect(sourceLate()).resolves.toStrictEqual([]);
    });

    it('[CL-TRV-23] [STA-37] opens the incident after the late days of its parameter, the day of the earliest run counted', async () => {
      await setOwnerParam(db, 'scheduler.statsLateDaysBeforeIncident', 3);

      await settle({ ...SERIES, recentRuns: [late('2026-11-05')] });
      const twoDays = await sourceLate();
      await settle({ ...SERIES, recentRuns: [late('2026-11-05'), late('2026-11-04')] });

      expect(twoDays).toStrictEqual([]);
      await expect(sourceLate()).resolves.toStrictEqual(OPEN_SINCE_SIXTH);
    });

    it('[CL-TRV-23] [STA-37] [TEL-15] closes the incident when a refresh lands, whatever the trigger and after a day without games, in the pass given', async () => {
      const first = { ...SERIES, lastRefreshAt: null, passId: PASS_ID };
      await settle({ ...first, recentRuns: [late('2026-11-05')] });
      await settle({ ...SERIES, found: 'no_competition_day', recentRuns: [] });
      const open = await sourceLate();
      const landed = {
        found: 'no_competition_day',
        hasLanded: true,
        trigger: 'on_demand',
      } as const;
      await settle({ ...SERIES, ...landed, recentRuns: [], passId: PASS_ID });

      expect(open).toStrictEqual([{ openedAt: new Date(AT), status: 'open' }]);
      await expect(sourceLate()).resolves.toStrictEqual([
        { openedAt: new Date(AT), status: 'closed' },
      ]);
      const facts = await db
        .select({ kind: outboxFacts.kind, passId: outboxFacts.passId })
        .from(outboxFacts)
        .orderBy(outboxFacts.id);
      expect(facts).toStrictEqual([
        { kind: 'incident_opened', passId: PASS_ID },
        { kind: 'incident_closed', passId: PASS_ID },
      ]);
    });
  });
});
