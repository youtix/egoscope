import { and, asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  caseHistoryEntries,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  eventSources,
  followedPlayers,
  games,
  generalTrends,
  journalEntries,
  parameterOverrides,
  profileValueVersions,
  recalculationJobs,
  sensitivityProfiles,
  signalRollbacksAsAnotherCopy,
  verdictHistoryEntries,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { fakeStatsSource, statsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  DEFAULT_PARAMS,
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import {
  nextDueAt,
  processRecalculationJobs,
  requestFullRecalculation,
} from './full-recalculation';
import { requestRecalculation } from './recalculate';

import type { RecalculationCause, RecalculationScope } from './recalculate';
import type { RegroupingReactions } from './types';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { LeaguePlayer, PlayerRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// Every call to the statistics source goes to the shared fake, whose reads the tests count.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season of the cases: the clock of every job.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A budget that ends with the clock, so that each call does one unit, and one an hour later.
const CUT = T;
const LATER = toEpochMs(T + 3_600_000);
const DAY_MS = 86_400_000;
const SEASON = '2024-25';
const PERIOD = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2025-06-02' }];
const FULL: RecalculationScope = { kind: 'full' };
// The reads of the statistics source, none of which a job may call (STA-43).
const SOURCE_READS = [
  'checkHealth',
  'getPublication',
  'getSeasonGames',
  'getSeasonBoxScores',
  'getSeasonPlayers',
  'getPlayerRecords',
] as const;

/** The player's games of the season with a line, in order. */
async function gamesOf(db: Database, playerId: string) {
  return db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
}

/**
 * Follows the invented player `source` with his lines of the season, and records the media
 * storms of an import, one the day before each of his first `count` games, each with its
 * press source of that day, so that it precedes the game (IMP-18).
 */
async function followWithStorms(db: Database, source: LeaguePlayer, count: number) {
  const player = await insertPlayer(db, { source });
  await insertBoxScores(db, { playerId: player.id, source, season: SEASON });
  const request = await insertRequest(db, { playerId: player.id, types: PERIOD });
  const imported = await insertImport(db, { request, covered: PERIOD });
  const eventIds: number[] = [];
  const played = await gamesOf(db, player.id);
  const stormed = played.slice(0, count);
  for (const game of stormed) {
    const referenceDateOn = gameDay(toEpochMs(game.tipOff.getTime() - DAY_MS));
    const event = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      // Recorded at the clock, so that two databases seeded alike hold the same rows.
      overrides: { referenceDateOn, createdAt: new Date(T) },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: referenceDateOn },
    });
    eventIds.push(event.id);
  }
  return { player, eventIds };
}

/** A database of the test's own, with the media storm and the season's games. */
async function seeded(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  await insertEventType(created.db);
  await insertLeagueSeason(created.db, SEASON);
  return created.db;
}

/** A seeded database, at the clock T. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  return seeded();
}

/** The first two invented players, with three and two media storms, in ascending id. */
async function twoPlayers(db: Database): Promise<readonly [PlayerRow, PlayerRow]> {
  const { player: first } = await followWithStorms(db, 'p01', 3);
  const { player: second } = await followWithStorms(db, 'p02', 2);
  return first.id < second.id ? [first, second] : [second, first];
}

const request = async (db: Database, scope: RecalculationScope, cause: RecalculationCause) =>
  db.transaction(async (tx) => requestRecalculation(tx, scope, cause));

/** The shared fake as the statistics source gives it. */
const fakeAccess = (): StatsSourceAccess => ({ ok: true, source: fakeStatsSource() });

const run = async <E = never>(
  db: Database,
  endsAt: EpochMs,
  reactions: readonly RegroupingReactions<E>[] = [],
) => processRecalculationJobs({ db, budget: { endsAt } }, reactions);

