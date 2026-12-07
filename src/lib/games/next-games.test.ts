import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { withNextGame } from './next-games';
import { nextGame } from './queries';

import type { Database, TestDatabase } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// Saturday 15 August 2026, noon in New York: 2025-26 is over and 2026-27 has not begun.
const BETWEEN_SEASONS = toEpochMs(Date.UTC(2026, 7, 15, 16, 0));
// The first round of 2026-27 that the stored schedule holds as still to play: the league
// stores the games before 8 November as played.
const FIRST_GAME_TO_PLAY_ON = '2026-11-10';
// 10 January 2028, noon in New York: no stored span tells its season.
const UNREAD_SEASON_DAY = toEpochMs(Date.UTC(2028, 0, 10, 17, 0));
const P01 = leaguePlayerId('p01');
const P04 = leaguePlayerId('p04');
const P09 = leaguePlayerId('p09');
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';
const WITHOUT_TEAM = { kind: 'no_game_scheduled', reason: 'player_without_team' };

async function teamOf(db: Database, ref: string): Promise<number> {
  const [row] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  if (row === undefined) {
    throw new Error(`the league has no team ${ref}`);
  }
  return row.id;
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

describe('the next game of many players', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let database: TestDatabase;
  let db: Database;
  let restoreClock: () => void;

  beforeAll(async () => {
    restoreClock = installFakeClock(fixedClock(NOW));
    database = await createTestDatabase();
    ({ db } = database);
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: await teamOf(db, '1') } });
    await insertPlayer(db, { source: 'p04', overrides: { currentTeamId: await teamOf(db, '5') } });
    await insertPlayer(db, { source: 'p09' });
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    restoreClock();
    await database.close();
  });

  it('[STA-26] [JOU-28] gives each player the next game that his own read gives, and a player that is not followed none', async () => {
    const one = await nextGame(db, P01, NOW);
    const four = await nextGame(db, P04, NOW);

    const result = await withNextGame(
      db,
      [{ id: P09 }, { id: P01, displayName: 'Ansel Varga' }, { id: UNKNOWN_PLAYER }, { id: P04 }],
      NOW,
    );

    expect(one).toMatchObject({ ok: true, value: { kind: 'game', gameDayOn: '2026-11-10' } });
    expect(four).toMatchObject({ ok: true, value: { kind: 'game' } });
    expect(result).toStrictEqual({
      ok: true,
      value: [
        { id: P09, nextGame: WITHOUT_TEAM },
        { id: P01, displayName: 'Ansel Varga', nextGame: one.ok && one.value },
        { id: UNKNOWN_PLAYER, nextGame: WITHOUT_TEAM },
        { id: P04, nextGame: four.ok && four.value },
      ],
    });
  });

  it('[STA-26] [CL-STA-21] gives between two seasons the first game to play of the next season, as his own read does', async () => {
    const one = await nextGame(db, P01, BETWEEN_SEASONS);
    const four = await nextGame(db, P04, BETWEEN_SEASONS);

    const result = await withNextGame(db, [{ id: P01 }, { id: P04 }, { id: P09 }], BETWEEN_SEASONS);

    expect(one).toMatchObject({
      ok: true,
      value: { kind: 'game', gameDayOn: FIRST_GAME_TO_PLAY_ON },
    });
    expect(four).toMatchObject({
      ok: true,
      value: { kind: 'game', gameDayOn: FIRST_GAME_TO_PLAY_ON },
    });
    expect(result).toStrictEqual({
      ok: true,
      value: [
        { id: P01, nextGame: one.ok && one.value },
        { id: P04, nextGame: four.ok && four.value },
        { id: P09, nextGame: WITHOUT_TEAM },
      ],
    });
  });

  it('[CL-STA-28] refuses with both candidate seasons when the season of the day is not read', async () => {
    const result = await withNextGame(db, [{ id: P01 }], UNREAD_SEASON_DAY);

    expect(result).toStrictEqual({
      ok: false,
      error: { kind: 'schedule_not_read', candidates: ['2027-28', '2028-29'] },
    });
  });

  it('[JOU-28] sends as many queries for three players as for one', async () => {
    const statements = statementCounter(db);
    await withNextGame(db, [{ id: P01 }], NOW);
    const forOne = statements();

    await withNextGame(db, [{ id: P01 }, { id: P04 }, { id: P09 }], NOW);

    expect(forOne).toBeGreaterThan(0);
    expect(statements() - forOne).toBe(forOne);
  });
});
