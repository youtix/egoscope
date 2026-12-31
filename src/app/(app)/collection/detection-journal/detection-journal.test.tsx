import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { DetectionJournal } from './detection-journal';
import { readAddress } from './params';

import type { DetectionJournalScreen } from './queries';
import type { DetectionJournalEntry } from '@/lib/detection';

// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const STARTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const HOUR_MS = 3_600_000;

/** An entry of a run of the detection started `hoursBefore` hours before STARTED_AT, its articles received its identifier. */
function entry(id: number, hoursBefore = 0): DetectionJournalEntry {
  return {
    id,
    taskRunId: id,
    taskKey: 'detection',
    startedAt: toEpochMs(STARTED_AT - hoursBefore * HOUR_MS),
    counters: {
      articlesReceived: id,
      articlesNotPrefilteredIn: 0,
      articlesClassified: 0,
      articlesClassifiedWithoutFact: 0,
      articlesFailed: 0,
      articlesStillQueued: 0,
      factsAttachedToExistingEvent: 0,
      factsBelowThreshold: 0,
      factsBelowCoverageThreshold: 0,
      factsOld: 0,
      factsAlreadyReportedByBacktest: 0,
      proposalsSubmitted: 0,
      occurrencesAdded: 0,
      descriptionsReplaced: 0,
      eventsCreated: 0,
      quotaCallsUsed: 0,
      quotaCallsLeft: null,
    },
  };
}

/** The screen that the address `params` gives with `entries`, on its first and only page unless told otherwise. */
function screenOf(
  params: Readonly<Record<string, string>>,
  overrides: Partial<DetectionJournalScreen> = {},
): DetectionJournalScreen {
  return {
    zone: 'Europe/Paris',
    address: readAddress(params),
    entries: [entry(2), entry(1, 1)],
    hasNextPage: false,
    indicators: null,
    ...overrides,
  };
}

