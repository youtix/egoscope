import { and, asc, eq } from 'drizzle-orm';
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, createTestDatabase, games, parameterChanges } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { processRecalculationJobs, requestRecalculation, verdictHistory } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertUnmappedPlayer,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { readProfilesScreen } from './queries';

import type { ProfilesQuery } from './schema';
import type { Database } from '@/lib/db';
import type { RecalculationCause } from '@/lib/sensitivity';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { LeaguePlayer, PlayerRow } from '@/lib/testing';

// Every call to the statistics source goes to the shared fake: a recalculation checks that the
// source is configured, and reads nothing from it.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const NO_FILTER: ProfilesQuery = { verdict: null, playerId: null, eventTypeId: null, page: 1 };
// The smallest page size that display.listPageSize accepts.
const SMALLEST_PAGE_SIZE = 10;
// Invented players, one more than a page holds, in the order of the list.
const QUILLS = Array.from(
  { length: SMALLEST_PAGE_SIZE + 1 },
  (_, index) => `Quill ${String(index + 1).padStart(2, '0')}`,
);
const ROOKIE_TYPE = { id: 'rookie-wall', name: 'A rookie wall' };
// 1 July 2025 at noon UTC, after the season of the cases: the clock of the recalculations.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A budget an hour past the clock, which lets each call run its whole job.
const BUDGET_END = toEpochMs(T + 3_600_000);
const DAY_MS = 86_400_000;
const SEASON = '2024-25';
const PERIOD = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2025-06-02' }];
// The lot of the parameters listed, and the version of a parameter never set.
const LOT = 1;
const NO_VERSION = 0;
const POSSIBLE_KEY = 'sensitivity.possibleSignalToNoise';
// The "possible" threshold that the change sets, below the first player's signal-to-noise.
const LOWERED_POSSIBLE = 0.5;
// The most calls that a recalculation of two players may take before it is done.
const MOST_CALLS = 20;

/** A database of the test's own, closed when the test ends. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** The media storm and the rookie wall, then the players of `typesOf`, each with an inconclusive profile below the case threshold for each of his types. */
async function profilesOf(
  db: Database,
  typesOf: readonly (readonly [LeaguePlayer, readonly string[]])[],
): Promise<void> {
  await insertEventType(db);
  await insertEventType(db, ROOKIE_TYPE);
  for (const [source, eventTypeIds] of typesOf) {
    await insertPlayer(db, { source });
    for (const eventTypeId of eventTypeIds) {
      await insertProfile(db, { playerId: leaguePlayerId(source), eventTypeId });
    }
  }
}

/** Two players, each with a profile of the media storm and one of the rookie wall. */
const twoPlayersTwoTypes = async (db: Database): Promise<void> =>
  profilesOf(db, [
    ['p04', [ROOKIE_TYPE.id, MEDIA_STORM]],
    ['p01', [ROOKIE_TYPE.id, MEDIA_STORM]],
  ]);

/** The players, the types and the lines of a screen, by name. */
const shown = (list: Awaited<ReturnType<typeof readProfilesScreen>>) => ({
  players: list.players.map(({ name }) => name),
  types: list.types.map(({ name }) => name),
  lines: list.lines.map(({ playerName, typeName }) => `${playerName}, ${typeName}`),
  total: list.listing.total,
});

/** Sets display.listPageSize to its smallest value. */
async function useSmallestPages(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const saved = await setParam(tx, {
      key: 'display.listPageSize',
      value: SMALLEST_PAGE_SIZE,
      expectedVersion: NO_VERSION,
    });
    expect(saved.ok).toBe(true);
  });
}

/** A followed player named `name` with a media storm profile. */
async function stormProfileOf(db: Database, name: string): Promise<PlayerRow> {
  const player = await insertUnmappedPlayer(db, { displayName: name });
  await insertProfile(db, { playerId: player.id, eventTypeId: MEDIA_STORM });
  return player;
}

/** The media storm, then each of `names` with a profile of it, written in the reverse of their order. */
async function stormProfilesOf(
  db: Database,
  names: readonly string[],
): Promise<readonly PlayerRow[]> {
  await insertEventType(db);
  const players: PlayerRow[] = [];
  for (const name of names.toReversed()) {
    players.unshift(await stormProfileOf(db, name));
  }
  return players;
}

/** The names of the players of the lines of a screen. */
const namesOf = (list: Awaited<ReturnType<typeof readProfilesScreen>>) =>
  list.lines.map(({ playerName }) => playerName);

/**
 * Follows the invented player `source`, named `name`, with his lines of the season, and
 * records the media storms of an import, one the day before each of his first `count`
 * games, each with its press source of that day, so that it precedes the game (IMP-18).
 */