/** Every row that a recalculation writes, in the order of their ids. */
async function written(db: Database) {
  return {
    cases: await db.select().from(cases).orderBy(asc(cases.id)),
    criteria: await db.select().from(caseTriggeredCriteria).orderBy(asc(caseTriggeredCriteria.id)),
    history: await db.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
    links: await db
      .select({ id: events.id, caseId: events.caseId })
      .from(events)
      .orderBy(asc(events.id)),
    profiles: await db.select().from(sensitivityProfiles).orderBy(asc(sensitivityProfiles.id)),
    trends: await db.select().from(generalTrends).orderBy(asc(generalTrends.id)),
    verdicts: await db.select().from(verdictHistoryEntries).orderBy(asc(verdictHistoryEntries.id)),
    versions: await db.select().from(profileValueVersions).orderBy(asc(profileValueVersions.id)),
  };
}

const jobsOf = async (db: Database) =>
  db.select().from(recalculationJobs).orderBy(asc(recalculationJobs.id));

/** The default-view profile of the player, its threshold and snapshot, or none. */
async function profileOf(db: Database, player: PlayerRow) {
  const { playerId, view } = sensitivityProfiles;
  return db
    .select({
      validCaseThreshold: sensitivityProfiles.validCaseThreshold,
      parameterSnapshotId: sensitivityProfiles.parameterSnapshotId,
    })
    .from(sensitivityProfiles)
    .where(and(eq(playerId, player.id), eq(view, 'all_cases')));
}

/** The statuses of the player's cases, in the order of their ids. */
async function statusesOf(db: Database, player: PlayerRow) {
  const rows = await db
    .select()
    .from(cases)
    .where(eq(cases.playerId, player.id))
    .orderBy(asc(cases.id));
  return rows.map(({ status }) => status);
}

/** The parameters of each job's journaled end, in the order of the entries. */
async function endsOf(db: Database) {
  const rows = await db
    .select({ params: journalEntries.messageParams })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'profiles_recalculated'))
    .orderBy(asc(journalEntries.id));
  return rows.map(({ params }) => params);
}