describe('DetectionJournal', () => {
  it('[DET-55] [CA-DET-33] titles the screen, names its zone once, and lists the entries newest first', () => {
    render(<DetectionJournal screen={screenOf({})} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Detection journal' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    const items = within(screen.getByRole('list', { name: 'Detection runs' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => within(item).getByText(/, started /u).textContent)).toStrictEqual([
      'Event detection, started Wed 18 Nov 2026, 01:30',
      'Event detection, started Wed 18 Nov 2026, 00:30',
    ]);
    expect(screen.getByRole('heading', { level: 3, name: 'No period chosen' })).toBeVisible();
    expect(
      screen.queryByRole('navigation', { name: 'Pages of the detection journal' }),
    ).not.toBeInTheDocument();
  });

  it('[DET-56] [IHM-49] offers the period of the owner’s days in the zone it names, as the address wrote it, with the link that clears it', () => {
    render(<DetectionJournal screen={screenOf({ from: '2026-11-17', to: '2026-11-18' })} />);

    const filter = screen.getByRole('search', { name: 'Detection runs' });
    expect(within(filter).getByRole('group', { name: 'Period' })).toBeVisible();
    expect(within(filter).getByText('Days in Paris time')).toBeVisible();
    expect(filter).toHaveFormValues({ from: '2026-11-17', to: '2026-11-18' });
    expect(within(filter).getByRole('button', { name: 'Show the runs' })).toBeVisible();
    expect(within(filter).getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/collection/detection-journal',
    );
  });

  it('[IHM-49] offers to clear a filter that holds one day alone, the first or the last', () => {
    const { unmount } = render(<DetectionJournal screen={screenOf({ from: '2026-11-17' })} />);
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
    unmount();

    render(<DetectionJournal screen={screenOf({ to: '2026-11-18' })} />);

    expect(screen.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
  });

  it('[IHM-18] offers no link to clear a filter that holds no day', () => {
    render(<DetectionJournal screen={screenOf({})} />);

    expect(screen.queryByRole('link', { name: 'Clear the filters' })).not.toBeInTheDocument();
  });

  it('[IHM-49] shows the refusal of a period, with the sentence of its field', () => {
    render(<DetectionJournal screen={screenOf({ from: '2026-11-18', to: '2026-11-17' })} />);

    expect(screen.getByText('These filters were not applied')).toBeVisible();
    expect(
      screen.getAllByText(
        'The last day is before the first day: choose the first day or a later one.',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('[IHM-56] says that detection has not run yet when no day narrows an empty list', () => {
    render(<DetectionJournal screen={screenOf({}, { entries: [] })} />);

    expect(screen.getByRole('heading', { name: 'No run to show' })).toBeVisible();
    expect(
      screen.getByText(
        'Detection has not run yet: each run of the detection or of the queue resumption adds an entry.',
      ),
    ).toBeVisible();
  });

  it.each([
    ['a period', { from: '2026-11-17', to: '2026-11-17' }],
    ['its first day alone', { from: '2026-11-17' }],
    ['its last day alone', { to: '2026-11-17' }],
  ])('[IHM-56] says to clear the filters when %s leaves the list empty', (_period, params) => {
    render(<DetectionJournal screen={screenOf(params, { entries: [] })} />);

    expect(
      screen.getByText('No run started in this period: clear the filters to see every run.'),
    ).toBeVisible();
  });

  it('[IHM-56] does not blame a refused period, which applies no day, for an empty list', () => {
    render(<DetectionJournal screen={screenOf({ from: 'soon' }, { entries: [] })} />);

    expect(
      screen.getByText(
        'Detection has not run yet: each run of the detection or of the queue resumption adds an entry.',
      ),
    ).toBeVisible();
  });

  it.each([
    ['without a day', {}, '/collection/detection-journal?from=&to=&page=1'],
    [
      'in a period, which its link keeps',
      { from: '2026-11-17', to: '2026-11-17' },
      '/collection/detection-journal?from=2026-11-17&to=2026-11-17&page=1',
    ],
  ])('[IHM-18] [IHM-56] says that a page past the last one has no run, %s', (_name, days, href) => {
    render(<DetectionJournal screen={screenOf({ ...days, page: '9' }, { entries: [] })} />);

    expect(screen.getByRole('heading', { level: 2, name: 'This page has no run' })).toBeVisible();
    expect(screen.getByText('The list of runs ends before this page.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to the first page' })).toHaveAttribute(
      'href',
      href,
    );
    expect(screen.queryByText(/Detection has not run yet/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/No run started in this period/u)).not.toBeInTheDocument();
  });

  it('[IHM-56] offers no link to the first page on the first page of an empty journal', () => {
    render(<DetectionJournal screen={screenOf({}, { entries: [] })} />);

    expect(screen.queryByRole('link', { name: 'Go to the first page' })).not.toBeInTheDocument();
  });

  it.each([
    ['its first day alone', { from: '2026-11-17' }, 'No last day chosen'],
    ['a refused period', { from: 'soon' }, 'No period chosen'],
  ])(
    '[DET-56] [IHM-56] tells the indicators the period that applies, with %s',
    (_period, params, title) => {
      render(<DetectionJournal screen={screenOf(params)} />);

      expect(screen.getByRole('heading', { level: 3, name: title })).toBeVisible();
    },
  );

  it('[IHM-18] moves to the next page with the period, from the first one', () => {
    render(<DetectionJournal screen={screenOf({ from: '2026-11-17' }, { hasNextPage: true })} />);

    const first = screen.getByRole('navigation', { name: 'Pages of the detection journal' });
    expect(within(first).getByText('Page 1')).toBeVisible();
    expect(within(first).queryByRole('link', { name: 'Previous page' })).not.toBeInTheDocument();
    expect(within(first).getByRole('link', { name: 'Next page' })).toHaveAttribute(
      'href',
      '/collection/detection-journal?from=2026-11-17&to=&page=2',
    );
  });

  it('[IHM-18] moves back from a later page, the last one', () => {
    render(<DetectionJournal screen={screenOf({ from: '2026-11-17', page: '3' })} />);

    const third = screen.getByRole('navigation', { name: 'Pages of the detection journal' });
    expect(within(third).getByText('Page 3')).toBeVisible();
    expect(within(third).getByRole('link', { name: 'Previous page' })).toHaveAttribute(
      'href',
      '/collection/detection-journal?from=2026-11-17&to=&page=2',
    );
    expect(within(third).queryByRole('link', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('[DET-56] [CA-DET-33] shows the indicators of the period chosen under the list', () => {
    render(
      <DetectionJournal
        screen={screenOf(
          { from: '2026-11-17', to: '2026-11-17' },
          { indicators: { models: [], bands: [] } },
        )}
      />,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'No indicator to show' })).toBeVisible();
  });
});
