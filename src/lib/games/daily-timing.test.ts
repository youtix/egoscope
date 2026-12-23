import { and, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  games,
  getDb,
  getDirectDb,
  incidents,
  outboxFacts,
  statsSourceVersions,
} from '@/lib/db';
import { withQuota } from '@/lib/quotas';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  noQueryDatabase,
  setOwnerParam,
} from '@/lib/testing';
import {
  fixedClock,
  installFakeClock,
  localOccurrenceInstant,
  toEpochMs,
  toIsoDate,
} from '@/lib/time';

import { competitionDayOf, lateDays, nextProbeAt, refreshThreshold } from './daily-timing';

import type { RecentRun } from './daily-timing';
import type { Database } from '@/lib/db';
import type { NoQueryDatabase } from '@/lib/testing';
import type { WakeProbe } from '@/lib/wake-plan';

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
  getDirectDb: vi.fn(),
}));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const INSTANCE_COUNTERS = Symbol.for('egoscope.wake-plan.instance-counters');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const utc = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// 15 March 2025: New York on summer time since the 9th, Paris on winter time until the 30th.
const fifteenthOfMarch = (hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2025, 2, 15, hour, minute));
const inParis = (on: string, time: string) =>
  localOccurrenceInstant(toIsoDate(on), time, 'Europe/Paris');
// The pass that settles the series in the tests that name it.
const PASS_ID = '9c4f1a2e-6b3d-4e58-8a07-2d5e9b1c7f30';
// Of the 25 requests a day: levels 3 to 5 may use 22.5 (STA-39), so 22 leave only the reserve.
const REQUESTS_PER_DAY = 25;
const USED_BEFORE_THE_RESERVE = 22;
// The update due on 8 November 2026 at 15:00 in Paris, whose competition day is the 7th.
const AT = utc(8, 14);
// The last tip-off of the 7th, 19:30 in New York, and its threshold three hours later.
const LAST_TIP_OFF = utc(8, 0, 30);
const THRESHOLD = utc(8, 3, 30);
// The fake's refresh, at 12:30 UTC on the 8th, and its first version.
const REFRESHED_AT = utc(8, 12, 30);
const VERSION = 'publication r1';
const SOURCE = 'sportsdataverse_espn' as const;
const WAITING = { id: 1, dueAt: AT, startedAt: AT };
const PROBE: WakeProbe = {
  kind: 'stats-source-refresh',
  dueAt: AT,
  state: { threshold: THRESHOLD, intervalMinutes: 60 },
};
const day = (on: string) => toIsoDate(on);
const late = (on: string, trigger: RecentRun['trigger'] = 'scheduled'): RecentRun => ({
  competitionDayOn: day(on),
  trigger,
  result: 'source_late',
});
const succeeded = (on: string): RecentRun => ({
  competitionDayOn: day(on),
  trigger: 'scheduled',
  result: 'succeeded',
});

/** The timing as a server instance loads it, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_daily_timing');
  return { timing: await import('./daily-timing'), wakePlan: await import('@/lib/wake-plan') };
}

/** A fake source whose publication reads are noted. */
function spiedSource() {
  const source = createFakeStatsSource();
  return { source, reads: vi.spyOn(source, 'getPublication') };
}