describe('the recalculation runner', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-16] [TRV-41] drains a full job in one call: every player, the trend, then the job deleted and journaled', async () => {
    const db = await database();
    const [lower, higher] = await twoPlayers(db);
    await request(db, FULL, 'parameter_change');

    await expect(run(db, LATER)).resolves.toStrictEqual(ok({ kind: 'done' }));

    const measured = (count: number) => Array.from({ length: count }, () => 'measured');
    expect([await statusesOf(db, lower), await statusesOf(db, higher)]).toStrictEqual(
      lower.id === leaguePlayerId('p01') ? [measured(3), measured(2)] : [measured(2), measured(3)],
    );
    const rows = await written(db);
    expect(rows.profiles.map(({ computedAt }) => computedAt.getTime())).toStrictEqual(
      Array.from({ length: 6 }, () => T),
    );
    expect(rows.trends.map(({ eventTypeId, view }) => [eventTypeId, view])).toStrictEqual([
      [MEDIA_STORM, 'all_cases'],
      [MEDIA_STORM, 'historical_only'],
      [MEDIA_STORM, 'tracked_only'],
    ]);
    await expect(jobsOf(db)).resolves.toStrictEqual([]);
    const ended = { cause: 'parameter_change', profileCount: 2 };
    await expect(endsOf(db)).resolves.toStrictEqual([ended]);
  });

  it('[SEN-36] [CL-SEN-16] writes the same rows whether a job runs in one call or is cut at every unit', async () => {
    const db = await database();
    await twoPlayers(db);
    const other = await seeded();
    await twoPlayers(other);
    await request(db, FULL, 'parameter_change');
    await request(other, FULL, 'parameter_change');
    const [job] = await jobsOf(other);

    await run(db, LATER);
    const answers = [];
    for (let call = 0; call < 3; call += 1) {
      answers.push(await run(other, CUT));
    }

    // Each player, then the one trend with the job's end, in the unit of its last trend.
    const more = ok({ kind: 'more', cursor: String(job?.id) });
    expect(answers).toStrictEqual([more, more, ok({ kind: 'done' })]);
    expect(await written(other)).toStrictEqual(await written(db));
  });

  it('[TRV-30] [CL-SEN-16] takes over at once, at the next call, a job that a failed call left running, from its cursor, and retries the player it failed on', async () => {
    const db = await database();
    const [lower, higher] = await twoPlayers(db);
    const drained = await seeded();
    await twoPlayers(drained);
    await request(db, FULL, 'parameter_change');
    await request(drained, FULL, 'parameter_change');
    await run(drained, LATER);
    // The source answers the first player's unit, then not the second's.
    vi.mocked(statsSource)
      .mockImplementationOnce(fakeAccess)
      .mockReturnValueOnce({ ok: false, error: { kind: 'not_configured' } });

    await expect(run(db, LATER)).resolves.toStrictEqual(err({ kind: 'not_configured' }));
    const cursor = { phase: 'players', after: lower.id, trendTypes: null, profileCount: 1 };
    const left = { status: 'running', startedAt: new Date(T), leaseExpiresAt: null };
    await expect(jobsOf(db)).resolves.toMatchObject([
      { ...left, progressCursor: JSON.stringify(cursor) },
    ]);
    await expect(profileOf(db, higher)).resolves.toStrictEqual([]);

    // Its budget runs on under the fixed clock: the call goes on to the end of the job.
    await expect(run(db, LATER)).resolves.toStrictEqual(ok({ kind: 'done' }));
    expect(await written(db)).toStrictEqual(await written(drained));
  });

  it('[SEN-36] [TRV-35] evaluates with the snapshot taken at the start, whatever a parameter saved meanwhile', async () => {
    const db = await database();
    const [lower, higher] = await twoPlayers(db);
    await request(db, FULL, 'parameter_change');
    await run(db, CUT);
    const threshold = DEFAULT_PARAMS.sensitivity.minValidCases;
    const saved = { parameterKey: 'sensitivity.minValidCases', value: threshold + 1 } as const;
    await db.insert(parameterOverrides).values(saved);

    await run(db, LATER);

    const [before] = await profileOf(db, lower);
    expect(before?.validCaseThreshold).toBe(threshold);
    await expect(profileOf(db, higher)).resolves.toStrictEqual([
      { validCaseThreshold: threshold, parameterSnapshotId: before?.parameterSnapshotId },
    ]);
  });

  it('[CL-SEN-16] runs the jobs one at a time, the running one, then the oldest, and answers done once none is left', async () => {
    const db = await database();
    const [lower] = await twoPlayers(db);
    const playerIds = [lower.id];
    await request(db, { kind: 'import', playerIds }, 'new_cases');
    await request(db, FULL, 'parameter_change');
    await request(db, { kind: 'event_or_case_change', playerIds }, 'event_corrected_or_removed');
    const jobs = await jobsOf(db);
    const [oldest, full, newest] = jobs;
    // The oldest shows once the full job runs, as when the transaction of its id commits last.
    await db.delete(recalculationJobs).where(eq(recalculationJobs.id, oldest?.id ?? 0));
    await run(db, CUT);
    await db.insert(recalculationJobs).overridingSystemValue().values(jobs.slice(0, 1));

    const states = async () => {
      const rows = await jobsOf(db);
      return rows.map(({ id, status }) => [id, status]);
    };
    const answers: unknown[] = [];
    for (const step of [null, CUT, CUT, CUT, CUT, LATER, LATER, null]) {
      answers.push(step === null ? await states() : await run(db, step));
    }

    const byFull = ok({ kind: 'more', cursor: String(full?.id) });
    const byOldest = ok({ kind: 'more', cursor: String(oldest?.id) });
    const running = [oldest, full, newest].map((job) => [
      job?.id,
      job === full ? 'running' : 'pending',
    ]);
    const done = ok({ kind: 'done' });
    expect(answers).toStrictEqual([running, byFull, byFull, byOldest, byOldest, done, done, []]);
  });

  it('[STA-43] [SEN-36] asks the statistics source nothing during a full job', async () => {
    const db = await database();
    await twoPlayers(db);
    // The configuration's restoreMocks puts the shared fake's reads back after the test.
    const source = fakeStatsSource();
    const spies = SOURCE_READS.map((read) => vi.spyOn(source, read));
    await request(db, FULL, 'parameter_change');

    await run(db, LATER);

    expect(spies.map((spy) => spy.mock.calls.length)).toStrictEqual(SOURCE_READS.map(() => 0));
    expect(vi.mocked(statsSource)).toHaveBeenCalled();
  });

  it('[CA-JOU-10] [CL-JOU-05] measures the waiting case of a paused player once the box score of the game he played is stored', async () => {
    const db = await database();
    const { player } = await followWithStorms(db, 'p02', 2);
    const ofPlayer = eq(followedPlayers.id, player.id);
    await db.update(followedPlayers).set({ status: 'paused' }).where(ofPlayer);
    // A minimum baseline below the league's nine games, which the pending game's index would miss.
    const ofBaseline = eq(parameterOverrides.parameterKey, 'games.minBaselineGames');
    await db.update(parameterOverrides).set({ value: 2 }).where(ofBaseline);
    // His team's lines of his second game are not published yet: its statistics are pending.
    const played = await gamesOf(db, player.id);
    const pending = played.slice(1, 2).map(({ id }) => id);
    const ofPending = inArray(games.id, pending);
    const unpublished = { homeLinesPublished: false, awayLinesPublished: false };
    const published = { homeLinesPublished: true, awayLinesPublished: true };
    await db
      .delete(boxScores)
      .where(and(eq(boxScores.playerId, player.id), inArray(boxScores.gameId, pending)));
    await db.update(games).set(unpublished).where(ofPending);
    await request(db, FULL, 'parameter_change');
    await run(db, LATER);
    const waited = await statusesOf(db, player);

    await insertBoxScores(db, { playerId: player.id, source: 'p02', season: SEASON });
    await db.update(games).set(published).where(ofPending);
    const scope = { kind: 'statistics_update', playerIds: [player.id], gameIds: pending } as const;
    await request(db, scope, 'new_cases');
    await run(db, LATER);

    expect(waited).toStrictEqual(['measured', 'awaiting_game']);
    await expect(statusesOf(db, player)).resolves.toStrictEqual(['measured', 'measured']);
  });
});

