import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  followedPlayers,
  incidents,
  playerIndicators,
  playerTeamChanges,
  teamSourceRefs,
} from '@/lib/db';
import {
  confirmMapping,
  pendingMappings,
  refreshIndicators,
  refreshPendingCandidates,
  storeDirectory,
} from '@/lib/games';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { playerItems } from './players';
import { todoList } from './todo-list';

import type { MappingTodoItem, PauseSuggestionTodoItem, PlayersTodoItem } from './players';
import type { Database } from '@/lib/db';
import type { FakeStatsSource } from '@/lib/stats-source';

const START = toEpochMs(Date.UTC(2026, 10, 10, 12));
const SEASON = '2025-26';
const OLDEST_SEASON = '1993-94';
const CALL_WINDOW_MS = 60_000;
// The first game of the invented season, 1 against 6, and its scheduled start.
const FIRST_GAME = '2025-26:r01:h1';
const FIRST_GAME_START = Date.UTC(2025, 9, 21, 23, 30);
const MS = 1;
// activeCount, the players with their absence, the parameters, and the three of `pendingMappings`.
const SECTION_STATEMENTS = 6;
const NEW_PLAYER = { kind: 'new_player' };

const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const P03 = leaguePlayerId('p03');
const P04 = leaguePlayerId('p04');
const P05 = leaguePlayerId('p05');
const P07 = leaguePlayerId('p07');

const mappingsIn = (items: readonly PlayersTodoItem[]): readonly MappingTodoItem[] =>
  items.filter((item): item is MappingTodoItem => 'candidates' in item);

const suggestionsIn = (items: readonly PlayersTodoItem[]): readonly PauseSuggestionTodoItem[] =>
  items.filter((item): item is PauseSuggestionTodoItem => 'rowVersion' in item);

const refsOf = (candidates: readonly { sourcePlayerRef: string }[]) =>
  candidates.map((candidate) => candidate.sourcePlayerRef);

/** Records every statement sent through `db`. */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