async function followWithStorms(
  db: Database,
  { source, name, count }: Readonly<{ source: LeaguePlayer; name: string; count: number }>,
): Promise<PlayerRow> {
  const player = await insertPlayer(db, { source, overrides: { displayName: name } });
  await insertBoxScores(db, { playerId: player.id, source, season: SEASON });
  const request = await insertRequest(db, { playerId: player.id, types: PERIOD });
  const imported = await insertImport(db, { request, covered: PERIOD });
  const played = await db
    .select({ tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, player.id), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt))
    .limit(count);
  for (const game of played) {
    const referenceDateOn = gameDay(toEpochMs(game.tipOff.getTime() - DAY_MS));
    const event = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { referenceDateOn, createdAt: new Date(T) },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: referenceDateOn },
    });
  }
  return player;
}

/** Runs the recalculation jobs until none is left, as the scheduled task does, and fails past `MOST_CALLS`. */
async function drainJobs(db: Database): Promise<void> {
  for (let call = 0; call < MOST_CALLS; call += 1) {
    const progress = await processRecalculationJobs({ db, budget: { endsAt: BUDGET_END } }, []);
    expect(progress.ok).toBe(true);
    if (progress.ok && progress.value.kind === 'done') {
      return;
    }
  }
  throw new Error(`The recalculation was not done after ${String(MOST_CALLS)} calls.`);
}

/** Records a full recalculation of `cause`, then runs it to its end. */
async function recalculateAll(db: Database, cause: RecalculationCause): Promise<void> {
  await db.transaction(async (tx) => requestRecalculation(tx, { kind: 'full' }, cause));
  await drainJobs(db);
}

/**
 * Saves the lowered "possible" threshold from the version in force and records the full
 * recalculation in the same transaction, as the parameters screen composes them (module
 * map section 1.7, TRV-35).
 */
async function lowerPossibleThreshold(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await listRegistry(tx, LOT);
    const row = rows.find(({ key }) => key === POSSIBLE_KEY);
    const saved = await setParam(tx, {
      key: POSSIBLE_KEY,
      value: LOWERED_POSSIBLE,
      expectedVersion: row?.setting?.version ?? NO_VERSION,
    });
    expect(saved.ok).toBe(true);
    await requestRecalculation(tx, { kind: 'full' }, 'parameter_change');
  });
}

