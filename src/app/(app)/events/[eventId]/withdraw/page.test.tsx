import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { withdrawEventAction } from './actions';
import WithdrawEventPage from './page';
import { EventWithdrawal } from './withdraw-view';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
vi.mock(import('./actions'), () => ({ withdrawEventAction: vi.fn() }));
// The block reads its event on a database of its own (withdraw-block.test.tsx). Its
// stand-in answers at once, since a component that awaits cannot render in jsdom.
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./withdraw-block'), () => ({
  WithdrawBlock: ({ eventId }: Readonly<{ eventId: number }>) => (
    <EventWithdrawal
      event={{ description: `The event ${String(eventId)}`, origin: 'historical' }}
      heldCase={null}
      importDraftOf={null}
      horizon={{ length: '56 days', end: 'Fri 15 Jan 2027' }}
      lines={[]}
    />
  ),
}));

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
  passwordStatus: 'chosen',
} as const;

/** The page of the address segment `eventId`. */
const pageOf = async (eventId: string) =>
  WithdrawEventPage({
    params: Promise.resolve({ eventId }),
    searchParams: Promise.resolve({}),
  });

describe('WithdrawEventPage', () => {
  it('[DSN-28] [IHM-68] shows the block of its event, then withdraws that event and shows the result in its place', async () => {
    const user = userEvent.setup();
    vi.mocked(guardScreen).mockResolvedValue(SESSION);
    vi.mocked(withdrawEventAction).mockResolvedValue({
      status: 'withdrawn',
      outcome: { deletedCount: 0, refused: [], unreachable: [] },
      zone: 'Europe/Paris',
      playerPath: '/players/6b1f0c52-7d0e-4a53-9c1e-2f7a8b9c0d1e',
    });

    render(await pageOf('12'));

    expect(
      screen.getByRole('heading', { level: 1, name: 'Withdraw and erase this event' }),
    ).toBeVisible();
    expect(screen.getByText('The event 12')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Withdraw and erase' }));
    const first = await screen.findByRole('alertdialog');
    await user.click(within(first).getByRole('button', { name: 'Continue the withdrawal' }));
    const second = await screen.findByRole('alertdialog', { name: 'Erase this event for good?' });
    await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));

    expect(await screen.findByText('An event was withdrawn.')).toBeVisible();
    expect(screen.queryByText('The event 12')).not.toBeInTheDocument();
    // The first argument of each call: the event that the page bound to the action.
    expect(vi.mocked(withdrawEventAction).mock.calls.map(([target]) => target)).toStrictEqual([12]);
  });

  it('[CL-DSN-05] shows the one generic page for a segment that names no event, before the guard', async () => {
    await expect(pageOf('abc')).rejects.toMatchObject({ digest: NOT_FOUND });

    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[TRV-58] guards its own path, and stops at the redirect of the guard', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fevents%2F7%2Fwithdraw');
    });

    await expect(pageOf('7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fevents%2F7%2Fwithdraw;307;',
    });

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/events/7/withdraw');
  });
});
