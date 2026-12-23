import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import EventsToReviewPage from './page';
import { ReviewList } from './review-list';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
// The list is a Server Component of its own, which its test renders on a database.
vi.mock(import('./review-list'), () => ({ ReviewList: vi.fn<typeof ReviewList>() }));

const TYPE_ID = 'media-storm';

/** The page's props for the media storm, as Next.js passes them. */
const PROPS: PageProps<'/types/[typeId]/review-events'> = {
  params: Promise.resolve({ typeId: TYPE_ID }),
  searchParams: Promise.resolve({}),
};

describe('EventsToReviewPage', () => {
  it('[TAX-25] [TAX-29] guards its own path, then shows the events to review of the type under its heading', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });

    render(await EventsToReviewPage(PROPS));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/types/media-storm/review-events');
    expect(screen.getByRole('heading', { level: 1, name: 'Events to review' })).toBeInTheDocument();
    expect(vi.mocked(ReviewList).mock.calls[0]?.[0]).toStrictEqual({ typeId: TYPE_ID });
  });

  it('stops at the redirect of the guard', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Ftypes%2Fmedia-storm%2Freview-events');
    });

    await expect(EventsToReviewPage(PROPS)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Ftypes%2Fmedia-storm%2Freview-events;307;',
    });
    expect(ReviewList).not.toHaveBeenCalled();
  });
});
