import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  followedPlayers,
  playerNameVariants,
  teams,
  teamSeasons,
  teamSourceRefs,
} from '@/lib/db';
import { nextGame } from '@/lib/games';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  leaguePlayerId,
  profiledPlayer,
  requestToDo,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { playersQueryOf, readPlayers } from './queries';

import type { Database, TestDatabase } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// 10 January 2028, noon in New York: no stored span tells its season.
const UNREAD_SEASON_DAY = toEpochMs(Date.UTC(2028, 0, 10, 17, 0));
const ANSEL = leaguePlayerId('p01');
const CORWIN = leaguePlayerId('p04');
const ILIAS = leaguePlayerId('p05');
const SOREN = leaguePlayerId('p09');
const ACTIVE = { status: 'active', search: '', page: 1 } as const;
const PARIS = 'Europe/Paris';
const HERONS_REF = '1';
const HERONS = { name: 'Herons', location: 'Harbor City', abbreviation: 'HCH' };
const WITHOUT_TEAM = { kind: 'no_game_scheduled', reason: 'player_without_team' } as const;

/** The id of the Harbor City Herons, the league's team 1. */
async function heronsId(db: Database): Promise<number> {
  const [row] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, HERONS_REF));
  assert.ok(row !== undefined);
  return row.id;
}

/** A team that only 2025-26 lists, which the latest season no longer does. */
async function defunctTeam(db: Database): Promise<number> {
  const [team] = await db
    .insert(teams)
    .values({ abbreviation: 'OTO', name: 'Owls' })
    .returning({ id: teams.id });
  assert.ok(team !== undefined);
  await db.insert(teamSeasons).values({
    teamId: team.id,
    season: '2025-26',
    name: 'Owls',
    location: 'Old Town',
    abbreviation: 'OTO',
  });
  return team.id;
}

/**
 * The followed players of the screen: Ansel Varga of team 1, profiled with seven valid
 * cases; Corwin Ashgrove, without a team, also known as "Corky"; Soren Vail, without a
 * team, his request to do; Ilias Brenner, paused, of a team that the latest season no
 * longer lists; and the league's 2025-26 and 2026-27.
 */
async function world(): Promise<TestDatabase> {
  const database = await createTestDatabase();
  const { db } = database;
  await profiledPlayer(db);
  await insertProfile(db, { playerId: ANSEL, view: 'all_cases' });
  await insertLeagueSeason(db, '2025-26');
  await insertLeagueSeason(db, '2026-27');
  await db
    .update(followedPlayers)
    .set({ currentTeamId: await heronsId(db) })
    .where(eq(followedPlayers.id, ANSEL));
  await insertPlayer(db, { source: 'p04' });
  await db
    .insert(playerNameVariants)
    .values({ playerId: CORWIN, kind: 'nickname', text: 'Corky', normalizedText: 'corky' });
  await requestToDo(db);
  await insertPlayer(db, {
    source: 'p05',
    overrides: { status: 'paused', currentTeamId: await defunctTeam(db) },
  });
  return database;
}

/** Counts the statements that `db` sends from now on. */
function statementCounter(db: Database): () => number {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  return () => query.mock.calls.length;
}

describe('playersQueryOf', () => {
  it('[JOU-28] [IHM-18] reads the status, the name searched and the page from the address', () => {
    expect(playersQueryOf({ status: 'withdrawn', q: 'Vail', page: '3' })).toStrictEqual({
      status: 'withdrawn',
      search: 'Vail',
      page: 3,
    });
    expect(playersQueryOf({ status: 'paused' })).toStrictEqual({
      status: 'paused',
      search: '',
      page: NaN,
    });
  });

  it('[JOU-28] shows the active players for a status that is missing, unknown or repeated, and searches nothing for a repeated name', () => {
    expect(
      [{}, { status: 'retired' }, { status: ['paused', 'withdrawn'] }].map(
        (params) => playersQueryOf(params).status,
      ),
    ).toStrictEqual(['active', 'active', 'active']);
    expect(playersQueryOf({ q: ['Vail', 'Varga'] }).search).toBe('');
  });
});