/**
 * A player's two cases, then his second storm dated as his first, so that a job of his
 * empties its case into the first's.
 */
async function regrouping() {
  const db = await database();
  const { player, eventIds } = await followWithStorms(db, 'p01', 2);
  await request(db, FULL, 'parameter_change');
  await run(db, LATER);
  const [kept, emptied] = await db.select({ id: cases.id }).from(cases).orderBy(asc(cases.id));
  const [firstEvent, secondEvent] = eventIds.map((id) => eq(events.id, id));
  const [dated] = await db.select().from(events).where(firstEvent);
  const referenceDateOn = dated?.referenceDateOn;
  await db.update(events).set({ referenceDateOn }).where(secondEvent);
  await db
    .update(eventSources)
    .set({ publicationDateOn: referenceDateOn ?? undefined })
    .where(eq(eventSources.playerEventId, eventIds[1] ?? 0));
  const scope = { kind: 'event_or_case_change', playerIds: [player.id] } as const;
  await request(db, scope, 'event_corrected_or_removed');
  return { db, kept: kept?.id, emptied: emptied?.id, emptiedEvents: eventIds.slice(1) };
}

describe('the regrouping reactions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SUI-16] runs each reaction before the emptied case goes, with the surviving case, while the emptied one is readable', async () => {
    const { db, kept, emptied, emptiedEvents } = await regrouping();
    const seen: unknown[] = [];
    const spy: RegroupingReactions = async (tx, regrouped) => {
      const { emptiedCaseId } = regrouped;
      const rows = await tx.select().from(cases).where(eq(cases.id, emptiedCaseId));
      seen.push({ ...regrouped, isReadable: rows.length === 1 });
      return ok(undefined);
    };

    await expect(run(db, LATER, [spy])).resolves.toStrictEqual(ok({ kind: 'done' }));

    expect(seen).toStrictEqual([
      {
        emptiedCaseId: emptied,
        emptiedEventIds: emptiedEvents,
        survivingCaseId: kept,
        isReadable: true,
      },
    ]);
    await expect(db.select({ id: cases.id }).from(cases)).resolves.toStrictEqual([{ id: kept }]);
  });

  it('[CL-SUI-16] answers a failed reaction and leaves the unit rolled back: rows, cursor and lease as before', async () => {
    const { db } = await regrouping();
    const before = { rows: await written(db), jobs: await jobsOf(db) };
    // It writes on the surviving case first, which the rollback takes back with the rest.
    const refusal: RegroupingReactions<'refused'> = async (tx, { survivingCaseId }) => {
      await tx
        .insert(caseHistoryEntries)
        .values({ caseId: survivingCaseId, status: 'measured', cause: 'new_cases' });
      return err('refused');
    };

    signalRollbacksAsAnotherCopy(db);
    await expect(run(db, LATER, [refusal])).resolves.toStrictEqual(err('refused'));

    expect({ rows: await written(db), jobs: await jobsOf(db) }).toStrictEqual(before);
  });

  // runUnit, in full-recalculation.ts.
  it('[CL-SUI-16] throws the driver’s error, not the reaction’s failure, when the rollback of a failed unit ends in another error', async () => {
    const { db } = await regrouping();
    const before = { rows: await written(db), jobs: await jobsOf(db) };
    // The rollback of the unit's own transaction: the reactions receive a savepoint of it.
    const open = db.transaction.bind(db);
    const losing: Database['transaction'] = async (work, config) =>
      open(async (tx) => {
        vi.spyOn(tx, 'rollback').mockImplementation(() => {
          throw new Error('Connection lost');
        });
        return work(tx);
      }, config);
    vi.spyOn(db, 'transaction').mockImplementation(losing);
    const refusal = vi.fn<RegroupingReactions<'refused'>>().mockResolvedValue(err('refused'));

    await expect(run(db, LATER, [refusal])).rejects.toThrow('Connection lost');

    expect({ rows: await written(db), jobs: await jobsOf(db) }).toStrictEqual(before);
  });
});

