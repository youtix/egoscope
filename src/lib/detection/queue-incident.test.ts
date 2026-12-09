import { asc, eq, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleParts,
  classificationIncidentDetails,
  createTestDatabase,
  outboxFacts,
  teamSourceRefs,
} from '@/lib/db';
import { listOpen } from '@/lib/incidents';
import { setParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  classificationIncidentSummary,
  closeIfEmpty,
  queueSummary,
  recordStop,
} from './queue-incident';

import type { Database } from '@/lib/db';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type { EpochMs, FixedClock } from '@/lib/time';

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const hoursFromNow = (hours: number): EpochMs => toEpochMs(NOW + hours * HOUR_MS);
// Workers AI's day ends at 00:00 UTC (CL-TRV-12).
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 16));
// The next collection at the default times, 23:00 in Paris (COL-12).
const EVENING_COLLECTION = toEpochMs(Date.UTC(2026, 10, 15, 22));
// Teams 1 and 5 meet next at a time to be determined, deemed 00:00 US Eastern (CL-STA-14).
const NEXT_GAME = '2026-27:r10:h5';
const NEXT_GAME_START = toEpochMs(Date.UTC(2026, 10, 16, 5));
const FIRST = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const THIRD = leaguePlayerId('p04');
const PAUSED = leaguePlayerId('p07');
const WITHOUT_TEAM = leaguePlayerId('p06');
// The passes of the database that open and close the incident (TEL-15).
const OPENING = '6b1f0c3e-7a52-4d8e-9c41-2f5e8a9d0b17';
const CLOSING = 'd4e7a210-3c9b-4f65-8e1d-7b0a6c5f2e93';

/** Writes an article of the source retained `hours` from now, an hour ago by default, with a pending part per player, a failed one when `failedAt` is given. */
async function queued(
  db: Database,
  { pressSourceId, hours = -1 }: Readonly<{ pressSourceId: number; hours?: number }>,
  parts: readonly Readonly<{ playerId: string; failedAt?: EpochMs }>[],
): Promise<readonly number[]> {
  const { id } = await insertArticle(db, {
    pressSourceId,
    overrides: {
      retainedPublishedAt: new Date(hoursFromNow(hours)),
      firstCollectedAt: new Date(hoursFromNow(hours)),
    },
  });
  const partIds: number[] = [];
  for (const { playerId, failedAt } of parts) {
    const failed = failedAt === undefined ? null : new Date(failedAt);
    const part = await insertArticlePart(db, {
      articleId: id,
      playerId,
      overrides: { classificationFailedAt: failed },
    });
    partIds.push(part.id);
  }
  return partIds;
}

/** Records that a run stopped for `cause`, in a transaction of its own; gives the incident's id. */
async function stop(db: Database, cause: QuotaIncidentCause): Promise<number | null> {
  return db.transaction(async (tx) => recordStop(tx, cause));
}

/** Closes the incident when no item is eligible, in a transaction of its own; gives its id. */
async function closeAfterRun(db: Database): Promise<number | null> {
  return db.transaction(async (tx) => closeIfEmpty(tx));
}

/** The open quota incidents of the language model, as the status screen reads them. */
async function classificationIncidents(db: Database) {
  const open = await listOpen(db);
  return open.filter(
    (incident) => incident.kind === 'quota_reached' && incident.serviceRole === 'language_model',
  );
}

async function details(db: Database) {
  return db
    .select({
      incidentId: classificationIncidentDetails.incidentId,
      cause: classificationIncidentDetails.cause,
    })
    .from(classificationIncidentDetails);
}

/** The facts that the incidents emitted, in their order, with their pass. */
async function incidentFacts(db: Database) {
  return db
    .select({
      kind: outboxFacts.kind,
      incidentId: outboxFacts.incidentId,
      passId: outboxFacts.passId,
    })
    .from(outboxFacts)
    .orderBy(asc(outboxFacts.id));
}

/** The team of the league whose source identifier is `ref`. */
async function teamIdOf(db: Database, ref: string): Promise<number> {
  const [row] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  if (row === undefined) {
    throw new Error(`The league has no team ${ref}.`);
  }
  return row.id;
}

