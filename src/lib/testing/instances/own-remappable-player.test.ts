import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  followedPlayers,
  playerDirectoryEntries,
  playerDirectoryTeams,
  statsSourceMappings,
} from '@/lib/db';
import {
  confirmMapping,
  establishedMappings,
  markMappingToEstablish,
  pendingMappings,
  requestHistory,
  searchCandidates,
} from '@/lib/games';
import { err } from '@/lib/result';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownDirectoryIdentity } from './own-directory-identity';
import { ownRemappablePlayer } from './own-remappable-player';

import type { JsonValue } from '../instance-scenario';
import type { OwnRemappablePlayer } from './own-remappable-player';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// Every call to the statistics source goes to the shared fake, as on the hermetic server: its
// first covered season is 2024-25.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// The real search of the candidates, unless a test gives its refusal.
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, markMappingToEstablish: vi.fn(original.markMappingToEstablish) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const NAME_A = 'Merrit Eskdale remappable188785e9f1';
const BISON_REF_A = 'own-directory-identity-remappable188785e9f1';
const HERONS_REF_A = 'own-remappable-player-188785e9f1';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** The stored candidates of the player `playerId`, in the order that `pendingMappings` gives. */
async function candidatesOf(db: Database, playerId: string) {
  const pending = await pendingMappings(db);
  return pending.find((mapping) => mapping.playerId === playerId)?.candidates;
}

describe('ownRemappablePlayer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-76] writes a paused player and two identities of that name in 2023-24, and answers them', async () => {
    const written = await ownRemappablePlayer.write(db, A);

    expectTypeOf<OwnRemappablePlayer>().toExtend<JsonValue>();
    expect(written).toStrictEqual({
      player: { id: A_UUID, name: NAME_A, status: 'paused' },
      identities: [
        {
          sourcePlayerRef: BISON_REF_A,
          season: '2023-24',
          team: { id: AN_ID, name: 'Granite Falls Bison' },
        },
        {
          sourcePlayerRef: HERONS_REF_A,
          season: '2023-24',
          team: { id: AN_ID, name: 'Harbor City Herons' },
        },
      ],
    });
    await expect(
      db.select().from(playerDirectoryEntries).orderBy(asc(playerDirectoryEntries.id)),
    ).resolves.toStrictEqual(
      [BISON_REF_A, HERONS_REF_A].map((sourcePlayerRef) => ({
        id: AN_ID,
        statsSource: 'sportsdataverse_espn',
        season: '2023-24',
        sourcePlayerRef,
        displayName: NAME_A,
        searchNames: ['merrit eskdale remappable188785e9f1'],
        fetchedAt: new Date(AT),
      })),
    );
    await expect(
      db.select().from(playerDirectoryTeams).orderBy(asc(playerDirectoryTeams.entryId)),
    ).resolves.toStrictEqual(
      written.identities.map(({ team }) => ({
        entryId: AN_ID,
        teamId: team.id,
        firstGameOn: '2023-10-24',
        lastGameOn: '2024-04-07',
      })),
    );
    await expect(
      db
        .select({
          id: followedPlayers.id,
          name: followedPlayers.displayName,
          status: followedPlayers.status,
        })
        .from(followedPlayers),
    ).resolves.toStrictEqual([written.player]);
  });

  it('[TRV-76] [JOU-10] maps nobody: the two identities are the candidates, the Bison first, neither preselected nor followed', async () => {
    const { player, identities } = await ownRemappablePlayer.write(db, A);

    await expect(establishedMappings(db)).resolves.toStrictEqual(new Map());
    await expect(db.select().from(statsSourceMappings)).resolves.toMatchObject([
      { playerId: player.id, status: 'to_establish', sourcePlayerRef: null, establishedAt: null },
    ]);
    await expect(candidatesOf(db, player.id)).resolves.toStrictEqual(
      identities.map(({ sourcePlayerRef, team }) => ({
        sourcePlayerRef,
        displayName: NAME_A,
        currentTeamId: team.id,
        teamIds: [team.id],
        firstSeason: '2023-24',
        lastSeason: '2023-24',
        isPreselected: false,
        followedAs: null,
      })),
    );
  });

  it('[TRV-76] writes two instances side by side, each player with the two identities of its own key alone', async () => {
    const mine = await ownRemappablePlayer.write(db, A);
    const theirs = await ownRemappablePlayer.write(db, B);

    expect(theirs.player.id).not.toBe(mine.player.id);
    const refsOf = async (written: OwnRemappablePlayer) => {
      // A search run now sees the identities of both keys.
      const found = await searchCandidates(db, [written.player.name]);
      const stored = await candidatesOf(db, written.player.id);
      return [found, stored].map((list) => list?.map(({ sourcePlayerRef }) => sourcePlayerRef));
    };
    await expect(refsOf(mine)).resolves.toStrictEqual([
      [BISON_REF_A, HERONS_REF_A],
      [BISON_REF_A, HERONS_REF_A],
    ]);
    const theirRefs = [
      'own-directory-identity-remappabled97933a0b4',
      'own-remappable-player-d97933a0b4',
    ];
    await expect(refsOf(theirs)).resolves.toStrictEqual([theirRefs, theirRefs]);
  });

  it('[TRV-76] stands beside the identity that nobody follows of the same key, which its own name still finds alone', async () => {
    const { identity } = await ownDirectoryIdentity.write(db, A);

    const { player } = await ownRemappablePlayer.write(db, A);

    await expect(searchCandidates(db, [identity.name])).resolves.toMatchObject([
      { sourcePlayerRef: identity.sourcePlayerRef },
    ]);
    await expect(candidatesOf(db, player.id)).resolves.toMatchObject([
      { sourcePlayerRef: BISON_REF_A },
      { sourcePlayerRef: HERONS_REF_A },
    ]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownRemappablePlayer.exists(db, A)).resolves.toBe(false);

    await ownRemappablePlayer.write(db, A);

    await expect(ownRemappablePlayer.exists(db, A)).resolves.toBe(true);
    await expect(ownRemappablePlayer.exists(db, B)).resolves.toBe(false);
  });

  it('throws, naming the refusal, when the search of the candidates is refused, and writes nothing that lasts', async () => {
    vi.mocked(markMappingToEstablish).mockResolvedValueOnce(err({ kind: 'mapping_established' }));

    await expect(db.transaction(async (tx) => ownRemappablePlayer.write(tx, A))).rejects.toThrow(
      'The candidates were refused: mapping_established',
    );

    await expect(ownRemappablePlayer.exists(db, A)).resolves.toBe(false);
  });

  it('[TRV-76] [JOU-12] leaves nothing to fetch once a journey confirms the second identity', async () => {
    const { player, identities } = await ownRemappablePlayer.write(db, A);

    await expect(
      db.transaction(async (tx) =>
        confirmMapping(tx, {
          playerId: player.id,
          sourcePlayerRef: identities[1].sourcePlayerRef,
        }),
      ),
    ).resolves.toStrictEqual({ ok: true, value: { formerLinesDeleted: 0 } });

    await expect(
      requestHistory(db, { playerId: player.id, pendingCaseDays: [] }),
    ).resolves.toStrictEqual({ ok: true, value: [] });
    await expect(db.select().from(fetchQueueItems)).resolves.toStrictEqual([]);
  });
});