describe('the operations around the runner', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-34] [CL-SEN-16] records a full job of no player, type or game, due at once until it ends', async () => {
    const db = await database();
    await twoPlayers(db);
    const dues = [await nextDueAt(db, T)];
    await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
    const recorded = await jobsOf(db);
    dues.push(await nextDueAt(db, T));
    await run(db, CUT);
    dues.push(await nextDueAt(db, LATER));
    await run(db, LATER);
    dues.push(await nextDueAt(db, LATER));

    expect(dues).toStrictEqual([null, T, LATER, null]);
    const scope = { scope: 'full', playerIds: null, eventTypeIds: null, gameIds: null };
    expect(recorded).toMatchObject([{ ...scope, cause: 'recalculation', status: 'pending' }]);
  });

  it('[CL-SEN-16] answers that the statistics source is not configured, the job left as it was', async () => {
    const db = await database();
    await twoPlayers(db);
    await request(db, FULL, 'parameter_change');
    const before = await jobsOf(db);
    vi.mocked(statsSource).mockReturnValueOnce({ ok: false, error: { kind: 'not_configured' } });

    await expect(run(db, LATER)).resolves.toStrictEqual(err({ kind: 'not_configured' }));
    await expect(jobsOf(db)).resolves.toStrictEqual(before);
  });

  it('[CL-SEN-16] throws on a running job without its parameter snapshot, a bug', async () => {
    const db = await database();
    const cursor = { phase: 'players', after: null, trendTypes: null, profileCount: 0 };
    const progressCursor = JSON.stringify(cursor);
    await db
      .insert(recalculationJobs)
      .values({ scope: 'full', cause: 'recalculation', status: 'running', progressCursor });
    await expect(run(db, LATER)).rejects.toThrow('has no parameter snapshot');
  });
});