describe('the players section of the to-do list', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let source: FakeStatsSource;
  let gameIds: ReadonlyMap<string, number>;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    source = createFakeStatsSource();
    gameIds = await insertLeagueSeason(db, SEASON);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The directory read of a statistics update: the fake's answer stored, or nothing when it does not answer. */
  async function isDirectoryUpdated(): Promise<boolean> {
    const ctx = {
      deadline: toEpochMs(now() + CALL_WINDOW_MS),
      signal: new AbortController().signal,
    };
    const outcome = await source.getSeasonPlayers(ctx, { season: SEASON, knownVersion: null });
    if (!outcome.ok || outcome.value.kind !== 'read') {
      return false;
    }
    const { data } = outcome.value;
    const stored = await db.transaction(async (tx) =>
      storeDirectory(tx, { season: SEASON, entries: data }),
    );
    return stored.ok;
  }

  const refreshCandidates = async () => db.transaction(async (tx) => refreshPendingCandidates(tx));

  async function setStatus(playerId: string, status: 'paused' | 'withdrawn'): Promise<void> {
    await db.update(followedPlayers).set({ status }).where(eq(followedPlayers.id, playerId));
  }

  /** Stores the player's indicators: `gamesMissed` team games missed since `lastGame`, if any. */
  async function absent(playerId: string, gamesMissed: number, lastGame?: string): Promise<void> {
    await db
      .insert(playerIndicators)
      .values({
        playerId,
        indicatorSeason: SEASON,
        gamesPlayedThisSeason: 0,
        consecutiveTeamGamesMissed: gamesMissed,
        lastGamePlayedId: lastGame === undefined ? null : gameIds.get(lastGame),
        computedAt: new Date(START),
      })
      .onConflictDoUpdate({
        target: playerIndicators.playerId,
        set: { consecutiveTeamGamesMissed: gamesMissed },
      });
  }

  /** Records that the owner declined the suggestion to pause p01 at `at`. */
  async function declineAt(at: number): Promise<void> {
    await db
      .update(followedPlayers)
      .set({ pauseSuggestionDeclinedAt: new Date(at) })
      .where(eq(followedPlayers.id, P01));
  }

  const suggestedIds = async () => suggestionsIn(await playerItems(db)).map((item) => item.ref.id);

  it('[IHM-20] [JOU-06] invites to add a player while none is followed, between the incidents and the proposed types', async () => {
    expect(await playerItems(db)).toStrictEqual([{ ref: NEW_PLAYER }]);

    await db
      .insert(incidents)
      .values({ kind: 'backup_failed', causeKey: 'desktop', openedAt: new Date(START) });
    await insertEventType(db, { id: 'trade-rumor', name: 'Trade rumor', status: 'proposed' });
    const list = await todoList(db, 1);

    expect(list.sections.map(({ section }) => section)).toStrictEqual([
      'incidents',
      'players',
      'proposed_types',
    ]);
    expect(list.sections[1]).toStrictEqual({
      section: 'players',
      items: [{ ref: NEW_PLAYER }],
      hiddenCount: 0,
    });
    expect(list.count).toBe(3);
  });

  it('[IHM-20] [JOU-06] [JOU-04] drops the invitation with the first player, even withdrawn, and reminds that no player is active', async () => {
    await insertPlayer(db, { overrides: { status: 'withdrawn' } });

    expect(await playerItems(db)).toStrictEqual([
      { ref: NEW_PLAYER, activeCount: 0, indicativeMin: 20, maxActive: 30 },
    ]);
  });

  it('[IHM-20] [JOU-04] reminds below the indicative minimum, counting active players only, and not at it', async () => {
    await setOwnerParam(db, 'players.maxActive', 25);
    await setOwnerParam(db, 'players.indicativeMin', 3);
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p03', overrides: { status: 'paused' } });
    await insertPlayer(db, { source: 'p04', overrides: { status: 'withdrawn' } });

    expect(await playerItems(db)).toStrictEqual([
      { ref: NEW_PLAYER, activeCount: 2, indicativeMin: 3, maxActive: 25 },
    ]);

    await insertPlayer(db, { source: 'p05' });

    expect(await playerItems(db)).toStrictEqual([]);
  });

  it('[IHM-20] [JOU-04] gives no reminder when the indicative minimum is 0, even with no active player', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await insertPlayer(db, { overrides: { status: 'paused' } });

    expect(await playerItems(db)).toStrictEqual([]);
  });

  it('[IHM-20] [JOU-10] [STA-03] lists each mapping to establish of an active or paused player with its candidates, by name, until one is confirmed', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    expect(await isDirectoryUpdated()).toBe(true);
    const castell = await insertUnmappedPlayer(db, { displayName: 'Dario Castell' });
    const varga = await insertUnmappedPlayer(db, { displayName: 'Ansel Varga', status: 'paused' });
    const quarry = await insertUnmappedPlayer(db, { displayName: 'Zeno Quarry' });
    const ashgrove = await insertUnmappedPlayer(db, { displayName: 'Corwin Ashgrove' });
    await setStatus(ashgrove.id, 'withdrawn');
    await refreshCandidates();
    const pending = await pendingMappings(db);

    const items = await playerItems(db);

    expect(
      items.map((item) => [item.ref, 'candidates' in item && refsOf(item.candidates)]),
    ).toStrictEqual([
      [{ kind: 'player_edit', id: varga.id }, ['p01']],
      [{ kind: 'player_edit', id: castell.id }, ['p02', 'p03']],
      [{ kind: 'player_edit', id: quarry.id }, []],
    ]);
    expect(mappingsIn(items)).toStrictEqual(
      [varga, castell, quarry].map((player) => ({
        ref: { kind: 'player_edit', id: player.id },
        displayName: player.displayName,
        candidates: pending.find((mapping) => mapping.playerId === player.id)?.candidates,
      })),
    );

    const confirmed = await db.transaction(async (tx) =>
      confirmMapping(tx, { playerId: castell.id, sourcePlayerRef: 'p02' }),
    );

    expect(confirmed.ok).toBe(true);
    expect(mappingsIn(await playerItems(db)).map((item) => item.ref.id)).toStrictEqual([
      varga.id,
      quarry.id,
    ]);
  });

  it('[CA-IHM-24] [JOU-10] shows no candidate for a player added while the source is unavailable, then the candidates of the next update in the same item', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    source.inject({ kind: 'outage', times: 1 });
    expect(await isDirectoryUpdated()).toBe(false);
    const castell = await insertUnmappedPlayer(db, { displayName: 'Dario Castell' });
    await refreshCandidates();
    const item = { ref: { kind: 'player_edit', id: castell.id }, displayName: 'Dario Castell' };

    expect(await playerItems(db)).toStrictEqual([{ ...item, candidates: [] }]);

    expect(await isDirectoryUpdated()).toBe(true);
    await refreshCandidates();
    const items = mappingsIn(await playerItems(db));

    expect(items.map(({ ref, displayName }) => ({ ref, displayName }))).toStrictEqual([item]);
    expect(refsOf(items[0]?.candidates ?? [])).toStrictEqual(['p02', 'p03']);
  });

  it('[JOU-22] [CL-JOU-05] suggests pausing each active player whose missed team games reach the threshold, by name then identifier, with his row version, never a paused or withdrawn one', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    // Written out of the order of the section: p03 before p02, both named Dario Castell.
    await insertPlayer(db, { source: 'p03' });
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p04', overrides: { rowVersion: 4 } });
    await insertPlayer(db, { source: 'p01', overrides: { status: 'paused' } });
    await insertPlayer(db, { source: 'p05', overrides: { status: 'withdrawn' } });
    // An active player whose indicators are not stored yet.
    await insertPlayer(db, { source: 'p06' });
    await absent(P03, 10, FIRST_GAME);
    await absent(P02, 9, FIRST_GAME);
    await absent(P04, 12, FIRST_GAME);
    await absent(P01, 12, FIRST_GAME);
    await absent(P05, 12, FIRST_GAME);

    expect(await playerItems(db)).toStrictEqual([
      { ref: { kind: 'player', id: P04 }, displayName: 'Corwin Ashgrove', rowVersion: 4 },
      { ref: { kind: 'player', id: P03 }, displayName: 'Dario Castell', rowVersion: 1 },
    ]);

    await setOwnerParam(db, 'players.prolongedAbsenceGames', 9);

    expect(await suggestedIds()).toStrictEqual([P04, P02, P03]);

    await absent(P04, 0, FIRST_GAME);

    expect(await suggestedIds()).toStrictEqual([P02, P03]);
  });

  it('[IHM-20] [JOU-04] [JOU-10] [JOU-22] puts the reminder first, then the mappings to establish, then the pause suggestions', async () => {
    await insertPlayer(db, { source: 'p01' });
    await absent(P01, 10, FIRST_GAME);
    const quarry = await insertUnmappedPlayer(db, { displayName: 'Zeno Quarry' });

    expect(await playerItems(db)).toStrictEqual([
      { ref: NEW_PLAYER, activeCount: 2, indicativeMin: 20, maxActive: 30 },
      { ref: { kind: 'player_edit', id: quarry.id }, displayName: 'Zeno Quarry', candidates: [] },
      { ref: { kind: 'player', id: P01 }, displayName: 'Ansel Varga', rowVersion: 1 },
    ]);
  });

  it('[JOU-22] keeps a declined suggestion away until a game that starts strictly after the decline', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await insertPlayer(db, { source: 'p01' });
    await absent(P01, 10, FIRST_GAME);

    await declineAt(FIRST_GAME_START + MS);
    expect(await suggestedIds()).toStrictEqual([]);

    await declineAt(FIRST_GAME_START);
    expect(await suggestedIds()).toStrictEqual([]);

    await declineAt(FIRST_GAME_START - MS);
    expect(await suggestedIds()).toStrictEqual([P01]);

    await absent(P01, 0, FIRST_GAME);
    expect(await suggestedIds()).toStrictEqual([]);
  });

  it('[JOU-22] keeps declined the suggestion of a player who has played no game since', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await insertPlayer(db, { source: 'p01' });
    await absent(P01, 10);

    expect(await suggestedIds()).toStrictEqual([P01]);

    await declineAt(START);

    expect(await suggestedIds()).toStrictEqual([]);
  });

  it('[CA-JOU-14] [JOU-22] [CL-JOU-15] suggests pausing player A once the indicators count ten team games missed, and leaves him active', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await insertPlayer(db, { source: 'p07' });
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '5'));
    // He joins team 5 before its first game of the season, and plays none of its ten.
    await db.insert(playerTeamChanges).values({
      playerId: P07,
      changedAt: new Date(Date.UTC(2025, 9, 1)),
      newTeamId: team?.id,
      origin: 'observed',
    });
    expect(await playerItems(db)).toStrictEqual([]);

    await db.transaction(async (tx) =>
      refreshIndicators(tx, { now: START, firstCoveredSeason: OLDEST_SEASON }),
    );

    const [stored] = await db
      .select({ missed: playerIndicators.consecutiveTeamGamesMissed })
      .from(playerIndicators)
      .where(eq(playerIndicators.playerId, P07));
    expect(stored).toStrictEqual({ missed: 10 });
    expect(await playerItems(db)).toStrictEqual([
      { ref: { kind: 'player', id: P07 }, displayName: 'Rafe Lindqvist', rowVersion: 1 },
    ]);
    expect(
      await db
        .select({ status: followedPlayers.status, rowVersion: followedPlayers.rowVersion })
        .from(followedPlayers),
    ).toStrictEqual([{ status: 'active', rowVersion: 1 }]);
  });

  it('[IHM-20] reads the section in as many statements with five players as with one', async () => {
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await isDirectoryUpdated();
    const others = ['Dario Castell', 'Corwin Ashgrove', 'Ilias Brenner', 'Soren Vail'];
    await insertUnmappedPlayer(db, { displayName: 'Ansel Varga' });
    await refreshCandidates();
    const statements: string[] = [];
    recordStatements(db, statements);

    const one = await playerItems(db);

    expect(mappingsIn(one).map((item) => item.candidates.length > 0)).toStrictEqual([true]);
    expect(statements).toHaveLength(SECTION_STATEMENTS);

    for (const displayName of others) {
      await insertUnmappedPlayer(db, { displayName });
    }
    await refreshCandidates();
    statements.length = 0;
    const five = await playerItems(db);

    expect(mappingsIn(five).map((item) => item.candidates.length > 0)).toStrictEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(statements).toHaveLength(SECTION_STATEMENTS);
  });
});
