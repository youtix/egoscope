import { render, screen } from '@testing-library/react';
import { useRouter } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, getDb } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import EditIdentityPage from './page';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it.
// The Server Action stands in for the real one, which actions.test.ts proves.
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: vi.fn(),
}));
vi.mock(import('./actions'), () => ({ saveIdentity: vi.fn() }));
// The section reads the database and proves itself in its own test: the page owns where it
// stands and the identifier that it gets.
// @ts-expect-error -- the stand-in returns an element, where the async section returns a promise of one
vi.mock(import('./mapping-section'), () => ({
  MappingSection: ({ playerId }: Readonly<{ playerId: string }>) => (
    <p>The mapping of {playerId}</p>
  ),
}));

// What `notFound()` throws, which Next.js answers with "This item no longer exists" (CL-IHM-19).
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };
const UNKNOWN_PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';

/** The page's arguments for `playerId`. */
const argsOf = (playerId: string) => ({
  params: Promise.resolve({ playerId }),
  searchParams: Promise.resolve({}),
});

/** A device with an open session, and a database of its own that the page reads. */
async function signedIn() {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 18, 9, 30)),
    passwordStatus: 'chosen',
  });
  vi.mocked(useRouter).mockReturnValue({
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    bfcacheId: 'first visit',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  vi.mocked(getDb).mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

describe('EditIdentityPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-12] checks the session, then shows the identity form of the player', async () => {
    const db = await signedIn();
    const player = await insertPlayer(db, { source: 'p01' });

    render(await EditIdentityPage(argsOf(player.id)));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/players/${player.id}/edit`);
    expect(screen.getByRole('heading', { level: 1, name: 'Edit identity' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ansel Varga');
    expect(
      ['Current team', 'Birthday'].map((name) => screen.getByRole('combobox', { name })),
    ).toStrictEqual([
      expect.objectContaining({ value: '' }),
      expect.objectContaining({ value: '10-26' }),
    ]);
    expect(screen.getByRole('button', { name: 'Save the identity' })).toBeVisible();
  });

  it('[JOU-12] [JOU-10] shows the stats-source mapping of the player below the identity form', async () => {
    const db = await signedIn();
    const player = await insertPlayer(db, { source: 'p01' });

    render(await EditIdentityPage(argsOf(player.id)));

    const save = screen.getByRole('button', { name: 'Save the identity' });
    const section = screen.getByText(`The mapping of ${player.id}`);
    expect(save.compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('[CL-IHM-19] answers not found for a player who is not followed', async () => {
    await signedIn();

    await expect(EditIdentityPage(argsOf(UNKNOWN_PLAYER))).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/players/${UNKNOWN_PLAYER}/edit`);
  });

  it('[IHM-10] reads nothing when the guard sends the device elsewhere', async () => {
    const redirected = new Error('NEXT_REDIRECT');
    vi.mocked(guardScreen).mockRejectedValue(redirected);

    await expect(EditIdentityPage(argsOf(UNKNOWN_PLAYER))).rejects.toBe(redirected);
    expect(getDb).not.toHaveBeenCalled();
  });
});