/** Saves the owner's value of a parameter over its version `expectedVersion`. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>): Promise<void> {
  const saved = await db.transaction(async (tx) => setParam(tx, change));
  if (!saved.ok) {
    throw new Error(`The parameter ${change.key} was not saved.`);
  }
}

/** A refusal for quota of Workers AI, which asks for no delay and so holds until its day ends. */
async function refuseWorkersAi(db: Database): Promise<void> {
  const call = {
    httpRequests: 1,
    tokens: 0,
    neurons: 0,
    requestsResetAt: null,
    tokensResetAt: null,
  };
  const refused = {
    ok: false as const,
    error: { kind: 'quota_refused', retryAfterMs: null },
    call,
  };
  await withQuota(db, { service: 'workersAi', estimate: {}, priority: false }, async () => {
    await Promise.resolve();
    return refused;
  });
}

describe('the classification incident', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-11] [CA-DET-06] opens one quota incident of the language model when a run stops with 30 articles waiting, and states their number', async () => {
    for (let index = 0; index < 30; index += 1) {
      await queued(db, { pressSourceId }, [{ playerId: FIRST }]);
    }
    await queued(db, { pressSourceId }, [{ playerId: SECOND, failedAt: hoursFromNow(-0.5) }]);

    const id = await stop(db, 'limit_reached');

    await expect(classificationIncidents(db)).resolves.toMatchObject([
      { id, quotaCauses: ['limit_reached'], waitingArticles: 30, openedAt: NOW },
    ]);
    await expect(details(db)).resolves.toStrictEqual([{ incidentId: id, cause: 'limit_reached' }]);
  });

  it('[DET-11] [CL-DET-04] keeps the one incident when the cause changes, with each cause it had and its count at opening', async () => {
    await queued(db, { pressSourceId }, [{ playerId: FIRST }]);
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    const first = await stop(db, 'limit_reached');
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    const second = await stop(db, 'not_answering');
    const afterSecond = await details(db);
    const third = await stop(db, 'limit_reached');

    expect([second, third]).toStrictEqual([first, first]);
    expect(afterSecond).toStrictEqual([{ incidentId: first, cause: 'not_answering' }]);
    await expect(details(db)).resolves.toStrictEqual([
      { incidentId: first, cause: 'limit_reached' },
    ]);
    await expect(classificationIncidents(db)).resolves.toMatchObject([
      { id: first, quotaCauses: ['limit_reached', 'not_answering'], waitingArticles: 2 },
    ]);
  });

  it('[DET-11] records nothing when no item is eligible, failed items aside, or when the caller rolls back', async () => {
    await queued(db, { pressSourceId }, [{ playerId: FIRST, failedAt: hoursFromNow(-0.5) }]);
    const withoutItem = await stop(db, 'limit_reached');
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    const rolledBack = db.transaction(async (tx) => {
      await recordStop(tx, 'limit_reached');
      tx.rollback();
    });

    expect(withoutItem).toBeNull();
    await expect(rolledBack).rejects.toThrow(TransactionRollbackError);
    await expect(classificationIncidents(db)).resolves.toStrictEqual([]);
    await expect(details(db)).resolves.toStrictEqual([]);
  });

  it('[DET-11] [CL-DET-04] closes the incident at the end of the first run after which no item is eligible, failed items aside', async () => {
    const [eligible = 0] = await queued(db, { pressSourceId }, [{ playerId: FIRST }]);
    await queued(db, { pressSourceId }, [{ playerId: SECOND, failedAt: hoursFromNow(-0.5) }]);
    const opened = await stop(db, 'limit_reached');
    const whileWaiting = await closeAfterRun(db);
    await db
      .update(articleParts)
      .set({ status: 'classified', queueEntryKind: null, queuedAt: null })
      .where(eq(articleParts.id, eligible));

    expect(whileWaiting).toBeNull();
    await expect(closeAfterRun(db)).resolves.toBe(opened);
    await expect(classificationIncidents(db)).resolves.toStrictEqual([]);
    await expect(closeAfterRun(db)).resolves.toBeNull();
  });

  it('[DET-11] [CL-DET-04] [TEL-15] emits the facts of the incident for the passes that open and close it, and opens a new one at the next stop after it closed', async () => {
    const [part = 0] = await queued(db, { pressSourceId }, [{ playerId: FIRST }]);
    const opened = await db.transaction(async (tx) => recordStop(tx, 'limit_reached', OPENING));
    await db
      .update(articleParts)
      .set({ status: 'classified', queueEntryKind: null, queuedAt: null })
      .where(eq(articleParts.id, part));
    const closed = await db.transaction(async (tx) => closeIfEmpty(tx, CLOSING));
    const afterClose = await classificationIncidentSummary(db, ['workersAi']);
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    const reopened = await stop(db, 'not_answering');

    expect(closed).toBe(opened);
    expect(afterClose).toBeNull();
    expect(reopened).not.toBe(opened);
    await expect(incidentFacts(db)).resolves.toStrictEqual([
      { kind: 'incident_opened', incidentId: opened, passId: OPENING },
      { kind: 'incident_closed', incidentId: opened, passId: CLOSING },
      { kind: 'incident_opened', incidentId: reopened, passId: null },
    ]);
    await expect(classificationIncidentSummary(db, ['workersAi'])).resolves.toMatchObject({
      incidentId: reopened,
      cause: 'not_answering',
      eligible: 1,
    });
  });

  it('[DET-11] [CA-DET-06] counts an article with several eligible parts once, in the incident and in the summary', async () => {
    await queued(db, { pressSourceId }, [{ playerId: FIRST }, { playerId: SECOND }]);
    await queued(db, { pressSourceId }, [
      { playerId: FIRST, failedAt: hoursFromNow(-0.5) },
      { playerId: SECOND, failedAt: hoursFromNow(-0.5) },
    ]);

    await stop(db, 'limit_reached');

    await expect(classificationIncidents(db)).resolves.toMatchObject([{ waitingArticles: 1 }]);
    await expect(queueSummary(db, ['workersAi'])).resolves.toMatchObject({
      eligible: 1,
      failed: 1,
    });
  });
});

