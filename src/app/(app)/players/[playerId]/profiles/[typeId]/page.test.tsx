import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import ProfileDetailPage from './page';
import { ProfileSummary } from './profile-summary';
import { profileZoneStatement } from './queries';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
// The summary and the zone statement prove themselves in their own tests.
vi.mock(import('./profile-summary'), () => ({
  ProfileSummary: vi.fn(() => <p>The summary of the profile</p>),
  ProfileSummaryView: vi.fn(),
}));
vi.mock(import('./queries'), () => ({
  profileScreen: vi.fn(),
  profileZoneStatement: vi.fn(),
  screenContext: vi.fn(),
}));

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const PATH = `/players/${PLAYER_ID}/profiles/media-storm`;

/** The page's props for the profile of the media storm. */
const propsOf = (): PageProps<'/players/[playerId]/profiles/[typeId]'> => ({
  params: Promise.resolve({ playerId: PLAYER_ID, typeId: 'media-storm' }),
  searchParams: Promise.resolve({}),
});

describe('ProfileDetailPage', () => {
  it('[IHM-24] [CL-IHM-04] guards its address first, then states the zone of its dates and shows the summary of the profile', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });
    vi.mocked(profileZoneStatement).mockResolvedValue('Times in Paris time');

    render(await ProfileDetailPage(propsOf()));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(PATH);
    expect(vi.mocked(guardScreen).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(profileZoneStatement).mock.invocationCallOrder[0] ?? 0,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
    expect(
      ['Times in Paris time', 'The summary of the profile'].map(
        (text) => screen.queryAllByText(text).length,
      ),
    ).toStrictEqual([1, 1]);
    expect(vi.mocked(ProfileSummary).mock.calls[0]?.[0]).toStrictEqual({
      playerId: PLAYER_ID,
      typeId: 'media-storm',
    });
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect(`/log-in?next=${encodeURIComponent(PATH)}`);
    });

    await expect(ProfileDetailPage(propsOf())).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/log-in?next=${encodeURIComponent(PATH)};307;`,
    });
    expect(profileZoneStatement).not.toHaveBeenCalled();
    expect(ProfileSummary).not.toHaveBeenCalled();
  });
});
