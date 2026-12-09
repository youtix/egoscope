import { and, asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  caseHistoryEntries,
  cases,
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
  verdictHistoryEntries,
} from '@/lib/db';
import { eraseEvent } from '@/lib/events';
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

import { eraseEventData } from './erase';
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
const PERIOD_DATES = { startOn: '2023-10-24', endOn: '2025-06-02' };
const PERIOD = [{ eventTypeId: MEDIA_STORM, ...PERIOD_DATES }];
const PRESS_CONFERENCE = 'press-conference';
const FULL: RecalculationScope = { kind: 'full' };
// A case threshold above every valid count of the tests, which a pair's value versions keep.
const CASE_THRESHOLD = 6;
// The identifiers of a value version and of its owner, which two databases give apart.
const UNOWNED = { id: 0, sensitivityProfileId: 0, generalTrendId: 0 };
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

const run = async <E = never>(
  db: Database,
  endsAt: EpochMs,
  reactions: readonly RegroupingReactions<E>[] = [],
) => processRecalculationJobs({ db, budget: { endsAt } }, reactions);

/** Every row that a recalculation writes, in the order of their ids. */
async function written(db: Database) {
  return {
    cases: await db.select().from(cases).orderBy(asc(cases.id)),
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
    for (let call = 0; call < 4; call += 1) {
      answers.push(await run(other, CUT));
    }

    const more = ok({ kind: 'more', cursor: String(job?.id) });
    expect(answers).toStrictEqual([more, more, more, ok({ kind: 'done' })]);
    expect(await written(other)).toStrictEqual(await written(db));
  });

  it('[TRV-30] resumes a running job from its cursor, leaves it while another invocation holds it, takes it over once its lease has passed', async () => {
    const db = await database();
    const [lower, higher] = await twoPlayers(db);
    await request(db, FULL, 'parameter_change');
    await run(db, CUT);
    const [started] = await jobsOf(db);
    const ofJob = eq(recalculationJobs.id, started?.id ?? 0);
    const held = { leaseExpiresAt: new Date(LATER) };
    await db.update(recalculationJobs).set(held).where(ofJob);

    // A call whose own budget runs on still leaves the job to the invocation that holds it.
    await expect(run(db, LATER)).resolves.toStrictEqual(
      ok({ kind: 'more', cursor: String(started?.id) }),
    );
    const profiled = async () => {
      const [ofLower, ofHigher] = await Promise.all([profileOf(db, lower), profileOf(db, higher)]);
      return [ofLower.length, ofHigher.length];
    };
    await expect(profiled()).resolves.toStrictEqual([1, 0]);

    const passed = { leaseExpiresAt: new Date(T) };
    await db.update(recalculationJobs).set(passed).where(ofJob);
    await run(db, CUT);
    await expect(profiled()).resolves.toStrictEqual([1, 1]);
    const cursor = { phase: 'players', after: higher.id, trendTypes: null, profileCount: 2 };
    await expect(jobsOf(db)).resolves.toMatchObject([
      { status: 'running', leaseExpiresAt: new Date(CUT), progressCursor: JSON.stringify(cursor) },
    ]);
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
    expect(answers).toStrictEqual([running, byFull, byFull, byFull, byOldest, done, done, []]);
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
  return { db, kept: kept?.id, emptied: emptied?.id };
}

describe('the regrouping reactions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SUI-16] runs each reaction before the emptied case goes, with the surviving case, while the emptied one is readable', async () => {
    const { db, kept, emptied } = await regrouping();
    const seen: unknown[] = [];
    const spy: RegroupingReactions = async (tx, regrouped) => {
      const { emptiedCaseId } = regrouped;
      const rows = await tx.select().from(cases).where(eq(cases.id, emptiedCaseId));
      seen.push({ ...regrouped, isReadable: rows.length === 1 });
      return ok(undefined);
    };

    await expect(run(db, LATER, [spy])).resolves.toStrictEqual(ok({ kind: 'done' }));

    expect(seen).toStrictEqual([
      { emptiedCaseId: emptied, survivingCaseId: kept, isReadable: true },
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

    await expect(run(db, LATER, [refusal])).resolves.toStrictEqual(err('refused'));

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

  it('[CL-SEN-18] [SEN-37] appends the value versions in every job but a full one of cause recalculation, and records verdict changes under its cause', async () => {
    const db = await database();
    const [lower] = await twoPlayers(db);
    await request(db, FULL, 'parameter_change');
    await run(db, LATER);
    // A new case threshold alone changes the values that a pair's versions keep.
    const parameterKey = 'sensitivity.minValidCases';
    await db.insert(parameterOverrides).values({ parameterKey, value: CASE_THRESHOLD });
    await request(db, { kind: 'import', playerIds: [lower.id] }, 'recalculation');
    await run(db, LATER);
    // Then a high confidence from two valid cases changes each pair's verdict values too.
    const ofThreshold = eq(parameterOverrides.parameterKey, parameterKey);
    await db
      .update(parameterOverrides)
      .set({ value: CASE_THRESHOLD + 1 })
      .where(ofThreshold);
    await db.insert(parameterOverrides).values([
      { parameterKey: 'sensitivity.confidenceMediumFromCases', value: 1 },
      { parameterKey: 'sensitivity.confidenceHighFromCases', value: 2 },
    ]);
    await request(db, FULL, 'parameter_change');
    await run(db, LATER);

    const { versions, verdicts } = await written(db);
    const ofPairs = versions.filter(({ sensitivityProfileId }) => sensitivityProfileId !== null);
    const thresholds = ofPairs.map(({ validCaseThreshold }) => validCaseThreshold);
    const changes = verdicts.filter(({ sensitivityProfileId }) => sensitivityProfileId !== null);
    expect({ thresholds, causes: changes.map(({ cause }) => cause) }).toStrictEqual({
      thresholds: [5, 5, 6, 7, 7],
      causes: ['parameter_change', 'parameter_change'],
    });
  });
});

/** Rows of two databases that can be told apart only by their identifiers and snapshots. */
async function comparable(db: Database) {
  const rows = await written(db);
  return {
    cases: rows.cases.map((row) => ({ ...row, id: 0, rowVersion: 0 })),
    profiles: rows.profiles.map((row) => ({ ...row, id: 0, parameterSnapshotId: 0 })),
    trends: rows.trends.map((row) => ({ ...row, id: 0, parameterSnapshotId: 0 })),
    // Owners zeroed: a pair's version still shows by its case threshold, which a trend's lacks.
    versions: rows.versions.map((row) => ({ ...row, ...UNOWNED })),
  };
}

/** Whether the row is none of `old`. */
const isNew = ({ id }: Readonly<{ id: number }>, old: readonly Readonly<{ id: number }>[]) =>
  old.every((row) => row.id !== id);

/** A press conference of the player, imported, the day before his third game. */
async function pressConference(db: Database, player: PlayerRow) {
  const periods = [{ eventTypeId: PRESS_CONFERENCE, ...PERIOD_DATES }];
  const imported = await insertImport(db, {
    request: await insertRequest(db, { playerId: player.id, types: periods }),
    covered: periods,
  });
  const played = await gamesOf(db, player.id);
  const referenceDateOn = gameDay(toEpochMs((played.at(2)?.tipOff.getTime() ?? 0) - DAY_MS));
  const type = { eventTypeId: PRESS_CONFERENCE, sheetEventTypeId: PRESS_CONFERENCE };
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: { ...type, referenceDateOn, createdAt: new Date(T) },
  });
  const source = { publicationDateOn: referenceDateOn };
  await insertEventSource(db, { playerEventId: event.id, overrides: source });
  return event.id;
}

/**
 * Two cases on one game set aside as doubtful (SEN-06), then a full job: the first player
 * with three media storms and, `isWithEvents`, a press conference before his third game;
 * the second with one media storm, `isWithEvents`, none otherwise. Gives the events that
 * the test withdraws.
 */
async function coOccurring(db: Database, isWithEvents: boolean) {
  await insertEventType(db, { id: PRESS_CONFERENCE, name: PRESS_CONFERENCE });
  const parameterKey = 'sensitivity.coOccurringCasesDoubtful';
  await db.insert(parameterOverrides).values({ parameterKey, value: true });
  const { player } = await followWithStorms(db, 'p01', 3);
  const second = await followWithStorms(db, 'p02', isWithEvents ? 1 : 0);
  const withdrawn = isWithEvents ? [await pressConference(db, player)] : [];
  await request(db, FULL, 'parameter_change');
  await run(db, LATER);
  return [...withdrawn, ...second.eventIds];
}

describe('a withdrawal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-48] [SEN-37] [DSN-29] recalculates as if the withdrawn events never existed, under the cause recalculation', async () => {
    const db = await database();
    const withdrawn = await coOccurring(db, true);
    const without = await seeded();
    await coOccurring(without, false);
    const before = await written(db);

    await db.transaction(async (tx) => {
      for (const eventId of withdrawn) {
        const erased = await eraseEvent(tx, eventId, { kind: 'withdrawal' });
        await eraseEventData(tx, erased.ok ? erased.value.caseId : null, 'withdrawal');
      }
      await requestFullRecalculation(tx, 'recalculation');
    });
    await run(db, LATER);

    // Versions included: the full job replaced the changed pair's and trend's by one each.
    expect(await comparable(db)).toStrictEqual(await comparable(without));
    // The media storm that shared its game with the press conference is measured again.
    const after = await written(db);
    const causes = [
      ...after.history.filter((row) => isNew(row, before.history)),
      ...after.verdicts.filter((row) => isNew(row, before.verdicts)),
    ].map(({ cause }) => cause);
    expect({ causes, ends: await endsOf(db) }).toStrictEqual({
      causes: ['recalculation'],
      ends: [
        { cause: 'parameter_change', profileCount: 3 },
        { cause: 'recalculation', profileCount: 3 },
      ],
    });
  });
});
