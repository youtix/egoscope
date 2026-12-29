import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';
import { definition } from '@/lib/wording';

import GeneralTrendPage from './page';
import { trendZoneStatement } from './queries';
import { TrendCases } from './trend-cases';
import { TrendSummary } from './trend-summary';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
// The summary, the cases block and the zone statement prove themselves in their own tests.
vi.mock(import('./trend-summary'), () => ({
  TrendSummary: vi.fn<typeof TrendSummary>(),
  TrendSummaryView: vi.fn(),
}));
vi.mock(import('./trend-cases'), () => ({ TrendCases: vi.fn<typeof TrendCases>() }));
vi.mock(import('./queries'), () => ({
  namesOfPlayers: vi.fn(),
  screenContext: vi.fn(),
  trendScreen: vi.fn(),
  trendZoneStatement: vi.fn(),
}));

const PATH = '/types/media-storm/trend';
// The address parameters of the page, which the cases block reads.
const SEARCH_PARAMS = Promise.resolve({ origin: 'tracked' });

/** The page's props for the trend of the media storm. */
const propsOf = (): PageProps<'/types/[typeId]/trend'> => ({
  params: Promise.resolve({ typeId: 'media-storm' }),
  searchParams: SEARCH_PARAMS,
});

/** A guard that lets the owner through, and the statement of the zone of the dates. */
function signedIn(): void {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
  vi.mocked(trendZoneStatement).mockResolvedValue('Times in Paris time');
}

describe('GeneralTrendPage', () => {
  it('[SEN-30] [CL-IHM-04] guards its address first, then states the zone of its dates', async () => {
    signedIn();

    render(await GeneralTrendPage(propsOf()));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(PATH);
    expect(vi.mocked(guardScreen).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(trendZoneStatement).mock.invocationCallOrder[0] ?? 0,
    );
    expect(screen.getByText('Times in Paris time')).toBeVisible();
  });

  it('[IHM-15] opens the definition of a general trend from its title', async () => {
    signedIn();

    render(await GeneralTrendPage(propsOf()));

    const title = screen.getByRole('heading', { level: 1 });
    expect(within(title).getByRole('button', { name: 'General trend' })).toBeVisible();
    expect(within(title).getByText(definition('generalTrend').text)).toBeInTheDocument();
  });

  it('[SEN-28] [IHM-46] shows the summary, then the cases of the trend with the address parameters', async () => {
    signedIn();

    render(await GeneralTrendPage(propsOf()));

    expect(vi.mocked(TrendSummary).mock.calls[0]?.[0]).toStrictEqual({ typeId: 'media-storm' });
    const cases = vi.mocked(TrendCases).mock.calls[0]?.[0];
    expect(cases).toStrictEqual({ typeId: 'media-storm', searchParams: SEARCH_PARAMS });
    expect(cases?.searchParams).toBe(SEARCH_PARAMS);
    expect(vi.mocked(TrendSummary).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(TrendCases).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect(`/log-in?next=${encodeURIComponent(PATH)}`);
    });

    await expect(GeneralTrendPage(propsOf())).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/log-in?next=${encodeURIComponent(PATH)};307;`,
    });
    expect(trendZoneStatement).not.toHaveBeenCalled();
    expect(TrendSummary).not.toHaveBeenCalled();
    expect(TrendCases).not.toHaveBeenCalled();
  });
});
