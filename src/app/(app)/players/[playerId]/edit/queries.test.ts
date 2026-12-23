import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, getDb, playerNameVariants } from '@/lib/db';
import { teams } from '@/lib/games';
import { DATABASE_TEST_TIMEOUT_MS, insertLeagueSeason, insertPlayer } from '@/lib/testing';

import { identityToEdit } from './queries';

import type { Database } from '@/lib/db';

// The database that the screen reads: each test's own.
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
}));

const SEASON = '2026-27';

/** A database of the test's own, which `getDb()` gives. */
async function database(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  vi.mocked(getDb).mockResolvedValue({ ok: true, db: created.db });
  return created.db;
}

describe('identityToEdit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-12] [CL-JOU-20] gives his name, variants, birthday, team and version, and "Without team" then the current teams', async () => {
    const db = await database();
    await insertLeagueSeason(db, SEASON);
    const [team] = await teams(db);
    const player = await insertPlayer(db, {
      source: 'p01',
      overrides: { currentTeamId: team?.teamId ?? null, rowVersion: 4 },
    });
    await db.insert(playerNameVariants).values([
      {
        playerId: player.id,
        kind: 'nickname',
        text: 'The Anchor',
        normalizedText: 'the anchor',
        isAmbiguous: true,
      },
      {
        playerId: player.id,
        kind: 'spelling',
        text: 'Varga',
        normalizedText: 'varga',
        isAmbiguous: false,
      },
    ]);

    const identity = await identityToEdit(player.id);

    const currentTeams = await teams(db);
    expect(identity).toStrictEqual({
      playerId: player.id,
      displayName: 'Ansel Varga',
      variants: [
        { kind: 'nickname', text: 'The Anchor', isAmbiguous: true },
        { kind: 'spelling', text: 'Varga', isAmbiguous: false },
      ],
      shown: { version: 4, birthday: { month: 10, day: 26 }, teamId: team?.teamId },
      playerPage: `/players/${player.id}`,
      teams: [
        { value: '', label: 'Without team' },
        ...currentTeams.map(({ teamId, location, name }) => ({
          value: String(teamId),
          label: `${location} ${name}`,
        })),
      ],
    });
    expect(currentTeams.length).toBeGreaterThan(1);
  });

  it('[CL-IHM-19] gives nothing for a player who is not followed, or an identifier that names none', async () => {
    await database();

    await expect(identityToEdit('0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff')).resolves.toBeNull();
    await expect(identityToEdit('not-a-player')).resolves.toBeNull();
  });

  it('fails the screen of a server without a database', async () => {
    vi.mocked(getDb).mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(identityToEdit('not-a-player')).rejects.toThrow(
      'The server cannot read the player: database-not-configured.',
    );
  });
});
