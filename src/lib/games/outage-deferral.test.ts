import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, fetchQueueItems } from '@/lib/db';
import { listOpen } from '@/lib/incidents';
import { FUNCTION_LIMIT_MS, withQuota } from '@/lib/quotas';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { classifyAnswer, settleUnit } from './outage';

import type { AnswerClass, FileFacts } from './outage';
import type { Database } from '@/lib/db';
import type { FakeStatsSource } from '@/lib/stats-source';
import type { EpochMs, FixedClock } from '@/lib/time';

const TIMEOUT = DATABASE_TEST_TIMEOUT_MS;
const HOUR = 3_600_000;
// Tuesday 24 November 2026, 14:00 UTC, in the season in progress of the invented league.
const START = toEpochMs(Date.UTC(2026, 10, 24, 14));
const SEASON = '2026-27';
const PAST_SEASON = '2025-26';
const FILE: FileFacts = {
  resource: 'season_games',
  season: SEASON,
  currentSeason: SEASON,
  wasPublished: true,
  firstGameDay: toIsoDate('2026-10-20'),
  cutoff: '20:00',
  timeZone: 'Europe/Paris',
};
const at = (hours: number): EpochMs => toEpochMs(START + hours * HOUR);
const deferral = (availableAt: EpochMs | null): AnswerClass => ({ kind: 'deferred', availableAt });

describe('a call that the quota guard deferred, settled in the queue', { timeout: TIMEOUT }, () => {
  let db: Database;
  let clock: FixedClock;
  let source: FakeStatsSource;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    clock = fixedClock(START);
    source = createFakeStatsSource();
    onTestFinished(installFakeClock(clock));
    return database.close;
  }, TIMEOUT);

  const addUnit = async (season = SEASON) => {
    const [row] = await db
      .insert(fetchQueueItems)
      .values({ statsSource: 'sportsdataverse_espn', kind: 'season_games', season, priority: 2 })
      .returning();
    if (row === undefined) {
      throw new RangeError('The unit was not inserted.');
    }
    return row;
  };
  // The unit as the queue leases it before its call.
  const leased = async (id: number) => {
    const [row] = await db
      .update(fetchQueueItems)
      .set({ leaseExpiresAt: new Date(clock.now() + FUNCTION_LIMIT_MS) })
      .where(eq(fetchQueueItems.id, id))
      .returning();
    if (row === undefined) {
      throw new RangeError('The unit is gone.');
    }
    return row;
  };
  const settle = async (id: number, answer: AnswerClass) => {
    if (answer.kind === 'normal') {
      throw new RangeError('A normal answer is recorded with recordRecovery.');
    }
    return settleUnit(db, { unit: await leased(id), answer, file: FILE });
  };
  const state = async () =>
    db
      .select({
        attempts: fetchQueueItems.attempts,
        waitReason: fetchQueueItems.waitReason,
        failingSince: fetchQueueItems.failingSince,
        schemaChangedAt: fetchQueueItems.schemaChangedAt,
        nextAttemptAt: fetchQueueItems.nextAttemptAt,
        leaseExpiresAt: fetchQueueItems.leaseExpiresAt,
      })
      .from(fetchQueueItems)
      .orderBy(asc(fetchQueueItems.id));
  const openKinds = async () => {
    const open = await listOpen(db);
    return open.map(({ kind }) => kind);
  };
  const moveTo = (instant: EpochMs) => {
    clock.advance(instant - clock.now());
  };

  it('[STA-36] [STA-37] [STA-39] keeps the failures in a row of a unit that waited after outages, moves its next attempt alone, and counts it toward "Stats source unavailable" from its first failure', async () => {
    const { id } = await addUnit();
    await settle(id, { kind: 'outage' });
    moveTo(at(1));
    await settle(id, { kind: 'outage' });
    moveTo(at(5));
    const waited = await settle(id, deferral(at(10)));
    expect(waited).toStrictEqual({ kind: 'waiting', nextAttemptAt: at(10) });
    expect(await state()).toStrictEqual([
      {
        attempts: 2,
        waitReason: 'outage',
        failingSince: new Date(START),
        schemaChangedAt: null,
        nextAttemptAt: new Date(at(10)),
        leaseExpiresAt: null,
      },
    ]);
    expect(await openKinds()).toStrictEqual([]);
    moveTo(at(12));
    await settle(id, { kind: 'outage' });
    const [incident] = await listOpen(db);
    expect([incident?.kind, incident?.openedAt]).toStrictEqual(['stats_source_unavailable', START]);
    expect(await state()).toMatchObject([{ attempts: 3, failingSince: new Date(START) }]);
  });

  it("[CL-STA-15] [STA-39] keeps the instant a file's layout changed across a deferral, and the unit's failures in a row", async () => {
    const { id } = await addUnit();
    await settle(id, { kind: 'schema_changed' });
    moveTo(at(4));
    await settle(id, deferral(at(6)));
    expect(await state()).toStrictEqual([
      {
        attempts: 1,
        waitReason: null,
        failingSince: null,
        schemaChangedAt: new Date(START),
        nextAttemptAt: new Date(at(6)),
        leaseExpiresAt: null,
      },
    ]);
    expect(await openKinds()).toStrictEqual(['stats_source_schema_changed']);
  });

  it.each<{ what: string; availableAt: EpochMs | null }>([
    { what: 'gives no instant while nothing holds the quota back', availableAt: null },
    { what: 'gives an instant that has passed', availableAt: at(-1) },
    { what: 'gives the instant of now', availableAt: START },
  ])(
    '[STA-39] makes the deferred unit alone wait the retry interval when the guard $what',
    async ({ availableAt }) => {
      const deferred = await addUnit();
      const other = await addUnit(PAST_SEASON);
      expect(await settle(deferred.id, deferral(availableAt))).toStrictEqual({
        kind: 'waiting',
        nextAttemptAt: at(4),
      });
      expect(await state()).toMatchObject([
        { nextAttemptAt: new Date(at(4)), attempts: 0, waitReason: null },
        { nextAttemptAt: other.nextAttemptAt, attempts: 0, waitReason: null },
      ]);
    },
  );

  it('[STA-39] [TRV-06] makes a deferral that gives no instant wait for the reset of a refusal for quota that the guard recorded, as a quota answer does', async () => {
    source.inject({ kind: 'rate_limited', afterCalls: 1, retryAfterMs: 2 * HOUR });
    const call = async () => {
      const controller = new AbortController();
      const reading = await withQuota(
        db,
        { service: 'statsSource', estimate: { requests: 1 }, priority: false },
        async () =>
          source.getSeasonGames(
            { deadline: clock.now(), signal: controller.signal },
            { season: SEASON, knownVersion: null },
          ),
      );
      return classifyAnswer(reading);
    };
    const refused = await addUnit();
    const deferred = await addUnit(PAST_SEASON);
    expect([await call(), await call()]).toStrictEqual([
      { kind: 'normal' },
      { kind: 'quota', resumeAt: null },
    ]);
    const settled = [
      await settle(refused.id, { kind: 'quota', resumeAt: null }),
      await settle(deferred.id, deferral(null)),
    ];
    expect(settled).toStrictEqual([
      { kind: 'waiting', nextAttemptAt: at(2) },
      { kind: 'waiting', nextAttemptAt: at(2) },
    ]);
    expect(await state()).toMatchObject([
      { waitReason: 'quota', nextAttemptAt: new Date(at(2)) },
      { waitReason: null, nextAttemptAt: new Date(at(2)) },
    ]);
  });
});
