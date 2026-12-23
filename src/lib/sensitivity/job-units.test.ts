import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  caseHistoryEntries,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  eventSources,
  games,
  generalTrends,
  journalEntries,
  parameterOverrides,
  profileValueVersions,
  sensitivityProfiles,
  verdictHistoryEntries,
} from '@/lib/db';
import { eraseEvent } from '@/lib/events';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { eraseEventData } from './erase';
import { processRecalculationJobs, requestFullRecalculation } from './full-recalculation';
import { requestRecalculation } from './recalculate';

import type { RecalculationCause, RecalculationScope } from './recalculate';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { LeaguePlayer, PlayerRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// The runner reads the first season of the statistics source from the shared fake.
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
const HOUR_MS = 3_600_000;
const SEASON = '2024-25';
const PERIOD_DATES = { startOn: '2023-10-24', endOn: '2025-06-02' };
const PRESS_CONFERENCE = 'press-conference';
// An invented type whose slug sorts before every identifier of a player that starts with `f`.
const CONTRACT_DISPUTE = 'contract-dispute';
// A player's identifier that sorts after every type's slug of the tests but the press conference.
const LATE_PLAYER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const FULL: RecalculationScope = { kind: 'full' };
// A case threshold above every valid count of the tests, which a pair's value versions keep.
const CASE_THRESHOLD = 6;
// The identifiers of a value version and of its owner, which two databases give apart.
const UNOWNED = { id: 0, sensitivityProfileId: 0, generalTrendId: 0 };

/** The player's games of the season with a line, in order. */
async function gamesOf(db: Database, playerId: string) {
  return db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
}

/** The day before the tip-off of `game`, the date of an event that precedes it (IMP-18). */
const dayBefore = (game: Readonly<{ tipOff: Date }> | undefined) =>
  gameDay(toEpochMs((game?.tipOff.getTime() ?? 0) - DAY_MS));

/**
 * Follows the invented player `source`, under the identifier `id` when one is given, with
 * his lines of the season, and records the events of `eventTypeId`, the media storm unless
 * another is named, of an import: one the day before each of his first `count` games, each
 * with its press source of that day (IMP-18). Gives the player and his events.
 */
async function follow(
  db: Database,
  given: Readonly<{ source: LeaguePlayer; count: number; eventTypeId?: string; id?: string }>,
) {
  const { source, count, eventTypeId = MEDIA_STORM } = given;
  const overrides = given.id === undefined ? {} : { id: given.id };
  const player = await insertPlayer(db, { source, overrides });
  await insertBoxScores(db, { playerId: player.id, source, season: SEASON });
  const types = [{ eventTypeId, ...PERIOD_DATES }];
  const request = await insertRequest(db, { playerId: player.id, types });
  const imported = await insertImport(db, { request, covered: types });
  const eventIds: number[] = [];
  const played = await gamesOf(db, player.id);
  for (const game of played.slice(0, count)) {
    const referenceDateOn = dayBefore(game);
    const event = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      // Recorded at the clock, so that two databases seeded alike hold the same rows.
      overrides: {
        eventTypeId,
        sheetEventTypeId: eventTypeId,
        referenceDateOn,
        createdAt: new Date(T),
      },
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
  const { player: first } = await follow(db, { source: 'p01', count: 3 });
  const { player: second } = await follow(db, { source: 'p02', count: 2 });
  return first.id < second.id ? [first, second] : [second, first];
}

const request = async (db: Database, scope: RecalculationScope, cause: RecalculationCause) =>
  db.transaction(async (tx) => requestRecalculation(tx, scope, cause));

const run = async (db: Database, endsAt: EpochMs) =>
  processRecalculationJobs({ db, budget: { endsAt } }, []);

/** Every row that a recalculation writes, in the order of their ids. */
async function written(db: Database) {
  return {
    cases: await db.select().from(cases).orderBy(asc(cases.id)),
    criteria: await db.select().from(caseTriggeredCriteria).orderBy(asc(caseTriggeredCriteria.id)),
    history: await db.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
    profiles: await db.select().from(sensitivityProfiles).orderBy(asc(sensitivityProfiles.id)),
    trends: await db.select().from(generalTrends).orderBy(asc(generalTrends.id)),
    verdicts: await db.select().from(verdictHistoryEntries).orderBy(asc(verdictHistoryEntries.id)),
    versions: await db.select().from(profileValueVersions).orderBy(asc(profileValueVersions.id)),
  };
}

/** Rows of two databases that can be told apart only by their identifiers and snapshots. */
async function comparable(db: Database) {
  const rows = await written(db);
  return {
    cases: rows.cases.map((row) => ({ ...row, id: 0, rowVersion: 0 })),
    criteria: rows.criteria.map((row) => ({ ...row, id: 0, caseId: 0 })),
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
  const referenceDateOn = dayBefore(played.at(2));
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
 * the second with one media storm, `isWithEvents`, none otherwise. Gives the first player
 * and the events that the test withdraws, the press conference first.
 */
async function coOccurring(db: Database, isWithEvents: boolean) {
  await insertEventType(db, { id: PRESS_CONFERENCE, name: PRESS_CONFERENCE });
  const parameterKey = 'sensitivity.coOccurringCasesDoubtful';
  await db.insert(parameterOverrides).values({ parameterKey, value: true });
  const { player } = await follow(db, { source: 'p01', count: 3 });
  const second = await follow(db, { source: 'p02', count: isWithEvents ? 1 : 0 });
  const withdrawn = isWithEvents ? [await pressConference(db, player)] : [];
  await request(db, FULL, 'parameter_change');
  await run(db, LATER);
  return { player, eventIds: [...withdrawn, ...second.eventIds] };
}

/** Dates the event the day before the player's fifth game, as a date correction does. */
async function redate(db: Database, player: PlayerRow, eventId: number) {
  const played = await gamesOf(db, player.id);
  const referenceDateOn = dayBefore(played.at(4));
  await db.update(events).set({ referenceDateOn }).where(eq(events.id, eventId));
  await db
    .update(eventSources)
    .set({ publicationDateOn: referenceDateOn })
    .where(eq(eventSources.playerEventId, eventId));
}

/** The journal entries of the jobs' ends, whole but for their ids. */
async function endsOf(db: Database) {
  const rows = await db
    .select()
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'profiles_recalculated'))
    .orderBy(asc(journalEntries.id));
  return rows.map((row) => ({ ...row, id: 0 }));
}

/**
 * A job's end as the journal holds it at the clock: its cause and its count, the three
 * profiles of the withdrawal's world, naming nothing.
 */
const endOf = (cause: RecalculationCause) => ({
  id: 0,
  occurredAt: new Date(T),
  category: 'profile_recalculation',
  level: 'info',
  messageKey: 'profiles_recalculated',
  messageParams: { cause, profileCount: 3 },
  playerId: null,
  playerEventId: null,
  eventTypeId: null,
  backtestRequestId: null,
  importId: null,
  caseId: null,
  incidentId: null,
  taskRunId: null,
  lot2ObjectKind: null,
  lot2ObjectId: null,
});

/**
 * The player's birthday that the game `gameId` derives, recorded at `created`, before the
 * game's tip-off: his lines of that game and his team's are not published yet.
 */
async function waitingBirthday(
  db: Database,
  player: PlayerRow,
  game: Readonly<{ gameId: number; tipOff: EpochMs; created: EpochMs }>,
) {
  await db.insert(events).values({
    playerId: player.id,
    eventTypeId: BIRTHDAY,
    sheetEventTypeId: BIRTHDAY,
    sheetVersionNumber: 1,
    origin: 'calendar',
    derivedGameId: game.gameId,
    description: 'The player plays on his birthday.',
    referenceDateOn: gameDay(game.tipOff),
    createdAt: new Date(game.created),
  });
  await db
    .delete(boxScores)
    .where(and(eq(boxScores.playerId, player.id), eq(boxScores.gameId, game.gameId)));
  await db
    .update(games)
    .set({ homeLinesPublished: false, awayLinesPublished: false })
    .where(eq(games.id, game.gameId));
}

/** The owners and their instants in code-unit order of the owners, which no locale changes. */
const inOwnerOrder = (owned: readonly (readonly [string, number, number | undefined])[]) =>
  owned.toSorted(([left], [right]) => Number(left > right) - Number(left < right));

/**
 * The instant from which the historical-only values of each owner took effect, and the
 * instant of the job that wrote them, by owner.
 */
async function versionInstants(db: Database) {
  const rows = await db
    .select({
      playerId: sensitivityProfiles.playerId,
      pairTypeId: sensitivityProfiles.eventTypeId,
      trendTypeId: generalTrends.eventTypeId,
      effectiveAt: profileValueVersions.effectiveAt,
      recordedAt: profileValueVersions.recordedAt,
    })
    .from(profileValueVersions)
    .leftJoin(
      sensitivityProfiles,
      eq(sensitivityProfiles.id, profileValueVersions.sensitivityProfileId),
    )
    .leftJoin(generalTrends, eq(generalTrends.id, profileValueVersions.generalTrendId));
  return inOwnerOrder(
    rows.map(
      ({ playerId, pairTypeId, trendTypeId, effectiveAt, recordedAt }) =>
        [
          playerId === null ? `trend ${trendTypeId ?? ''}` : `${playerId} ${pairTypeId ?? ''}`,
          effectiveAt.getTime(),
          recordedAt?.getTime(),
        ] as const,
    ),
  );
}

describe('the units of a recalculation job', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-34] [SEN-36] [SEN-06] gives in a job naming one type of a player the cases, profiles and trends of a full job, where a corrected date frees a case of another type', async () => {
    const db = await database();
    const named = await coOccurring(db, true);
    const other = await seeded();
    const full = await coOccurring(other, true);
    await redate(db, named.player, named.eventIds[0] ?? 0);
    await redate(other, full.player, full.eventIds[0] ?? 0);
    const playerIds = [named.player.id];
    const cause = 'event_corrected_or_removed';
    await request(
      db,
      { kind: 'event_or_case_change', playerIds, eventTypeIds: [PRESS_CONFERENCE] },
      cause,
    );
    await request(other, FULL, cause);

    await run(db, LATER);
    await run(other, LATER);

    // The media storm before his third game no longer shares it with the press conference.
    expect(await comparable(db)).toStrictEqual(await comparable(other));
    const freed = await db.select({ status: cases.status }).from(cases).orderBy(asc(cases.id));
    expect(freed.filter(({ status }) => status === 'excluded')).toStrictEqual([]);
  });

  it('[SEN-36] [TRV-35] evaluates the trends with the snapshot taken at the start, whatever a parameter saved before their unit', async () => {
    const db = await database();
    const drained = await seeded();
    const withSaved = await seeded();
    for (const world of [db, drained, withSaved]) {
      await twoPlayers(world);
    }
    // A trend from the two players, below the three it needs by default, and three cases
    // of five from one of them, above the half that one player may give by default.
    const saved = [
      { parameterKey: 'sensitivity.trendMinPlayers', value: 1 },
      { parameterKey: 'sensitivity.trendMaxTopShare', value: 100 },
    ] as const;
    await withSaved.insert(parameterOverrides).values([...saved]);
    for (const world of [db, drained, withSaved]) {
      await request(world, FULL, 'parameter_change');
    }
    await run(drained, LATER);
    await run(withSaved, LATER);
    await run(db, CUT);
    await run(db, CUT);
    await db.insert(parameterOverrides).values([...saved]);

    await run(db, LATER);

    const cut = await comparable(db);
    const whole = await comparable(drained);
    expect(cut.trends).toStrictEqual(whole.trends);
    // The parameters saved change the trend of a job that starts with them.
    const changed = await comparable(withSaved);
    expect(changed.trends).not.toStrictEqual(whole.trends);
  });

  it('[CL-SEN-16] [DSN-29] journals the end of a job at the instant of its last unit, read once for the unit', async () => {
    const db = await database();
    await follow(db, { source: 'p01', count: 3 });
    await request(db, FULL, 'parameter_change');
    // A clock that moves on at each read: a second read within a unit gives another instant.
    let reads = 0;
    const ticking = () => {
      reads += 1;
      return toEpochMs(T + reads);
    };
    onTestFinished(installFakeClock({ now: ticking }));

    await run(db, LATER);

    const [trend] = await db.select({ at: generalTrends.computedAt }).from(generalTrends).limit(1);
    const [end] = await endsOf(db);
    expect(end?.occurredAt).toStrictEqual(trend?.at);
  });

  it('[SEN-34] [TRV-30] recalculates every trend of a full job once its players are done, a type before the last player in code-unit order included', async () => {
    const db = await database();
    await insertEventType(db, { id: CONTRACT_DISPUTE, name: CONTRACT_DISPUTE });
    await follow(db, {
      source: 'p01',
      count: 3,
      eventTypeId: CONTRACT_DISPUTE,
      id: LATE_PLAYER_ID,
    });
    await request(db, FULL, 'parameter_change');

    await run(db, CUT);
    await run(db, LATER);

    const typed = await db
      .selectDistinct({ eventTypeId: generalTrends.eventTypeId })
      .from(generalTrends);
    expect(typed).toStrictEqual([{ eventTypeId: CONTRACT_DISPUTE }]);
  });

  it('[CL-SEN-18] dates the one version that replaces a pair’s and a trend’s from the creation of their earliest waiting tracked case, else from the job’s instant', async () => {
    const db = await database();
    await insertCalendarType(db);
    const [lower, higher] = await twoPlayers(db);
    const played = await gamesOf(db, lower.id);
    const last = played.at(-1);
    const tipOff = toEpochMs(last?.tipOff.getTime() ?? 0);
    // His birthday falls on his last game, derived the day before: a tracked case (SUI-04),
    // waiting for the game's lines, which are not published at the job's instant.
    const created = toEpochMs(tipOff - DAY_MS);
    await waitingBirthday(db, lower, { gameId: last?.id ?? 0, tipOff, created });
    const job = toEpochMs(tipOff - HOUR_MS);
    onTestFinished(installFakeClock(fixedClock(job)));
    await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));

    await expect(run(db, LATER)).resolves.toStrictEqual({ ok: true, value: { kind: 'done' } });

    await expect(versionInstants(db)).resolves.toStrictEqual(
      inOwnerOrder([
        [`${lower.id} ${BIRTHDAY}`, created, job],
        [`${lower.id} ${MEDIA_STORM}`, job, job],
        [`${higher.id} ${MEDIA_STORM}`, job, job],
        [`trend ${BIRTHDAY}`, created, job],
        [`trend ${MEDIA_STORM}`, job, job],
      ]),
    );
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

  it('[SEN-48] [SEN-37] [DSN-29] recalculates as if the withdrawn events never existed, under the cause recalculation, and journals each end naming nothing', async () => {
    const db = await database();
    const { eventIds: withdrawn } = await coOccurring(db, true);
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
      ends: [endOf('parameter_change'), endOf('recalculation')],
    });
  });
});
