import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { ArticleReferences } from './article-references';

import type { ArticleWithSightings } from '@/lib/collection';
import type { ArticleFate } from '@/lib/detection';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
// 9 November 2026, 09:00 and 11:30 UTC: 10:00 and 12:30 in Paris.
const RETAINED = Date.UTC(2026, 10, 9, 9, 0);
const COLLECTED = Date.UTC(2026, 10, 9, 11, 30);
const LINK = 'https://news.example.test/stories/harbor-city-guard';

const FATE: ArticleFate = {
  articleId: 14,
  title: 'Harbor City guard covered by three outlets',
  outletName: 'Harbor Ledger',
  link: LINK,
  retainedPublishedAt: toEpochMs(RETAINED),
  processingStatus: 'attached',
  notRelevantReasons: [],
  players: [],
  results: [],
  attachedEventIds: [31, 7],
};
const STORED: ArticleWithSightings = {
  id: 14,
  title: FATE.title,
  outletName: FATE.outletName,
  link: LINK,
  retainedPublishedAt: new Date(RETAINED),
  retainedPublishedAtPrecision: 'approximate',
  firstCollectedAt: new Date(COLLECTED),
  language: 'en',
  excerpt: null,
  processingStatus: 'attached',
  notRelevantReasons: [],
  retentionClockStartedAt: null,
  firstPressSourceId: 1,
  firstTaskRunId: null,
  rowVersion: 1,
  sightings: [],
};

type Fact = readonly [string | null, string | null];

/** Every term of the screen with its value, in order: the five references, then the fate. */
function factsOf(): readonly Fact[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index): Fact => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

// The number of references that the first card holds, which the fate card follows.
const REFERENCE_COUNT = 5;

describe('ArticleReferences', () => {
  it('[DET-54] shows the title, the outlet, the link, the retained instant with the precision of its date and the first collection, in the owner’s zone', async () => {
    const { container } = render(<ArticleReferences fate={FATE} stored={STORED} zone={PARIS} />);

    expect(factsOf().slice(0, REFERENCE_COUNT)).toStrictEqual([
      ['Title', 'Harbor City guard covered by three outlets'],
      ['Outlet', 'Harbor Ledger'],
      ['Link', LINK],
      ['Published', 'Mon 9 Nov 2026, 10:00 (Approximate)'],
      ['First collected', 'Mon 9 Nov 2026, 12:30'],
    ]);
    expect(screen.getByRole('link', { name: LINK })).toHaveAttribute('href', LINK);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-14] writes the date and the time of both instants in another zone when the owner has set one', () => {
    // 10 November 2026, 03:30 and 04:45 UTC: still 9 November in New York.
    const published = Date.UTC(2026, 10, 10, 3, 30);
    render(
      <ArticleReferences
        fate={{ ...FATE, retainedPublishedAt: toEpochMs(published) }}
        stored={{
          ...STORED,
          retainedPublishedAt: new Date(published),
          firstCollectedAt: new Date(Date.UTC(2026, 10, 10, 4, 45)),
        }}
        zone="America/New_York"
      />,
    );

    expect(factsOf().slice(3, REFERENCE_COUNT)).toStrictEqual([
      ['Published', 'Mon 9 Nov 2026, 22:30 (Approximate)'],
      ['First collected', 'Mon 9 Nov 2026, 23:45'],
    ]);
  });

  it.each([
    ['exact', 'Mon 9 Nov 2026, 10:00 (Exact)'],
    ['approximate', 'Mon 9 Nov 2026, 10:00 (Approximate)'],
    ['none', 'No date'],
  ] as const)(
    '[COL-19] [COL-21] writes the %s precision of the retained date as "%s", and no time at all for an article without a date',
    (precision, shown) => {
      render(
        <ArticleReferences
          fate={FATE}
          stored={{ ...STORED, retainedPublishedAtPrecision: precision }}
          zone={PARIS}
        />,
      );

      expect(factsOf().slice(3, REFERENCE_COUNT)).toStrictEqual([
        ['Published', shown],
        ['First collected', 'Mon 9 Nov 2026, 12:30'],
      ]);
    },
  );

  it('[DET-54] shows the status of the article and links each event it is attached to, in the order given', async () => {
    const { container } = render(<ArticleReferences fate={FATE} stored={STORED} zone={PARIS} />);

    expect(factsOf().slice(REFERENCE_COUNT)).toStrictEqual([
      ['Status', 'Attached'],
      ['Attached events', 'Open event 31Open event 7'],
    ]);
    const links = screen.getAllByRole('link').slice(1);
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['Open event 31', '/events/31'],
      ['Open event 7', '/events/7'],
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] opens the definition of the event on the label of the attached events', () => {
    render(<ArticleReferences fate={FATE} stored={STORED} zone={PARIS} />);

    const button = screen.getByRole('button', { name: 'Attached events' });
    expect(button).toHaveTextContent('Attached events');
    expect(
      screen.getByText(
        'A public, dated fact about a followed player that may touch his ego, filed under one event type and dated by the moment it became public.',
      ),
    ).toBeInTheDocument();
  });

  it('[DET-54] [IHM-56] says that an article attached to no event is attached to none, and lists the reasons of one that is not relevant', async () => {
    const { container } = render(
      <ArticleReferences
        fate={{
          ...FATE,
          processingStatus: 'not_relevant',
          notRelevantReasons: ['below_threshold', 'old_fact'],
          attachedEventIds: [],
        }}
        stored={STORED}
        zone={PARIS}
      />,
    );

    expect(factsOf().slice(REFERENCE_COUNT)).toStrictEqual([
      ['Status', 'Not relevant'],
      ['Attached events', 'No event is attached to this article.'],
      ['Reasons it is not relevant', 'Below thresholdOld fact'],
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] shows no reason for an article that is not marked not relevant', () => {
    render(<ArticleReferences fate={FATE} stored={STORED} zone={PARIS} />);

    expect(screen.queryByText('Reasons it is not relevant')).not.toBeInTheDocument();
  });
});