describe('readProfilesScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-49] lists every profile without a filter, and offers every player in the order of the list and every type by name', async () => {
    const db = await openDatabase();
    // The first player of the list has the media storm alone, so that the types appear in
    // the list in another order than their names.
    await profilesOf(db, [
      ['p04', [ROOKIE_TYPE.id, MEDIA_STORM]],
      ['p01', [MEDIA_STORM]],
    ]);

    const list = await readProfilesScreen(db, NO_FILTER);

    expect(shown(list)).toStrictEqual({
      players: ['Ansel Varga', 'Corwin Ashgrove'],
      types: ['A rookie wall', 'Media storm'],
      lines: [
        'Ansel Varga, Media storm',
        'Corwin Ashgrove, A rookie wall',
        'Corwin Ashgrove, Media storm',
      ],
      total: 3,
    });
    expect([list.query, list.zone]).toStrictEqual([NO_FILTER, 'Europe/Paris']);
  });

  it('[IHM-49] [CA-IHM-12] keeps the profiles of the filter with the total of every profile, and still offers every player and type', async () => {
    const db = await openDatabase();
    await twoPlayersTwoTypes(db);
    const query: ProfilesQuery = {
      verdict: 'inconclusive',
      playerId: leaguePlayerId('p04'),
      eventTypeId: MEDIA_STORM,
      page: 1,
    };

    const list = await readProfilesScreen(db, query);
    const byPlayer = await readProfilesScreen(db, {
      ...NO_FILTER,
      playerId: leaguePlayerId('p01'),
    });
    const byType = await readProfilesScreen(db, { ...NO_FILTER, eventTypeId: ROOKIE_TYPE.id });
    const byVerdict = await readProfilesScreen(db, { ...NO_FILTER, verdict: 'possible' });

    expect(shown(list)).toStrictEqual({
      players: ['Ansel Varga', 'Corwin Ashgrove'],
      types: ['A rookie wall', 'Media storm'],
      lines: ['Corwin Ashgrove, Media storm'],
      total: 4,
    });
    expect([list.query, list.listing.filter]).toStrictEqual([
      query,
      { verdict: 'inconclusive', playerId: leaguePlayerId('p04'), eventTypeId: MEDIA_STORM },
    ]);
    expect(shown(byPlayer).lines).toStrictEqual([
      'Ansel Varga, A rookie wall',
      'Ansel Varga, Media storm',
    ]);
    expect(shown(byType).lines).toStrictEqual([
      'Ansel Varga, A rookie wall',
      'Corwin Ashgrove, A rookie wall',
    ]);
    expect([shown(byVerdict).lines, byVerdict.listing.total]).toStrictEqual([[], 4]);
  });

  it('[IHM-49] applies no filter for a player or a type that no profile names', async () => {
    const db = await openDatabase();
    await twoPlayersTwoTypes(db);

    const list = await readProfilesScreen(db, {
      verdict: null,
      playerId: leaguePlayerId('p09'),
      eventTypeId: 'not-a-type',
      page: 1,
    });

    expect(list.query).toStrictEqual(NO_FILTER);
    expect([list.listing.filter, shown(list).lines.length]).toStrictEqual([{}, 4]);
  });

  it('[IHM-18] cuts the list in slices of display.listPageSize, in the order of the list', async () => {
    const db = await openDatabase();
    await useSmallestPages(db);
    await stormProfilesOf(db, QUILLS.slice(0, SMALLEST_PAGE_SIZE));

    const full = await readProfilesScreen(db, NO_FILTER);

    expect([namesOf(full), full.hasNextPage]).toStrictEqual([
      QUILLS.slice(0, SMALLEST_PAGE_SIZE),
      false,
    ]);

    await stormProfileOf(db, 'Quill 11');

    const first = await readProfilesScreen(db, NO_FILTER);
    const second = await readProfilesScreen(db, { ...NO_FILTER, page: 2 });

    expect([first.query.page, namesOf(first), first.hasNextPage]).toStrictEqual([
      1,
      QUILLS.slice(0, SMALLEST_PAGE_SIZE),
      true,
    ]);
    expect([second.query.page, namesOf(second), second.hasNextPage]).toStrictEqual([
      2,
      ['Quill 11'],
      false,
    ]);
    expect(second.listing.profiles).toHaveLength(QUILLS.length);
  });

  it('[IHM-18] serves the last page for a page past it, and the first page of an empty list', async () => {
    const db = await openDatabase();
    await useSmallestPages(db);
    await stormProfilesOf(db, QUILLS);
    const empty = await openDatabase();

    const past = await readProfilesScreen(db, { ...NO_FILTER, page: 5 });
    const none = await readProfilesScreen(empty, { ...NO_FILTER, page: 3 });

    expect([past.query.page, namesOf(past), past.hasNextPage]).toStrictEqual([
      2,
      ['Quill 11'],
      false,
    ]);
    expect([none.query.page, namesOf(none), none.hasNextPage]).toStrictEqual([1, [], false]);
  });

  it('[IHM-18] [IHM-49] slices the profiles that the filter keeps, and keeps the count and the total of the whole list', async () => {
    const db = await openDatabase();
    await useSmallestPages(db);
    const [first] = await stormProfilesOf(db, QUILLS);
    assert.ok(first);
    await insertEventType(db, ROOKIE_TYPE);
    await insertProfile(db, { playerId: first.id, eventTypeId: ROOKIE_TYPE.id });

    const list = await readProfilesScreen(db, { ...NO_FILTER, eventTypeId: MEDIA_STORM, page: 2 });

    expect([namesOf(list), list.hasNextPage]).toStrictEqual([['Quill 11'], false]);
    expect([list.listing.profiles.length, list.listing.total]).toStrictEqual([11, 12]);
  });

  it('[CA-SEN-18] [SEN-34] [SEN-37] [TRV-35] recalculates every profile after a change of the "possible" threshold, writes each changed verdict with the cause parameter_change, and gives the date of that change', async () => {
    onTestFinished(installFakeClock(fixedClock(T)));
    const db = await openDatabase();
    await insertEventType(db);
    await insertLeagueSeason(db, SEASON);
    // Seven cases of a signal-to-noise ratio of about 0.55, between the lowered threshold
    // and the default, and two cases, too few for a verdict at any threshold.
    const changed = await followWithStorms(db, { source: 'p01', name: 'Ansel Varga', count: 7 });
    await followWithStorms(db, { source: 'p02', name: 'Brennan Oakes', count: 2 });
    await recalculateAll(db, 'recalculation');
    const before = await readProfilesScreen(db, NO_FILTER);

    await lowerPossibleThreshold(db);
    await drainJobs(db);

    const after = await readProfilesScreen(db, NO_FILTER);
    const verdicts = (list: typeof before) =>
      list.listing.profiles.map(({ playerName, values }) => [playerName, values.verdict]);
    expect(verdicts(before)).toStrictEqual([
      ['Ansel Varga', { level: 'inconclusive', direction: null }],
      ['Brennan Oakes', { level: 'inconclusive', direction: null }],
    ]);
    expect(verdicts(after)).toStrictEqual([
      ['Ansel Varga', { level: 'possible', direction: 'increase' }],
      ['Brennan Oakes', { level: 'inconclusive', direction: null }],
    ]);
    const histories = await Promise.all(
      after.listing.profiles.map(async ({ id }) => verdictHistory(db, { profileId: id })),
    );
    expect(
      histories.map((history) =>
        history
          .filter(({ cause }) => cause === 'parameter_change')
          .map(({ changedAt, to }) => [changedAt, to.verdict.level]),
      ),
    ).toStrictEqual([[[T, 'possible']], []]);
    const [change] = await db
      .select({ journalEntryId: parameterChanges.journalEntryId })
      .from(parameterChanges)
      .where(eq(parameterChanges.parameterKey, POSSIBLE_KEY));
    expect([
      after.listing.profiles[0]?.playerId,
      after.listing.lastCalculationChange,
    ]).toStrictEqual([changed.id, { changedAt: T, journalEntryId: change?.journalEntryId }]);
  });
});
