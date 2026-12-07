import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  followedPlayers,
  journalEntries,
  playerStatusChanges,
  statsSourceMappings,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import league from '@data/fixtures/stats-source/world/scenario.json';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { insertPlayer, insertUnmappedPlayer, leaguePlayerId } from './players';

import type { LeaguePlayer } from './players';
import type { Database } from '@/lib/db';

const ADDED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// An identifier that the database generates, whatever its value.
const A_UUID: unknown = expect.any(String);
// Every player of the invented league, by his source identifier.
const SOURCES = [
  'p01',
  'p02',
  'p03',
  'p04',
  'p05',
  'p06',
  'p07',
  'p08',
  'p09',
  'p10',
] as const satisfies readonly LeaguePlayer[];

describe('insertPlayer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(ADDED_AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('follows the first invented player by default, with his birthday and his mapping to the source established', async () => {
    const player = await insertPlayer(db);

    expect(player).toMatchObject({
      id: leaguePlayerId('p01'),
      displayName: 'Ansel Varga',
      displayNameNormalized: 'ansel varga',
      currentTeamId: null,
      status: 'active',
      birthdayMonth: 10,
      birthdayDay: 26,
      birthdayOrigin: 'stats_source',
      addedAt: new Date(ADDED_AT),
    });
    await expect(db.select().from(statsSourceMappings)).resolves.toMatchObject([
      {
        playerId: player.id,
        statsSource: 'sportsdataverse_espn',
        status: 'established',
        sourcePlayerRef: 'p01',
        establishedAt: new Date(ADDED_AT),
      },
    ]);
  });

  it('follows every invented player of the league under a distinct identifier, by his name as the source gives it', async () => {
    for (const source of SOURCES) {
      await insertPlayer(db, { source });
    }

    const players = await db
      .select({ id: followedPlayers.id, name: followedPlayers.displayName })
      .from(followedPlayers)
      .orderBy(followedPlayers.id);
    expect(SOURCES).toStrictEqual(league.players.map(({ id }) => id));
    expect(players).toStrictEqual(
      SOURCES.map((source, index) => ({
        id: leaguePlayerId(source),
        name: league.players[index]?.name,
      })),
    );
    expect(new Set(players.map(({ id }) => id)).size).toBe(SOURCES.length);
  });

  it('writes no birthday for the rookie whom the source gives none', async () => {
    await expect(insertPlayer(db, { source: 'p07' })).resolves.toMatchObject({
      displayName: 'Rafe Lindqvist',
      birthdayMonth: null,
      birthdayDay: null,
      birthdayOrigin: null,
    });
  });

  it('writes the columns that it is given in place of its own', async () => {
    await expect(
      insertPlayer(db, { source: 'p05', overrides: { status: 'paused', birthdayOrigin: 'owner' } }),
    ).resolves.toMatchObject({
      displayName: 'Ilias Brenner',
      status: 'paused',
      birthdayOrigin: 'owner',
    });
  });

  it('[CL-JOU-13] normalizes the name that it is given in place of his', async () => {
    await expect(
      insertPlayer(db, { source: 'p05', overrides: { displayName: '  Ilías   BRENNER ' } }),
    ).resolves.toMatchObject({
      displayName: '  Ilías   BRENNER ',
      displayNameNormalized: 'ilías brenner',
    });
  });

  it('leaves a player already followed as he is, so that scenarios combine', async () => {
    const first = await insertPlayer(db, { source: 'p05' });

    await expect(
      insertPlayer(db, { source: 'p05', overrides: { status: 'paused' } }),
    ).resolves.toStrictEqual(first);
    await expect(db.select().from(statsSourceMappings)).resolves.toHaveLength(1);
  });

  it('refuses a player that the invented league does not hold', async () => {
    // @ts-expect-error -- the league holds ten players, p01 to p10.
    await expect(insertPlayer(db, { source: 'p11' })).rejects.toThrow(
      'Expected the invented player p11, found none.',
    );
  });
});