describe('the next collection pass', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  /** Opens the incident at `at` on one item, then marks its part failed, so that the resumption waits on the next collection. */
  async function waitOnNothing(at: EpochMs): Promise<FixedClock> {
    const clock = fixedClock(at);
    onTestFinished(installFakeClock(clock));
    const [part = 0] = await queued(db, { pressSourceId }, [{ playerId: FIRST }]);
    await stop(db, 'not_answering');
    await db
      .update(articleParts)
      .set({ classificationFailedAt: new Date(at) })
      .where(eq(articleParts.id, part));
    return clock;
  }

  /** The planned resumption that the incident's summary states. */
  async function planned(): Promise<EpochMs | undefined> {
    const summary = await classificationIncidentSummary(db, ['workersAi']);
    return summary?.plannedResumptionAt;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[COL-12] [TRV-70] finds the Sunday pass after a Saturday evening that a day of 23 hours follows', async () => {
    // Saturday 27 March 2027, 23:30 in Paris; the clocks go forward that night.
    await waitOnNothing(toEpochMs(Date.UTC(2027, 2, 27, 22, 30)));
    const atDefaultTimes = await planned();
    await save(db, { key: 'collection.times', value: ['06:00'], expectedVersion: 0 });

    // Sunday 16:30, then 06:00, in Paris, two hours ahead of UTC since the change.
    expect(atDefaultTimes).toBe(toEpochMs(Date.UTC(2027, 2, 28, 14, 30)));
    await expect(planned()).resolves.toBe(toEpochMs(Date.UTC(2027, 2, 28, 4)));
  });

  it('[COL-12] [TRV-70] finds the Monday pass during a day of 25 hours', async () => {
    // Sunday 31 October 2027, 00:30 in Paris; the clocks go back that night.
    await waitOnNothing(toEpochMs(Date.UTC(2027, 9, 30, 22, 30)));
    await save(db, { key: 'collection.times', value: ['00:00'], expectedVersion: 0 });

    // Monday 00:00 in Paris, one hour ahead of UTC since the change.
    await expect(planned()).resolves.toBe(toEpochMs(Date.UTC(2027, 9, 31, 23)));
  });

  it("[COL-12] [CL-DET-05] reads the collection times in the owner's zone, a pass at that very instant included", async () => {
    const clock = await waitOnNothing(NOW);
    await save(db, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 });
    const inNewYork = await planned();
    // 16:30 in New York, the first default time after 14:00 there.
    const afternoonPass = toEpochMs(Date.UTC(2026, 10, 15, 21, 30));
    clock.advance(afternoonPass - NOW);

    expect(inNewYork).toBe(afternoonPass);
    await expect(planned()).resolves.toBe(afternoonPass);
  });
});