describe('readPlayers', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let database: TestDatabase;
  let db: Database;
  let restoreClock: () => void;

  beforeAll(async () => {
    restoreClock = installFakeClock(fixedClock(NOW));
    database = await world();
    ({ db } = database);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    restoreClock();
    await database.close();
  });

  it('[JOU-28] [IHM-21] [CL-JOU-14] [CL-JOU-23] gives each active player his team, status, backtest status, valid cases and next game, in name order', async () => {
    const herons = await heronsId(db);
    const anselNext = await nextGame(db, ANSEL, NOW);
    assert.ok(anselNext.ok);

    const page = await readPlayers(db, ACTIVE, NOW);

    expect(anselNext.value).toMatchObject({ kind: 'game', gameDayOn: '2026-11-10' });
    expect(page).toStrictEqual({
      query: ACTIVE,
      players: [
        {
          id: ANSEL,
          displayName: 'Ansel Varga',
          status: 'active',
          team: { teamId: herons, ...HERONS },
          backtest: { status: 'imported', importedAt: NOW },
          validCaseCount: 7,
          nextGame: anselNext.value,
        },
        {
          id: CORWIN,
          displayName: 'Corwin Ashgrove',
          status: 'active',
          team: null,
          backtest: { status: 'never_requested' },
          validCaseCount: 0,
          nextGame: WITHOUT_TEAM,
        },
        {
          id: SOREN,
          displayName: 'Soren Vail',
          status: 'active',
          team: null,
          backtest: { status: 'request_to_do' },
          validCaseCount: 0,
          nextGame: WITHOUT_TEAM,
        },
      ],
      hasNextPage: false,
      hasFollowedPlayers: true,
      zone: PARIS,
    });
  });

  it('[JOU-28] shows the paused players when asked, a team that the latest season no longer lists as none', async () => {
    const iliasNext = await nextGame(db, ILIAS, NOW);
    assert.ok(iliasNext.ok);

    const page = await readPlayers(db, { ...ACTIVE, status: 'paused' }, NOW);

    expect(page.players).toStrictEqual([
      {
        id: ILIAS,
        displayName: 'Ilias Brenner',
        status: 'paused',
        team: null,
        backtest: { status: 'never_requested' },
        validCaseCount: 0,
        nextGame: iliasNext.value,
      },
    ]);
  });

  it('[JOU-28] [CL-JOU-13] searches the display names and the variants', async () => {
    const byName = await readPlayers(db, { ...ACTIVE, search: 'VAIL' }, NOW);
    const byVariant = await readPlayers(db, { ...ACTIVE, search: 'corky' }, NOW);

    expect(byName.players.map(({ displayName }) => displayName)).toStrictEqual(['Soren Vail']);
    expect(byVariant.players.map(({ displayName }) => displayName)).toStrictEqual([
      'Corwin Ashgrove',
    ]);
  });

  it('[IHM-18] gives the page served: the first for a page that is not one, and an empty page past the last', async () => {
    const notAPage = await readPlayers(db, { ...ACTIVE, page: NaN }, NOW);
    const pastTheLast = await readPlayers(db, { ...ACTIVE, page: 2 }, NOW);

    expect(notAPage.query).toStrictEqual(ACTIVE);
    expect(pastTheLast).toStrictEqual({
      query: { ...ACTIVE, page: 2 },
      players: [],
      hasNextPage: false,
      hasFollowedPlayers: true,
      zone: PARIS,
    });
  });

  it('[JOU-28] says that players are followed when no player has the status asked', async () => {
    const page = await readPlayers(db, { ...ACTIVE, status: 'withdrawn' }, NOW);

    expect(page).toMatchObject({ players: [], hasFollowedPlayers: true });
  });

  it('[STA-26] [CL-STA-28] gives no next game while the schedule of the day is not read', async () => {
    const page = await readPlayers(db, ACTIVE, UNREAD_SEASON_DAY);

    expect(page.players.map(({ nextGame: next }) => next)).toStrictEqual([null, null, null]);
  });

  it('[JOU-28] reads a page of three players in as many queries as a page of one', async () => {
    const statements = statementCounter(db);
    const one = await readPlayers(db, { ...ACTIVE, search: 'vail' }, NOW);
    const forOne = statements();

    const three = await readPlayers(db, ACTIVE, NOW);

    expect([one.players.length, three.players.length]).toStrictEqual([1, 3]);
    expect(forOne).toBeGreaterThan(0);
    expect(statements() - forOne).toBe(forOne);
  });
});

/** `count` names `<prefix> NN`, numbered from 01. */
function numberedNames(prefix: string, count: number): readonly string[] {
  return Array.from(
    { length: count },
    (_, index) => `${prefix} ${String(index + 1).padStart(2, '0')}`,
  );
}

const ALDERS = numberedNames('Alder Fenn', 5);
const ZETAS = numberedNames('Zeta Rook', 25);
const SMALLEST_PAGE_SIZE = 10;

describe('readPlayers by pages', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let database: TestDatabase;
  let db: Database;
  let restoreClock: () => void;

  // Thirty active players, five "Alder Fenn" and twenty-five "Zeta Rook", ten a page.
  beforeAll(async () => {
    restoreClock = installFakeClock(fixedClock(NOW));
    database = await createTestDatabase();
    ({ db } = database);
    for (const [index, displayName] of [...ALDERS, ...ZETAS].entries()) {
      await insertPlayer(db, {
        source: 'p04',
        overrides: {
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          displayName,
        },
      });
    }
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.listPageSize', value: SMALLEST_PAGE_SIZE, expectedVersion: 0 }),
    );
    assert.ok(saved.ok);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    restoreClock();
    await database.close();
  });

  it.each([
    {
      pageName: 'the first page',
      query: ACTIVE,
      names: [...ALDERS, ...ZETAS.slice(0, 5)],
      hasNextPage: true,
    },
    {
      pageName: 'the last page',
      query: { ...ACTIVE, page: 3 },
      names: ZETAS.slice(15),
      hasNextPage: false,
    },
    {
      pageName: 'a page of a search',
      query: { ...ACTIVE, search: 'zeta', page: 2 },
      names: ZETAS.slice(10, 20),
      hasNextPage: true,
    },
  ])(
    '[IHM-18] pages by display.listPageSize and says whether a page follows: $pageName',
    async ({ query, names, hasNextPage }) => {
      const page = await readPlayers(db, query, NOW);

      expect(page.players.map(({ displayName }) => displayName)).toStrictEqual(names);
      expect(page).toMatchObject({ query, hasNextPage, hasFollowedPlayers: true });
    },
  );
});

describe('readPlayers without any player', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-54] gives an empty page that says no player is followed', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);

    const page = await readPlayers(database.db, ACTIVE, NOW);

    expect(page).toStrictEqual({
      query: ACTIVE,
      players: [],
      hasNextPage: false,
      hasFollowedPlayers: false,
      zone: PARIS,
    });
  });
});