describe('the timing of the daily update', () => {
  beforeEach(() => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    vi.stubGlobal(INSTANCE_COUNTERS, undefined);
    return installFakeClock(fixedClock(AT));
  });

  describe('the competition day, the threshold and the probe grid', () => {
    it('[CL-TRV-03] [STA-32] takes the US Eastern date before that of the due instant', () => {
      expect(competitionDayOf(AT)).toBe('2026-11-07');
      // 00:00 in New York on the 8th, and the millisecond before it.
      expect(competitionDayOf(utc(8, 5))).toBe('2026-11-07');
      const justBefore = toEpochMs(utc(8, 5) - 1);
      expect(competitionDayOf(justBefore)).toBe('2026-11-06');
    });

    it('[STA-32] puts the threshold the delay after the last tip-off, a TBD game at its deemed start', () => {
      expect(refreshThreshold(LAST_TIP_OFF, 3)).toBe(THRESHOLD);
      // A game of the 16th whose time is not known, deemed at 00:00 in New York.
      expect(refreshThreshold(utc(16, 5), 3)).toBe(utc(16, 8));
      expect(refreshThreshold(LAST_TIP_OFF, 12)).toBe(utc(8, 12, 30));
    });

    it('[CL-TRV-03] [STA-32] [CL-TRV-23] gives the worked day and threshold of 17 November 2026', () => {
      // Due on 18 November 2026 at 15:00 in Paris; the last game of the 17th at 22:30 in New York.
      expect(competitionDayOf(utc(18, 14))).toBe('2026-11-17');
      expect(refreshThreshold(utc(18, 3, 30), 3)).toBe(utc(18, 6, 30));
      expect(inParis('2026-11-18', '07:30')).toBe(utc(18, 6, 30));
    });

    it('[CL-TRV-03] [STA-32] [CL-TRV-23] gives the worked day and threshold of 14 March 2025, New York on summer time and Paris not yet', () => {
      // 00:00 in New York on the 15th, on summer time, and the millisecond before it.
      const midnight = fifteenthOfMarch(4);
      const justBefore = toEpochMs(midnight - 1);
      // Due at 15:00 in Paris, and at 15:00 in Los Angeles.
      const dueAt = [fifteenthOfMarch(14), fifteenthOfMarch(22)];
      expect([...dueAt, midnight, justBefore].map((at) => competitionDayOf(at))).toStrictEqual([
        '2025-03-14',
        '2025-03-14',
        '2025-03-14',
        '2025-03-13',
      ]);
      // The last game of the 14th at 22:30 in New York: the threshold at 06:30 in Paris.
      expect(refreshThreshold(fifteenthOfMarch(2, 30), 3)).toBe(fifteenthOfMarch(5, 30));
      expect(inParis('2025-03-15', '06:30')).toBe(fifteenthOfMarch(5, 30));
    });

    it('[CL-TRV-23] puts the next probe one interval later, strictly after the instant', () => {
      expect(nextProbeAt(AT, AT, HOUR)).toBe(AT + HOUR);
      expect(nextProbeAt(AT, toEpochMs(AT + HOUR - 1), HOUR)).toBe(AT + HOUR);
      expect(nextProbeAt(AT, toEpochMs(AT + HOUR), HOUR)).toBe(AT + 2 * HOUR);
      expect(nextProbeAt(AT, toEpochMs(AT - HOUR), HOUR)).toBe(AT + HOUR);
      fc.assert(
        // The first instant of the grid after `at`: on the grid, after `at`, one interval at most.
        fc.property(
          fc.nat(10 * 24 * 60),
          fc.integer({ min: 1, max: 24 * 60 }),
          (offset, minutes) => {
            const at = toEpochMs(AT + offset * MINUTE);
            const next = nextProbeAt(AT, at, minutes * MINUTE);
            const isOnGrid = (next - AT) % (minutes * MINUTE) === 0;
            return isOnGrid && next > at && next - minutes * MINUTE <= Math.max(at, AT);
          },
        ),
      );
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
  });

  describe('the probe of a tick', () => {
    let stub: NoQueryDatabase;

    beforeEach(() => {
      stub = noQueryDatabase();
      vi.mocked(getDb).mockResolvedValue({ ok: true, db: stub.db });
      vi.mocked(getDirectDb).mockResolvedValue({ ok: true, db: stub.db });
    });

    it('[CL-TRV-23] [CL-TRV-25] finds a refresh made after the threshold in one conditional read, counted, without the database', async () => {
      const { timing, wakePlan } = await load();
      const { source, reads } = spiedSource();
      const probe = timing.publicationProbe(source);

      await expect(probe(PROBE, toEpochMs(AT + MINUTE))).resolves.toStrictEqual({ found: true });
      const justAfter = { ...PROBE, state: { ...PROBE.state, threshold: REFRESHED_AT - 1 } };
      await expect(probe(justAfter, toEpochMs(AT + 3 * MINUTE))).resolves.toStrictEqual({
        found: true,
      });

      // Each call has ten seconds.
      expect(reads.mock.calls.map(([call, request]) => [call.deadline, request])).toStrictEqual([
        [AT + MINUTE + 10 * SECOND, { knownVersion: null }],
        [AT + 3 * MINUTE + 10 * SECOND, { knownVersion: null }],
      ]);
      await expect(wakePlan.drainCounters()).resolves.toStrictEqual({
        ok: true,
        counters: {
          attempts: [],
          beyond: [],
          probeCalls: [
            { service: 'statsSource', at: AT + MINUTE },
            { service: 'statsSource', at: AT + 3 * MINUTE },
          ],
        },
      });
      expect(stub.attempts()).toStrictEqual([]);
    });

    it('[CL-TRV-23] moves to its next call on its interval for a refresh at the threshold, an unchanged file or a failed call', async () => {
      const { timing } = await load();
      const { source, reads } = spiedSource();
      const probe = timing.publicationProbe(source);
      const atThreshold = { ...PROBE, state: { ...PROBE.state, threshold: REFRESHED_AT } };
      const known = { threshold: REFRESHED_AT, intervalMinutes: 60, version: VERSION };

      const read = await probe(atThreshold, toEpochMs(AT + 5 * MINUTE));
      const unchanged = await probe({ ...atThreshold, state: known }, toEpochMs(AT + HOUR));
      source.inject({ kind: 'outage', times: 1 });
      const failed = await probe({ ...atThreshold, state: known }, AT);
      // The shortest interval the plan may hold, a minute.
      const everyMinute = { ...known, intervalMinutes: 1 };
      const shortest = await probe({ ...atThreshold, state: everyMinute }, AT);

      expect([read, unchanged, failed, shortest]).toStrictEqual([
        { found: false, next: { ...atThreshold, dueAt: AT + HOUR, state: known } },
        { found: false, next: { ...atThreshold, dueAt: AT + 2 * HOUR, state: known } },
        { found: false, next: { ...atThreshold, dueAt: AT + HOUR, state: known } },
        { found: false, next: { ...atThreshold, dueAt: AT + MINUTE, state: everyMinute } },
      ]);
      expect(reads.mock.calls.map(([, request]) => request.knownVersion)).toStrictEqual([
        null,
        VERSION,
        VERSION,
        VERSION,
      ]);
      expect(stub.attempts()).toStrictEqual([]);
    });

    it('[CL-TRV-23] sends a state it did not write to the database pass, without a call', async () => {
      const { timing, wakePlan } = await load();
      const { source, reads } = spiedSource();
      const probe = timing.publicationProbe(source);

      const stopped = { ...PROBE, state: { threshold: THRESHOLD, intervalMinutes: 0 } };
      const named = { ...PROBE, state: { threshold: 'soon', intervalMinutes: 60 } };
      const hourly = { ...PROBE, state: { threshold: THRESHOLD, intervalMinutes: 'hourly' } };
      const answers = [
        await probe({ ...PROBE, state: {} }, AT),
        await probe(stopped, AT),
        await probe(named, AT),
        await probe(hourly, AT),
      ];

      expect(answers).toStrictEqual([
        { found: true },
        { found: true },
        { found: true },
        { found: true },
      ]);

      expect(reads).not.toHaveBeenCalled();
      await expect(wakePlan.drainCounters()).resolves.toStrictEqual({
        ok: true,
        counters: { attempts: [], beyond: [], probeCalls: [] },
      });
    });
  });

  describe(
    'the check of a database pass and the late days',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    () => {
      let db: Database;
      let loaded: Awaited<ReturnType<typeof load>>;

      beforeEach(async () => {
        loaded = await load();
        const database = await createTestDatabase();
        db = database.db;
        onTestFinished(database.close);
        await insertLeagueSeason(db, '2026-27');
      }, DATABASE_TEST_TIMEOUT_MS);

      const publication = async () =>
        db
          .select({
            version: statsSourceVersions.version,
            refreshedAt: statsSourceVersions.sourceRefreshedAt,
            fetchedAt: statsSourceVersions.fetchedAt,
          })
          .from(statsSourceVersions)
          .where(eq(statsSourceVersions.resource, 'publication'));
      const store = async (version: string, refreshedAt: number, fetchedAt: number) =>
        db.insert(statsSourceVersions).values({
          statsSource: SOURCE,
          resource: 'publication',
          version,
          sourceRefreshedAt: new Date(refreshedAt),
          fetchedAt: new Date(fetchedAt),
        });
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
      const settle = async (input: Parameters<typeof loaded.timing.settleLateDays>[1]) =>
        db.transaction(async (tx) => loaded.timing.settleLateDays(tx, input));
      // "Stats source unavailable" open since the last refresh, at 12:30 UTC on the 6th.
      const OPEN_SINCE_SIXTH = [{ openedAt: new Date(utc(6, 12, 30)), status: 'open' }];
      const SERIES = {
        found: 'no_refresh',
        hasLanded: false,
        trigger: 'scheduled',
        competitionDay: day('2026-11-07'),
        lastRefreshAt: utc(6, 12, 30),
      } as const;

      it('[CL-TRV-23] [CL-TRV-03] lets the run go at once after a day without games, its day taken from its due instant, without a read', async () => {
        const { source, reads } = spiedSource();
        const check = loaded.timing.refreshReadiness(source);

        // Due on the 10th: no game on the 9th.
        const dueAt = utc(10, 14);
        await expect(check(db, { ...WAITING, dueAt }, dueAt)).resolves.toStrictEqual({
          ready: true,
        });
        // Due on the 10th at 15:00 in Honolulu, checked at 20:00 there, past midnight in New
        // York: still the games of the 9th, none, and not those of the 10th.
        const honolulu = { ...WAITING, dueAt: utc(11, 1), startedAt: utc(11, 1) };
        await expect(check(db, honolulu, utc(11, 6))).resolves.toStrictEqual({ ready: true });
        expect(reads).not.toHaveBeenCalled();
      });

      it('[STA-32] [CL-TRV-23] judges a refresh after a day without games by the threshold of the latest day with games before it', async () => {
        // The one game of the 5th at 20:00 in New York, 01:00 UTC on the 6th.
        const fifth = eq(games.gameDayOn, '2026-11-05');
        await db
          .update(games)
          .set({ scheduledStartAt: new Date(utc(6, 1)) })
          .where(fifth);
        const before = async (on: string) => loaded.timing.thresholdBefore(db, day(on));

        const afterSeventh = await before('2026-11-09');
        const beforeSeventh = await before('2026-11-07');
        await db
          .update(games)
          .set({ status: 'postponed' })
          .where(eq(games.gameDayOn, '2026-11-07'));
        const seventhPostponed = await before('2026-11-09');
        const beforeAny = await before('2026-10-20');

        expect([afterSeventh, beforeSeventh, seventhPostponed, beforeAny]).toStrictEqual([
          THRESHOLD,
          utc(6, 4),
          utc(6, 4),
          null,
        ]);
      });

      it('[STA-32] [CL-TRV-23] reads the delay and the probe interval from their parameters', async () => {
        await setOwnerParam(db, 'games.dailyUpdateDelayHours', 5);
        await setOwnerParam(db, 'scheduler.statsProbeIntervalMinutes', 30);
        const { source } = spiedSource();
        // At 05:00 UTC: past 03:30, but not past the last tip-off plus five hours.
        source.refresh(utc(8, 5));

        const answer = await loaded.timing.refreshReadiness(source)(db, WAITING, AT);

        const state = { threshold: utc(8, 5, 30), intervalMinutes: 30, version: 'publication r2' };
        expect(answer).toStrictEqual({
          ready: false,
          probe: { kind: 'stats-source-refresh', dueAt: AT + 30 * MINUTE, state },
        });
      });

      /** Uses `count` requests of the source's quota of the day, set to 25. */
      const useQuota = async (count: number, isPriority: boolean) => {
        await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', REQUESTS_PER_DAY);
        const other = createFakeStatsSource();
        const call = { deadline: toEpochMs(AT + HOUR), signal: new AbortController().signal };
        const estimate = { requests: 1 };
        const request = { service: 'statsSource', estimate, priority: isPriority } as const;
        for (let used = 0; used < count; used += 1) {
          await withQuota(db, request, async () =>
            other.getPublication(call, { knownVersion: null }),
          );
        }
      };

      it('[STA-39] [STA-40] [CL-TRV-23] reads the publication as priority work, through the reserve of the quota', async () => {
        await useQuota(USED_BEFORE_THE_RESERVE, false);
        const { source, reads } = spiedSource();

        const answer = await loaded.timing.refreshReadiness(source)(db, WAITING, AT);

        expect(answer).toStrictEqual({ ready: true });
        expect(reads).toHaveBeenCalledOnce();
      });

      it('[STA-39] [CL-TRV-23] stores nothing and keeps the last read when the quota defers the read', async () => {
        await store('publication r0', utc(7, 12, 30), AT - 2 * HOUR);
        await useQuota(REQUESTS_PER_DAY, true);
        const { source, reads } = spiedSource();

        const answer = await loaded.timing.refreshReadiness(source)(db, WAITING, AT);

        const state = { threshold: THRESHOLD, intervalMinutes: 60, version: 'publication r0' };
        expect(answer).toStrictEqual({
          ready: false,
          probe: { kind: 'stats-source-refresh', dueAt: AT + HOUR, state },
        });
        expect(reads).not.toHaveBeenCalled();
        await expect(publication()).resolves.toStrictEqual([
          {
            version: 'publication r0',
            refreshedAt: new Date(utc(7, 12, 30)),
            fetchedAt: new Date(AT - 2 * HOUR),
          },
        ]);
      });

      it('[STA-32] [CL-TRV-23] waits for the last played tip-off plus the delay, reads and stores the publication, and probes an hour later', async () => {
        const { source, reads } = spiedSource();
        // Of the games of the 7th, one at 22:00 in New York, and one at 23:00 that is postponed.
        const [lastGame, moved] = await db
          .select({ id: games.id })
          .from(games)
          .where(eq(games.gameDayOn, '2026-11-07'));
        const tipOff = (at: number) => ({ scheduledStartAt: new Date(at) });
        await db
          .update(games)
          .set(tipOff(utc(8, 3)))
          .where(eq(games.id, lastGame?.id ?? 0));
        await db
          .update(games)
          .set({ status: 'postponed', ...tipOff(utc(8, 4)) })
          .where(eq(games.id, moved?.id ?? 0));
        source.refresh(utc(8, 5));

        const answer = await loaded.timing.refreshReadiness(source)(db, WAITING, AT);

        const state = { threshold: utc(8, 6), intervalMinutes: 60, version: 'publication r2' };
        expect(answer).toStrictEqual({
          ready: false,
          probe: { kind: 'stats-source-refresh', dueAt: AT + HOUR, state },
        });
        expect(reads).toHaveBeenCalledOnce();
        await expect(publication()).resolves.toStrictEqual([
          { version: 'publication r2', refreshedAt: new Date(utc(8, 5)), fetchedAt: new Date(AT) },
        ]);
      });

      it('[CL-TRV-23] lets the run go once the refresh passed the threshold, reading only when the last read is an interval old', async () => {
        const { source, reads } = spiedSource();
        const check = loaded.timing.refreshReadiness(source);
        await store('publication r0', utc(7, 12, 30), AT - 59 * MINUTE);

        const early = await check(db, WAITING, AT);
        const due = await check(db, WAITING, toEpochMs(AT + MINUTE));
        const again = await check(db, WAITING, toEpochMs(AT + 2 * HOUR));

        const state = { threshold: THRESHOLD, intervalMinutes: 60, version: 'publication r0' };
        expect([early, due, again]).toStrictEqual([
          { ready: false, probe: { kind: 'stats-source-refresh', dueAt: AT + MINUTE, state } },
          { ready: true },
          { ready: true },
        ]);
        expect(reads).toHaveBeenCalledOnce();
        await expect(publication()).resolves.toStrictEqual([
          {
            version: VERSION,
            refreshedAt: new Date(REFRESHED_AT),
            fetchedAt: new Date(AT + MINUTE),
          },
        ]);
      });

      it('[CL-TRV-23] [STA-42] keeps the stored refresh on an unchanged file, and stores nothing when the call fails', async () => {
        const { source } = spiedSource();
        const check = loaded.timing.refreshReadiness(source);
        await store(VERSION, utc(7, 12, 30), AT - 2 * HOUR);
        source.inject({ kind: 'outage', times: 1 });

        const failed = await check(db, WAITING, AT);
        const stored = await publication();
        const unchanged = await check(db, WAITING, AT);

        const state = { threshold: THRESHOLD, intervalMinutes: 60, version: VERSION };
        expect([failed, unchanged]).toStrictEqual([
          { ready: false, probe: { kind: 'stats-source-refresh', dueAt: AT + HOUR, state } },
          { ready: false, probe: { kind: 'stats-source-refresh', dueAt: AT + HOUR, state } },
        ]);
        expect(stored).toStrictEqual([
          {
            version: VERSION,
            refreshedAt: new Date(utc(7, 12, 30)),
            fetchedAt: new Date(AT - 2 * HOUR),
          },
        ]);
        await expect(publication()).resolves.toStrictEqual([
          { version: VERSION, refreshedAt: new Date(utc(7, 12, 30)), fetchedAt: new Date(AT) },
        ]);
      });

      it('[CL-TRV-23] [STA-37] opens the incident on the second late day, a day without games between, since the last refresh', async () => {
        // Late on the 5th, no game on the 6th, whose run succeeded, late on the 7th.
        const recentRuns = [succeeded('2026-11-06'), late('2026-11-05'), succeeded('2026-11-04')];

        await settle({ ...SERIES, recentRuns: [succeeded('2026-11-05')] });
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

      it('[CL-TRV-23] [STA-37] takes a day whose games are all postponed or canceled for a day without games', async () => {
        // The one game of the 5th postponed: late on the 4th and on the 7th.
        await db
          .update(games)
          .set({ status: 'postponed' })
          .where(eq(games.gameDayOn, '2026-11-05'));

        await settle({ ...SERIES, recentRuns: [succeeded('2026-11-05'), late('2026-11-04')] });

        await expect(sourceLate()).resolves.toStrictEqual(OPEN_SINCE_SIXTH);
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
    },
  );
});
