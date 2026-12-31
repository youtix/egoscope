import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { deletePlayerDataAction } from './actions';
import { PlayerDeletion } from './delete-view';
import DeletePlayerDataPage from './page';

import type { PlayerDeletionState } from './schema';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
vi.mock(import('./actions'), () => ({ deletePlayerDataAction: vi.fn() }));
// The block reads its player on a database of its own (delete-block.test.tsx). Its
// stand-in answers at once, since a component that awaits cannot render in jsdom.
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./delete-block'), () => ({
  DeleteBlock: ({ playerId }: Readonly<{ playerId: string }>) => (
    <PlayerDeletion
      name={`The player ${playerId}`}
      version={7}
      counts={{ events: 2, cases: 2, requests: 2 }}
      horizon="56 days"
      lines={[]}
    />
  ),
}));

const PLAYER = '6b1f0c52-7d0e-4a53-9c1e-2f7a8b9c0d1e';
const VERSION = 7;
const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
  passwordStatus: 'chosen',
} as const;

/** The page of the player `PLAYER`. */
const page = async () =>
  DeletePlayerDataPage({
    params: Promise.resolve({ playerId: PLAYER }),
    searchParams: Promise.resolve({}),
  });

/** Shows the page, whose action answers `state`, then agrees to both questions. */
async function confirmTwice(state: PlayerDeletionState): Promise<void> {
  const user = userEvent.setup();
  vi.mocked(guardScreen).mockResolvedValue(SESSION);
  vi.mocked(deletePlayerDataAction).mockResolvedValue(state);
  render(await page());
  expect(screen.getByRole('heading', { level: 1, name: 'Delete player data' })).toBeVisible();
  expect(screen.getByText(`The player ${PLAYER}`)).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Delete player data' }));
  const first = await screen.findByRole('alertdialog', { name: "Delete this player's data?" });
  await user.click(within(first).getByRole('button', { name: 'Continue the deletion' }));
  const second = await screen.findByRole('alertdialog', { name: 'Delete his data for good?' });
  expect(deletePlayerDataAction).not.toHaveBeenCalled();
  await user.click(within(second).getByRole('button', { name: 'Delete the data for good' }));
}

describe('DeletePlayerDataPage', () => {
  it('[JOU-24] shows the block of its player, then deletes the data of that player after both questions and shows the result in its place', async () => {
    await confirmTwice({
      status: 'deleted',
      outcome: { deletedCount: 0, refused: [], unreachable: [] },
      zone: 'Europe/Paris',
    });

    expect(await screen.findByText("The player's data were deleted.")).toBeVisible();
    expect(screen.queryByText(`The player ${PLAYER}`)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the player list' })).toHaveAttribute(
      'href',
      '/players',
    );
    expect(deletePlayerDataAction).toHaveBeenCalledExactlyOnceWith(PLAYER, VERSION);
  });

  it('[CA-JOU-15] leads to the page of its player when the action refuses them', async () => {
    await confirmTwice({ status: 'not_withdrawn', playerStatus: 'active' });

    expect(await screen.findByRole('link', { name: "Go to the player's page" })).toHaveAttribute(
      'href',
      `/players/${PLAYER}`,
    );
  });

  it('[TRV-58] guards its own path, and stops at the redirect of the guard', async () => {
    const login = `/log-in?next=%2Fplayers%2F${PLAYER}%2Fdelete`;
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect(login);
    });

    await expect(page()).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;${login};307;` });

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/players/${PLAYER}/delete`);
  });
});
