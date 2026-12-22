import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { CollectionJournal } from './collection-journal';

import type { FilterValues } from './address';
import type { JournalScreen } from './queries';
import type { CollectionRun } from '@/lib/collection';

const NO_FILTER: FilterValues = { source: '', origin: '', from: '', to: '' };
// Thursday 5 November 2026, 22:00 in Paris.
const STARTED_AT = toEpochMs(Date.UTC(2026, 10, 5, 21));
const RUN: CollectionRun = {
  taskRunId: 41,
  origin: 'scheduled',
  withCatchUp: false,
  catchUp: [],
  startedAt: STARTED_AT,
  finishedAt: STARTED_AT,
  result: 'succeeded',
  reads: [],
  totals: {
    itemsRead: 0,
    newArticles: 0,
    duplicates: 0,
    tooOld: 0,
    incomplete: 0,
    unsupportedLanguage: 0,
    dateAnomalies: 0,
  },
  gaps: [],
  incidents: [],
};

/** The journal of `entries` for an address of `values` at `page`, with `overrides`. */
function journal(
  values: FilterValues,
  page: number,
  overrides: Partial<JournalScreen> = {},
): JournalScreen {
  return {
    zone: 'Europe/Paris',
    sources: [{ id: 8, outletName: 'Granite Ridge Gazette' }],
    address: {
      values,
      sourceId: null,
      origin: null,
      period: { from: null, to: null },
      page,
      errors: {},
    },
    entries: [],
    hasNextPage: false,
    ...overrides,
  };
}

describe('CollectionJournal', () => {
  it('[COL-49] [CL-COL-07] offers every source, both origins and the catch-up mark, and the days of a period in the owner’s zone', () => {
    render(<CollectionJournal screen={journal(NO_FILTER, 1)} />);

    expect(
      within(screen.getByRole('combobox', { name: 'Source' }))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['All sources', 'Granite Ridge Gazette']);
    expect(
      within(screen.getByRole('combobox', { name: 'Origin' }))
        .getAllByRole('option')
        .map((option) => [option.getAttribute('value'), option.textContent]),
    ).toStrictEqual([
      ['', 'All origins'],
      ['scheduled', 'Scheduled'],
      ['on_demand', 'On demand'],
      ['with_catch_up', 'With catch-up'],
    ]);
    expect(screen.getByText('Days in Paris time')).toBeVisible();
  });

  it('[IHM-56] offers to clear the filters, and says that no run matches them, as soon as one value or a later page narrows the journal', () => {
    const narrowed = [
      { ...NO_FILTER, source: '8' },
      { ...NO_FILTER, origin: 'on_demand' },
      { ...NO_FILTER, from: '2026-11-02' },
      { ...NO_FILTER, to: '2026-11-08' },
    ].map((values) => journal(values, 1));

    const shown = [...narrowed, journal(NO_FILTER, 2), journal(NO_FILTER, 1)].map((screened) => {
      const { unmount } = render(<CollectionJournal screen={screened} />);
      const answer = [
        screen.queryAllByRole('link', { name: 'Clear the filters' }).length,
        screen.getByText(/^No (run matches|collection has run)/u).textContent,
      ];
      unmount();
      return answer;
    });

    const matches =
      'No run matches these filters. Choose another source, origin or period, or clear the filters.';
    expect(shown).toStrictEqual([
      [1, matches],
      [1, matches],
      [1, matches],
      [1, matches],
      [1, matches],
      [
        0,
        'No collection has run yet. The journal fills at the next scheduled collection, or when you collect now.',
      ],
    ]);
  });

  it('[IHM-18] offers the next slice from the first, and no move when the journal fits in one', () => {
    const { unmount } = render(
      <CollectionJournal
        screen={journal({ ...NO_FILTER, source: '8' }, 1, { entries: [RUN], hasNextPage: true })}
      />,
    );
    const pages = screen.getByRole('navigation', { name: 'Pages of the runs' });
    expect(
      within(pages)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toStrictEqual(['/collection/runs?source=8&origin=&from=&to=&page=2']);
    expect(within(pages).getByText('Page 1')).toBeVisible();
    unmount();

    render(<CollectionJournal screen={journal(NO_FILTER, 1, { entries: [RUN] })} />);

    expect(screen.queryByRole('navigation', { name: 'Pages of the runs' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Run of Thu 5 Nov 2026, 22:00' })).toBeVisible();
  });
});