describe('the summaries of the classification queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let seasonGames: ReadonlyMap<string, number>;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertLeagueSeason(db, '2025-26');
    seasonGames = await insertLeagueSeason(db, '2026-27');
    const fifth = await teamIdOf(db, '5');
    await insertPlayer(db, { source: 'p04', overrides: { currentTeamId: fifth } });
    await insertPlayer(db, {
      source: 'p01',
      overrides: { currentTeamId: await teamIdOf(db, '1') },
    });
    await insertPlayer(db, {
      source: 'p02',
      overrides: { currentTeamId: await teamIdOf(db, '3') },
    });
    await insertPlayer(db, {
      source: 'p07',
      overrides: { currentTeamId: fifth, status: 'paused' },
    });
    await insertPlayer(db, { source: 'p06' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-11] [CL-DET-05] states the eligible items, the nearest player with his next game, the first in name order on a tie, and the resumption at the reset', async () => {
    await queued(db, { pressSourceId, hours: -3 }, [{ playerId: THIRD }]);
    await queued(db, { pressSourceId, hours: -2 }, [{ playerId: SECOND }]);
    await queued(db, { pressSourceId }, [{ playerId: SECOND }, { playerId: FIRST }]);
    await queued(db, { pressSourceId }, [{ playerId: FIRST, failedAt: hoursFromNow(-0.5) }]);
    const incidentId = await stop(db, 'limit_reached');
    await refuseWorkersAi(db);

    await expect(classificationIncidentSummary(db, ['workersAi'])).resolves.toStrictEqual({
      incidentId,
      cause: 'limit_reached',
      openedAt: NOW,
      eligible: 3,
      nearest: {
        kind: 'game',
        playerId: FIRST,
        displayName: 'Ansel Varga',
        game: {
          kind: 'game',
          gameId: seasonGames.get(NEXT_GAME),
          scheduledStartAt: NEXT_GAME_START,
          isStartTimeTbd: true,
          gameDayOn: '2026-11-16',
          phase: 'regular_season',
          opponentTeamId: await teamIdOf(db, '5'),
          venue: 'away',
          lastGamePlayedOn: null,
        },
      },
      plannedResumptionAt: NEXT_UTC_DAY,
    });
  });

  it('[DET-11] [CL-DET-05] says that no player of the waiting articles has a known next game, a paused player aside, and gives nothing while no incident is open', async () => {
    await queued(db, { pressSourceId }, [{ playerId: WITHOUT_TEAM }, { playerId: PAUSED }]);
    const beforeStop = await classificationIncidentSummary(db, ['workersAi']);
    const incidentId = await stop(db, 'not_answering');

    expect(beforeStop).toBeNull();
    await expect(classificationIncidentSummary(db, ['workersAi'])).resolves.toStrictEqual({
      incidentId,
      cause: 'not_answering',
      openedAt: NOW,
      eligible: 1,
      nearest: {
        kind: 'none_known',
        text: 'No player of the waiting articles has a known next game.',
      },
      plannedResumptionAt: NOW,
    });
  });

  it('[DET-11] [CL-DET-05] plans the resumption at the next collection while the open incident waits on no eligible item, before the end of the run closes it', async () => {
    const [part = 0] = await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    await stop(db, 'not_answering');
    await db
      .update(articleParts)
      .set({ classificationFailedAt: new Date(NOW) })
      .where(eq(articleParts.id, part));

    await expect(classificationIncidentSummary(db, ['workersAi'])).resolves.toMatchObject({
      eligible: 0,
      nearest: { kind: 'none_known' },
      plannedResumptionAt: EVENING_COLLECTION,
    });
  });

  it('[DET-10] [CL-DET-04] [CL-DET-05] plans the resumption at the next run of classification-resume or of a collection, whichever comes first, or at the known quota reset', async () => {
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    await insertCollectionRun(db, {
      overrides: { taskKey: 'detection', finishedAt: new Date(hoursFromNow(-1)) },
    });
    const collectionFirst = await queueSummary(db, ['workersAi']);
    await save(db, { key: 'detection.queueResumeIntervalHours', value: 2, expectedVersion: 0 });
    const resumeFirst = await queueSummary(db, ['workersAi']);
    await save(db, { key: 'detection.queueResumeIntervalHours', value: 12, expectedVersion: 1 });
    await save(db, { key: 'collection.times', value: ['06:00'], expectedVersion: 0 });
    const nextMorning = await queueSummary(db, ['workersAi']);
    await stop(db, 'limit_reached');
    await refuseWorkersAi(db);

    expect(collectionFirst.nextResumptionAt).toBe(EVENING_COLLECTION);
    expect(resumeFirst.nextResumptionAt).toBe(hoursFromNow(1));
    expect(nextMorning.nextResumptionAt).toBe(toEpochMs(Date.UTC(2026, 10, 16, 5)));
    await expect(queueSummary(db, ['workersAi'])).resolves.toStrictEqual({
      eligible: 1,
      failed: 0,
      nextResumptionAt: NEXT_UTC_DAY,
    });
  });

  it('[DET-10] [CL-DET-04] plans the resumption at the next run of classification-resume or of a collection, never at a quota reset, for a chain without a provider', async () => {
    await queued(db, { pressSourceId }, [{ playerId: SECOND }]);
    await insertCollectionRun(db, {
      overrides: { taskKey: 'detection', finishedAt: new Date(hoursFromNow(-1)) },
    });
    await save(db, { key: 'detection.queueResumeIntervalHours', value: 12, expectedVersion: 0 });
    await save(db, { key: 'collection.times', value: ['06:00'], expectedVersion: 0 });
    await stop(db, 'limit_reached');
    await refuseWorkersAi(db);
    const incident = await classificationIncidentSummary(db, []);
    // The 06:00 collection of 16 November in Paris, before the interval ends at 06:00 UTC.
    const nextMorning = toEpochMs(Date.UTC(2026, 10, 16, 5));

    expect(incident?.plannedResumptionAt).toBe(nextMorning);
    await expect(queueSummary(db, [])).resolves.toStrictEqual({
      eligible: 1,
      failed: 0,
      nextResumptionAt: nextMorning,
    });
    await expect(queueSummary(db, ['workersAi'])).resolves.toStrictEqual({
      eligible: 1,
      failed: 0,
      nextResumptionAt: NEXT_UTC_DAY,
    });
  });

  it('[DET-11] [TRV-46] counts the eligible and the failed items, with no resumption while none is eligible', async () => {
    await queued(db, { pressSourceId }, [{ playerId: FIRST, failedAt: hoursFromNow(-0.5) }]);
    const failedOnly = await queueSummary(db, ['workersAi']);
    await queued(db, { pressSourceId }, [
      { playerId: SECOND },
      { playerId: FIRST, failedAt: hoursFromNow(-0.5) },
    ]);

    expect(failedOnly).toStrictEqual({ eligible: 0, failed: 1, nextResumptionAt: null });
    await expect(queueSummary(db, ['workersAi'])).resolves.toStrictEqual({
      eligible: 1,
      failed: 2,
      nextResumptionAt: NOW,
    });
  });
});
