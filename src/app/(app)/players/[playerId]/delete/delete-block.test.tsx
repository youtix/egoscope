import { render, screen } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import { get, reactivate, withdraw } from '@/lib/players';
import { applySeed, DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { previewPlayerDeletion } from '@/lib/withdrawal';

import { DeleteBlock } from './delete-block';
import { DeleteView } from './delete-view';

import type { Database, getDb } from '@/lib/db';
import type * as Withdrawal from '@/lib/withdrawal';

// The database that `getDb()` gives the block, each test serving one of its own, and the
// server's log.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), () => ({ logger: harness.logger }));
// The real preview, to whose answer one test adds the lines of Lot 2.
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, previewPlayerDeletion: vi.fn(original.previewPlayerDeletion) };
});

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const INSTANCE = 'own-player-to-delete';
const KEY = '7e25d1a0f4';
const NOBODY = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';
const writtenSchema = z.object({ player: z.object({ id: z.string() }) });

/** The paused player of an instance of `own-player-to-delete`, in a database that the block reads. */
async function pausedPlayer(): Promise<Readonly<{ db: Database; playerId: string }>> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const seed = await applySeed(database.db, { scenarios: [INSTANCE], instance: KEY });
  const written = writtenSchema.parse(seed.ok ? seed.value.written[INSTANCE] : seed.error);
  return { db: database.db, playerId: written.player.id };
}

/** Makes `change` of the status of the player `playerId`. */
async function changeStatus(
  db: Database,
  playerId: string,
  change: typeof withdraw | typeof reactivate,
): Promise<void> {
  const player = await get(db, playerId);
  const expectedVersion = player?.rowVersion ?? 0;
  await expect(
    db.transaction(async (tx) => change(tx, playerId, { expectedVersion })),
  ).resolves.toMatchObject({ ok: true });
}

/** Shows the block of the player `playerId`, inside the view that the page gives it. */
async function show(playerId: string): Promise<void> {
  const block = await DeleteBlock({ playerId });
  render(
    <DeleteView
      action={vi.fn()}
      addresses={{ player: `/players/${playerId}`, players: '/players' }}
    >
      {block}
    </DeleteView>,
  );
}

describe('DeleteBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-24] [CL-JOU-06] shows the withdrawn player, their 2 events, 2 cases and 2 requests, the limits with the horizon of 56 days, and the button that asks', async () => {
    const { db, playerId } = await pausedPlayer();
    await changeStatus(db, playerId, withdraw);

    await show(playerId);

    expect(screen.getAllByRole('definition').map((item) => item.textContent)).toStrictEqual([
      `Corwin Tallis ${KEY}`,
      '2 events',
      '2 cases',
      '2 requests',
    ]);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Backups keep his data until they rotate out, at most 56 days. A restore made before then deletes him again, except a restore into a new database without the old one.',
      'Exports you already downloaded keep his data; deleting them is up to you.',
      'The deletion cannot be undone. The count of withdrawn events, which names nobody, grows by the number of his events.',
    ]);
    expect(screen.getByRole('button', { name: 'Delete player data' })).toBeEnabled();
  });

  it('[JOU-24] [DSN-27] [DSN-28] shows the lines that the preview gives', async () => {
    const { db, playerId } = await pausedPlayer();
    await changeStatus(db, playerId, withdraw);
    const original = await vi.importActual<typeof Withdrawal>('@/lib/withdrawal');
    vi.mocked(previewPlayerDeletion).mockImplementationOnce(async (database, id) => {
      const preview = await original.previewPlayerDeletion(database, id);
      if (!preview.ok) {
        return preview;
      }
      return {
        ok: true,
        value: {
          ...preview.value,
          lines: [
            ...preview.value.lines,
            { kind: 'messages', sentCount: 2 },
            { kind: 'alertSheets', erasedCount: 1, keptCount: 0 },
            { kind: 'articles', erasedCount: 0, keptCount: 5 },
          ],
        },
      };
    });

    await show(playerId);

    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
      '2 messages already sent mention this player.',
    );
    expect(
      screen.getByText('1 sheet erased whole, with its entry in the alert history.'),
    ).toBeVisible();
    expect(screen.getByText('5 articles kept for another event.')).toBeVisible();
  });

  it.each([
    { status: 'Active', changes: [reactivate] },
    { status: 'Paused', changes: [] },
  ])(
    '[CA-JOU-15] refuses a player whose status is $status, asks to withdraw them first, and offers no button that deletes',
    async ({ status, changes }) => {
      const { db, playerId } = await pausedPlayer();
      for (const change of changes) {
        await changeStatus(db, playerId, change);
      }

      await show(playerId);

      expect(
        screen.getByText(
          `This player's status is ${status}. Withdraw him first: only the data of a withdrawn player can be deleted.`,
        ),
      ).toBeVisible();
      expect(screen.getByRole('link', { name: "Go to the player's page" })).toHaveAttribute(
        'href',
        `/players/${playerId}`,
      );
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    },
  );

  it.each([NOBODY, 'corwin-tallis'])(
    '[CL-IHM-19] shows the one generic page for "%s", which names no player',
    async (playerId) => {
      await pausedPlayer();

      await expect(DeleteBlock({ playerId })).rejects.toMatchObject({ digest: NOT_FOUND });
    },
  );

  it('[JOU-24] says that the player could not be read without a database, offers no confirmation, and logs why', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await show(NOBODY);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The app cannot read this player right now: try again in a few minutes.',
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(harness.logger.error).toHaveBeenCalledExactlyOnceWith(
      "The deletion of a player's data could not be previewed.",
      { cause: 'database-not-configured' },
    );
  });
});
