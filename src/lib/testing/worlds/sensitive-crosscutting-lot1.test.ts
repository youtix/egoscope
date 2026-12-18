import { asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { exportReminderDue, lastExport } from '@/lib/backups';
import {
  createTestDatabase,
  eventTypes,
  exportDownloads,
  games,
  taskRuns,
  typeSheetVersions,
} from '@/lib/db';
import { listRegistry } from '@/lib/params';
import { databaseVolume } from '@/lib/quotas';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';
import quotaLimits from '@data/fixtures/testing/quota-limits.json';
import candidateTypeSheets from '@data/seeds/event-types.json';

import { insertLeagueSeason } from '../factories/games';
import { setOwnerParam } from '../factories/params';
import { applyScenarios, scenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import {
  BEREAVEMENT,
  databaseAtEightyFivePercent,
  everyQuotaLimitEntered,
  LAST_FULL_EXPORT_AT,
  sensitiveCrosscuttingLot1,
  STATISTICS_UPDATED_AT,
  validatedBereavementType,
} from './sensitive-crosscutting-lot1';

import type { Database } from '@/lib/db';

const BEREAVEMENT_TYPE = 'sensitive-crosscutting-validated-bereavement-type';
const NO_UPDATE = 'sensitive-crosscutting-no-statistics-update-for-three-days';
const VOLUME = 'sensitive-crosscutting-database-at-85-percent';
const QUOTAS = 'sensitive-crosscutting-every-quota-limit-entered';
const NAMES = [BEREAVEMENT_TYPE, NO_UPDATE, VOLUME, QUOTAS];
const DAY_MS = 86_400_000;
const THREE_DAYS_MS = 3 * DAY_MS;
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const CAPACITY = 'quotas.database.capacityMegabytes';
const BYTES_PER_MEGABYTE = 1_000_000;
// The limits of the service sheets (CL-TRV-12, module map section 6), and their number.
const SHEET_VALUES: Readonly<Record<string, number>> = {
  'quotas.statsSource.requestsPerDay': 200,
  'quotas.statsSource.megabytesPerDay': 2048,
  'quotas.workersAi.neuronsPerDay': 10_000,
  'quotas.workersAi.requestsPerMinute': 300,
  'quotas.groq.requestsPerMinute': 30,
  'quotas.groq.requestsPerDay': 1000,
  'quotas.groq.tokensPerMinute': 8000,
  'quotas.groq.tokensPerDay': 200_000,
  [CAPACITY]: 1024,
  'quotas.database.computeHoursPerMonth': 100,
  'quotas.database.transferMegabytesPerMonth': 5120,
  'quotas.hosting.invocationsPerMonth': 1_000_000,
  'quotas.hosting.activeCpuHoursPerMonth': 4,
  'quotas.hosting.memoryGbHoursPerMonth': 360,
  'quotas.hosting.runtimeCacheReadsPerMonth': 1_000_000,
  'quotas.hosting.runtimeCacheWritesPerMonth': 200_000,
  'quotas.hosting.schedulesRunsPerMonth': 5000,
  'quotas.telegram.messagesPerSecond': 1,
  'quotas.backupStorage.maxFileMegabytes': 2048,
  'quotas.backupStorage.requestsPerHour': 5000,
};
const SHEET_KEYS = Object.keys(SHEET_VALUES).toSorted((a, b) => a.localeCompare(b, 'en'));
const LOT_TWO_LIMIT_KEY = 'quotas.groq.requestsPerDay';
const OTHER_VALUE = 77;
// Every quota key of the registry that is no limit: the two warning shares.
const WARNING_SHARES = new Set(['quotas.warningShare', 'quotas.databaseWarningShare']);

/** The setting of every limit of the registry, by key: its value in force, null while not entered, and its version. */
async function limitSettings(db: Database) {
  const rows = await listRegistry(db, 2);
  return Object.fromEntries(
    rows
      .filter(({ key }) => key.startsWith('quotas.') && !WARNING_SHARES.has(key))
      .toSorted((a, b) => a.key.localeCompare(b.key, 'en'))
      .map(({ key, setting }) => [key, { value: setting?.value, version: setting?.version }]),
  );
}

/** The value in force of every limit, by key. */
async function enteredLimits(db: Database) {
  const settings = await limitSettings(db);
  return Object.fromEntries(Object.entries(settings).map(([key, { value }]) => [key, value]));
}

/** Whether the database's used bytes are at least 85 % of the capacity entered, and the capacity is the largest whole number of megabytes for which that holds. */
async function isAtEightyFivePercent(db: Database): Promise<boolean> {
  const { usedBytes, capacityBytes } = await databaseVolume(db);
  if (capacityBytes === null) {
    return false;
  }
  const next = capacityBytes + BYTES_PER_MEGABYTE;
  return usedBytes * 100 >= capacityBytes * 85 && usedBytes * 100 < next * 85;
}

describe(
  'the world of the sensitive-crosscutting area, Lot 1',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let restoreClock: () => void;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('names its four scenarios, each under the name of the area, and registers them for the hermetic server', () => {
      expect(Object.keys(sensitiveCrosscuttingLot1)).toStrictEqual(NAMES);
      for (const name of NAMES) {
        expect(scenarios.get(name)).toBe(sensitiveCrosscuttingLot1[name]);
      }
    });

    it('[TAX-15] gives the validated bereavement type with the sheet of its candidate, the other eight candidates left as proposals', async () => {
      await expect(applyScenarios(db, [BEREAVEMENT_TYPE])).resolves.toStrictEqual({
        ok: true,
        value: [BEREAVEMENT_TYPE],
      });

      const candidate = candidateTypeSheets.find((sheet) => sheet.id === BEREAVEMENT);
      await expect(
        db.select().from(eventTypes).where(eq(eventTypes.id, BEREAVEMENT)),
      ).resolves.toMatchObject([
        {
          ...candidate,
          status: 'validated',
          currentVersionNumber: 1,
        },
      ]);
      await expect(
        db.select({ id: eventTypes.id }).from(eventTypes).where(ne(eventTypes.id, BEREAVEMENT)),
      ).resolves.toHaveLength(8);
      await expect(
        db
          .select({ id: eventTypes.id })
          .from(eventTypes)
          .where(ne(eventTypes.status, 'proposed'))
          .orderBy(asc(eventTypes.id)),
      ).resolves.toStrictEqual([{ id: BEREAVEMENT }]);
      await expect(
        db
          .select({ type: typeSheetVersions.eventTypeId, version: typeSheetVersions.versionNumber })
          .from(typeSheetVersions),
      ).resolves.toStrictEqual([{ type: BEREAVEMENT, version: 1 }]);
    });

    it('leaves the bereavement type as it is when applied again, and gives it', async () => {
      const first = await validatedBereavementType(db);
      const second = await validatedBereavementType(db);

      expect(second).toStrictEqual(first);
      await expect(db.$count(typeSheetVersions)).resolves.toBe(1);
    });

    it('[TRV-26] [TRV-32] writes the last successful statistics update three days before a clock set three days later, then a late run and a failed one, so that the last run is none of the last success', async () => {
      restoreClock();
      restoreClock = installFakeClock(fixedClock(toEpochMs(STATISTICS_UPDATED_AT + THREE_DAYS_MS)));

      await applyScenarios(db, [NO_UPDATE, NO_UPDATE]);

      const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.dueAt));
      // Each run starts at 15:00 Paris (14:00 UTC) the morning after its competition day;
      // the last refresh seen is the one of 13:10 UTC on 16 November, which the success ingested.
      const lastRefreshSeenAt = new Date(Date.UTC(2026, 10, 16, 13, 10));
      expect(runs).toMatchObject([
        {
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          result: 'succeeded',
          parentRunId: null,
          competitionDayOn: '2026-11-15',
          probeCount: 1,
          dueAt: new Date(Date.UTC(2026, 10, 16, 14, 0)),
          startedAt: new Date(Date.UTC(2026, 10, 16, 14, 0)),
          progressAt: new Date(Date.UTC(2026, 10, 16, 14, 2)),
          finishedAt: new Date(Date.UTC(2026, 10, 16, 14, 2)),
          lastRefreshSeenAt,
        },
        {
          // The source stayed late until the cut-off, 20:00 Paris (19:00 UTC): five hourly probes
          // from the start, the run then fetching what is published in two minutes.
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          result: 'source_late',
          competitionDayOn: '2026-11-16',
          probeCount: 5,
          dueAt: new Date(Date.UTC(2026, 10, 17, 14, 0)),
          startedAt: new Date(Date.UTC(2026, 10, 17, 14, 0)),
          progressAt: new Date(Date.UTC(2026, 10, 17, 19, 2)),
          finishedAt: new Date(Date.UTC(2026, 10, 17, 19, 2)),
          lastRefreshSeenAt,
        },
        {
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          result: 'failed',
          competitionDayOn: '2026-11-17',
          probeCount: 1,
          dueAt: new Date(Date.UTC(2026, 10, 18, 14, 0)),
          startedAt: new Date(Date.UTC(2026, 10, 18, 14, 0)),
          progressAt: new Date(Date.UTC(2026, 10, 18, 14, 2)),
          finishedAt: new Date(Date.UTC(2026, 10, 18, 14, 2)),
          lastRefreshSeenAt,
        },
      ]);
      expect(new Set(runs.map(({ passId }) => passId)).size).toBe(runs.length);
      const succeeded = runs.filter(({ result }) => result === 'succeeded');
      expect(succeeded).toHaveLength(1);
      expect(succeeded[0]?.finishedAt?.getTime()).toBe(STATISTICS_UPDATED_AT);
      expect(now() - STATISTICS_UPDATED_AT).toBe(THREE_DAYS_MS);
    });

    it('[TRV-26] [CL-TRV-23] gives the late run a competition day on which the league plays, and the other runs the days the scenario names', async () => {
      await insertLeagueSeason(db, '2026-27');
      await applyScenarios(db, [NO_UPDATE]);

      const played = await db.select({ day: games.gameDayOn }).from(games);
      const gamesOn = (day: string): number => played.filter((game) => game.day === day).length;
      const runs = await db
        .select({ result: taskRuns.result, day: taskRuns.competitionDayOn })
        .from(taskRuns)
        .orderBy(asc(taskRuns.dueAt));
      // After a competition day without games a run does not wait, so that only the day of the
      // late run, which waits for the source until the cut-off, must hold games.
      expect(runs.map(({ result, day }) => [result, day, gamesOn(day ?? '')])).toStrictEqual([
        ['succeeded', '2026-11-15', 0],
        ['source_late', '2026-11-16', gamesOn('2026-11-16')],
        ['failed', '2026-11-17', 0],
      ]);
      expect(gamesOn('2026-11-16')).toBeGreaterThan(0);
    });

    it('[CA-TRV-18] [TRV-54] gives the one full export of 10 November 2026, from which the reminder falls due 31 days later and not before, and leaves it once when applied again', async () => {
      await applyScenarios(db, [VOLUME, VOLUME]);

      await expect(db.select().from(exportDownloads)).resolves.toMatchObject([
        { kind: 'full', downloadedAt: new Date(LAST_FULL_EXPORT_AT) },
      ]);
      await expect(lastExport(db)).resolves.toBe(LAST_FULL_EXPORT_AT);
      const dueIn = async (days: number) =>
        db.transaction(async (tx) =>
          exportReminderDue(tx, { now: toEpochMs(LAST_FULL_EXPORT_AT + days * DAY_MS) }),
        );
      await expect(dueIn(29)).resolves.toBeNull();
      await expect(dueIn(31)).resolves.toStrictEqual(expect.any(Number));
    });

    it('[TRV-07] brings the database to 85 % of the capacity entered, in whole megabytes rounded down, and leaves it when applied again', async () => {
      await expect(enteredLimits(db)).resolves.toMatchObject({ [CAPACITY]: null });

      await applyScenarios(db, [VOLUME]);

      await expect(databaseVolume(db)).resolves.toMatchObject({ warning: true });
      await expect(isAtEightyFivePercent(db)).resolves.toBe(true);
      const settings = await limitSettings(db);
      expect(settings[CAPACITY]?.version).toBe(1);

      await applyScenarios(db, [VOLUME]);

      const again = await limitSettings(db);
      expect(again[CAPACITY]).toStrictEqual(settings[CAPACITY]);
    });

    it('[TRV-07] leaves a capacity that is entered already when the database is at 90 % of it', async () => {
      const { usedBytes } = await databaseVolume(db);
      const ninety = Math.floor((usedBytes * 100) / (90 * BYTES_PER_MEGABYTE));
      await setOwnerParam(db, CAPACITY, ninety);

      await databaseAtEightyFivePercent(db);

      const settings = await limitSettings(db);
      expect(settings[CAPACITY]).toStrictEqual({ value: ninety, version: 1 });
    });

    it('[CL-TRV-12] enters every limit of the registry, those of Lot 2 included, with the value of its service sheet', async () => {
      await expect(enteredLimits(db)).resolves.toStrictEqual(
        Object.fromEntries(SHEET_KEYS.map((key) => [key, null])),
      );

      await applyScenarios(db, [QUOTAS]);

      await expect(enteredLimits(db)).resolves.toStrictEqual(SHEET_VALUES);
    });

    it('[CL-TRV-12] gives a value to the limits of the registry and to no other key', () => {
      expect(Object.keys(quotaLimits).toSorted((a, b) => a.localeCompare(b, 'en'))).toStrictEqual(
        SHEET_KEYS,
      );
    });

    it('[CL-TRV-12] leaves a limit that is entered already as it is, and every version when applied again', async () => {
      await setOwnerParam(db, LOT_TWO_LIMIT_KEY, OTHER_VALUE);

      await everyQuotaLimitEntered(db);
      const once = await limitSettings(db);
      await everyQuotaLimitEntered(db);

      expect(once[LOT_TWO_LIMIT_KEY]).toStrictEqual({ value: OTHER_VALUE, version: 1 });
      expect(Object.values(once).filter(({ version }) => version === 1)).toHaveLength(
        SHEET_KEYS.length,
      );
      await expect(enteredLimits(db)).resolves.toStrictEqual({
        ...SHEET_VALUES,
        [LOT_TWO_LIMIT_KEY]: OTHER_VALUE,
      });
      await expect(limitSettings(db)).resolves.toStrictEqual(once);
    });

    it.each([
      ['the quota limits first', [QUOTAS, VOLUME]],
      ['the volume first', [VOLUME, QUOTAS]],
    ])(
      '[CL-TRV-12] [TRV-07] gives the database at 85 % and every other limit entered, whatever the order: %s',
      async (_order, names) => {
        await applyScenarios(db, names);

        await expect(isAtEightyFivePercent(db)).resolves.toBe(true);
        const limits = await enteredLimits(db);
        expect({ ...limits, [CAPACITY]: SHEET_VALUES[CAPACITY] }).toStrictEqual(SHEET_VALUES);
        expect(limits[CAPACITY]).not.toBe(SHEET_VALUES[CAPACITY]);
      },
    );

    it('loads every scenario of the world together, in any order, after the reference data', async () => {
      await expect(applyScenarios(db, NAMES)).resolves.toStrictEqual({ ok: true, value: NAMES });
      await expect(applyScenarios(db, NAMES.toReversed())).resolves.toStrictEqual({
        ok: true,
        value: NAMES.toReversed(),
      });

      await expect(db.$count(taskRuns)).resolves.toBe(3);
      await expect(db.$count(exportDownloads)).resolves.toBe(1);
      await expect(isAtEightyFivePercent(db)).resolves.toBe(true);
    });
  },
);