describe('insertUnmappedPlayer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const NAME = 'Wystan Fairlow 188785e9f1';
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(ADDED_AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The rows of `playerId` beside his own: his mappings, status changes and journal entries. */
  async function rowsOf(playerId: string) {
    return {
      mappings: await db
        .select({
          statsSource: statsSourceMappings.statsSource,
          status: statsSourceMappings.status,
          sourcePlayerRef: statsSourceMappings.sourcePlayerRef,
          establishedAt: statsSourceMappings.establishedAt,
        })
        .from(statsSourceMappings)
        .where(eq(statsSourceMappings.playerId, playerId)),
      statusChanges: await db
        .select({
          playerId: playerStatusChanges.playerId,
          changedAt: playerStatusChanges.changedAt,
          fromStatus: playerStatusChanges.fromStatus,
          toStatus: playerStatusChanges.toStatus,
          reason: playerStatusChanges.reason,
        })
        .from(playerStatusChanges),
      journal: await db
        .select({
          messageKey: journalEntries.messageKey,
          playerId: journalEntries.playerId,
          occurredAt: journalEntries.occurredAt,
        })
        .from(journalEntries),
    };
  }

  // The player as the factory writes him, but for his status and row version.
  const UNMAPPED = {
    displayName: NAME,
    displayNameNormalized: 'wystan fairlow 188785e9f1',
    currentTeamId: null,
    birthdayMonth: null,
    birthdayDay: null,
    birthdayOrigin: null,
    addedAt: new Date(ADDED_AT),
    pauseSuggestionDeclinedAt: null,
    lastCalendarDerivationAt: null,
  };
  // His mapping to the source, to establish (JOU-10).
  const TO_ESTABLISH = {
    statsSource: 'sportsdataverse_espn',
    status: 'to_establish',
    sourcePlayerRef: null,
    establishedAt: null,
  };

  it('follows an active player under a random identifier, with no birthday and his mapping to establish, and nothing else', async () => {
    const player = await insertUnmappedPlayer(db, { displayName: NAME });

    expect(player).toStrictEqual({
      id: A_UUID,
      ...UNMAPPED,
      status: 'active',
      rowVersion: 1,
    });
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([player]);
    await expect(rowsOf(player.id)).resolves.toStrictEqual({
      mappings: [TO_ESTABLISH],
      statusChanges: [],
      journal: [],
    });
  });

  it('writes a paused player as the app leaves a player it paused: his second version, a dated status change and the journal entry', async () => {
    const player = await insertUnmappedPlayer(db, { displayName: NAME, status: 'paused' });

    expect(player).toStrictEqual({
      id: A_UUID,
      ...UNMAPPED,
      status: 'paused',
      rowVersion: 2,
    });
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([player]);
    await expect(rowsOf(player.id)).resolves.toStrictEqual({
      mappings: [TO_ESTABLISH],
      statusChanges: [
        {
          playerId: player.id,
          changedAt: new Date(ADDED_AT),
          fromStatus: 'active',
          toStatus: 'paused',
          reason: null,
        },
      ],
      journal: [
        { messageKey: 'player_paused', playerId: player.id, occurredAt: new Date(ADDED_AT) },
      ],
    });
  });

  it('writes a second player of the same name under another identifier, and leaves the invented players their mappings', async () => {
    const first = await insertUnmappedPlayer(db, { displayName: NAME });
    const second = await insertUnmappedPlayer(db, { displayName: NAME });
    const invented = await insertPlayer(db);

    expect(second.id).not.toBe(first.id);
    expect(second).toStrictEqual({ ...first, id: second.id });
    expect(invented.id).toBe(leaguePlayerId('p01'));
    await expect(
      db
        .select({ ref: statsSourceMappings.sourcePlayerRef })
        .from(statsSourceMappings)
        .where(eq(statsSourceMappings.playerId, invented.id)),
    ).resolves.toStrictEqual([{ ref: 'p01' }]);
  });
});
