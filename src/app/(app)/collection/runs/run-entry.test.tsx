import { render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { RunEntry } from './run-entry';

import type { CollectionCounters, CollectionRun, RunIncident, SourceRead } from '@/lib/collection';

const ZONE = 'Europe/Paris';
const HOUR_MS = 3_600_000;
// Thursday 5 November 2026, 22:00 in Paris.
const STARTED_AT = toEpochMs(Date.UTC(2026, 10, 5, 21));
const TIDEWATER = 3;
const GRANITE = 8;
const NAMES = new Map([
  [TIDEWATER, 'Tidewater Tribune Sports'],
  [GRANITE, 'Granite Ridge Gazette'],
]);
const NO_COUNTERS: CollectionCounters = {
  itemsRead: 0,
  newArticles: 0,
  duplicates: 0,
  tooOld: 0,
  incomplete: 0,
  unsupportedLanguage: 0,
  dateAnomalies: 0,
};

/** A successful read of Tidewater at the run's start, with no note. */
function tidewaterRead(counters: CollectionCounters): SourceRead {
  return {
    outcome: 'success',
    pressSourceId: TIDEWATER,
    outletName: 'Tidewater Tribune Sports',
    readAt: STARTED_AT,
    readAttempts: 1,
    counters,
    uncollectedPeriod: null,
    permanentRedirectUrl: null,
    interruptionStartedAt: null,
  };
}

/** A scheduled run that ended four minutes after its start, with `overrides`. */
function entry(overrides: Partial<CollectionRun> = {}): CollectionRun {
  return {
    taskRunId: 41,
    origin: 'scheduled',
    withCatchUp: false,
    catchUp: [],
    startedAt: STARTED_AT,
    finishedAt: toEpochMs(STARTED_AT + 4 * 60_000),
    result: 'succeeded',
    reads: [],
    totals: NO_COUNTERS,
    gaps: [],
    incidents: [],
    ...overrides,
  };
}

/** An incident of the run, opened an hour before its start unless `overrides` says otherwise. */
function incident(overrides: Partial<RunIncident>): RunIncident {
  return {
    incidentId: 1,
    kind: 'press_source_down',
    pressSourceId: GRANITE,
    openedAt: toEpochMs(STARTED_AT - HOUR_MS),
    closedAt: null,
    openedDuringRun: false,
    closedDuringRun: false,
    ...overrides,
  };
}

/**
 * The value that the entry shows for the fact `term`: each term of a definition list comes
 * with its value, so the two lists of the page, in document order, pair them.
 */
function fact(term: string): HTMLElement {
  const index = screen.getAllByRole('term').findIndex((element) => element.textContent === term);
  const details = screen.getAllByRole('definition')[index];
  if (details === undefined) {
    throw new TypeError(`The entry shows no fact "${term}".`);
  }
  return details;
}

describe('RunEntry', () => {
  it('[COL-48] [COL-49] titles the entry with its start, which opens the run, and gives its end and origin', () => {
    render(<RunEntry entry={entry({ origin: 'on_demand' })} zone={ZONE} names={NAMES} />);

    expect(screen.getByRole('link', { name: 'Run of Thu 5 Nov 2026, 22:00' })).toHaveAttribute(
      'href',
      '/collection/runs/41',
    );
    expect(fact('Ended')).toHaveTextContent('Thu 5 Nov 2026, 22:04');
    expect(fact('Origin')).toHaveTextContent('On demand');
    // A run without catch-up, failure, gap or incident shows none of these facts.
    expect(
      ['With catch-up', 'Failed sources', 'Possible collection gaps', 'Incidents'].filter(
        (term) => screen.queryByText(term) !== null,
      ),
    ).toStrictEqual([]);
  });

  it('[COL-48] says that a run not finished yet is still running', () => {
    render(<RunEntry entry={entry({ finishedAt: null })} zone={ZONE} names={NAMES} />);

    expect(fact('Ended')).toHaveTextContent('Still running');
    expect(fact('Origin')).toHaveTextContent('Scheduled');
  });

  it('[CL-COL-07] marks a run with catch-up and names each source it caught up with its admitted age, to the minute', () => {
    const catchUp = [
      // The worked example: 3 days in force and a reference instant 30 hours before the start.
      {
        pressSourceId: TIDEWATER,
        outletName: 'Tidewater Tribune Sports',
        admittedAgeMs: (3 * 24 + 30) * HOUR_MS,
      },
      {
        pressSourceId: GRANITE,
        outletName: 'Granite Ridge Gazette',
        admittedAgeMs: 95 * HOUR_MS + 59 * 60_000 + 59_999,
      },
    ];

    render(<RunEntry entry={entry({ withCatchUp: true, catchUp })} zone={ZONE} names={NAMES} />);

    expect(
      within(fact('With catch-up'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Tidewater Tribune Sports: articles up to 4 days 6 h old admitted',
      'Granite Ridge Gazette: articles up to 3 days 23 h 59 old admitted',
    ]);
  });

  it('[CA-COL-25] [COL-48] gives each failed source with the reason of its failure in plain words', () => {
    const failed = (
      pressSourceId: number,
      outletName: string,
      failureReason: 'unreachable' | 'not_a_feed',
    ): SourceRead => ({
      ...tidewaterRead(NO_COUNTERS),
      outcome: 'failure',
      failureReason,
      pressSourceId,
      outletName,
      readAttempts: 3,
    });
    const reads = [
      failed(GRANITE, 'Granite Ridge Gazette', 'unreachable'),
      tidewaterRead(NO_COUNTERS),
      failed(TIDEWATER + 1, 'Lakeshore Ledger', 'not_a_feed'),
    ];

    render(<RunEntry entry={entry({ reads })} zone={ZONE} names={NAMES} />);

    const failures = fact('Failed sources');
    expect(
      within(failures)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toStrictEqual(['Granite Ridge Gazette', 'Lakeshore Ledger']);
    expect(
      within(failures)
        .getAllByRole('definition')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'The feed could not be reached',
      'The address no longer leads to a news feed',
    ]);
  });

  it('[COL-46] [COL-48] gives each possible gap that the run found, by source, with its period', () => {
    const gap = {
      id: 7,
      pressSourceId: TIDEWATER,
      gapStartAt: new Date(STARTED_AT - 30 * HOUR_MS),
      gapEndAt: new Date(STARTED_AT - 6 * HOUR_MS),
      detectedAt: new Date(STARTED_AT),
      taskRunId: 41,
    };

    render(<RunEntry entry={entry({ gaps: [gap] })} zone={ZONE} names={NAMES} />);

    const gaps = fact('Possible collection gaps');
    expect(within(gaps).getByRole('term')).toHaveTextContent('Tidewater Tribune Sports');
    expect(within(gaps).getByRole('definition')).toHaveTextContent(
      'From Wed 4 Nov 2026, 16:00 to Thu 5 Nov 2026, 16:00',
    );
  });

  it('[COL-48] [CL-COL-05] gives each incident that the run opened or closed, with its source, and how long one it closed lasted', () => {
    const incidents = [
      incident({ incidentId: 1, openedAt: STARTED_AT, openedDuringRun: true }),
      incident({
        incidentId: 2,
        kind: 'press_source_silent',
        pressSourceId: TIDEWATER,
        openedAt: STARTED_AT,
        closedAt: toEpochMs(STARTED_AT + 2 * HOUR_MS),
        openedDuringRun: true,
      }),
      incident({
        incidentId: 3,
        kind: 'feed_too_short',
        pressSourceId: TIDEWATER,
        openedAt: STARTED_AT,
        closedAt: toEpochMs(STARTED_AT + 60_000),
        openedDuringRun: true,
        closedDuringRun: true,
      }),
      incident({
        incidentId: 4,
        kind: 'collection_impossible',
        pressSourceId: null,
        openedAt: toEpochMs(STARTED_AT - 26 * HOUR_MS),
        closedAt: toEpochMs(STARTED_AT + 60_000),
        closedDuringRun: true,
      }),
    ];

    render(<RunEntry entry={entry({ incidents })} zone={ZONE} names={NAMES} />);

    const shown = fact('Incidents');
    expect(
      within(shown)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toStrictEqual([
      'Press source down for Granite Ridge Gazette',
      'Silent press source for Tidewater Tribune Sports',
      'Add a collection time for Tidewater Tribune Sports',
      'Collection impossible',
    ]);
    expect(
      within(shown)
        .getAllByRole('definition')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Opened during this run',
      'Opened during this run',
      'Opened and closed during this run',
      'Closed during this run, after 26 h 01',
    ]);
  });

  it('[COL-48] gives the counters of each source the run read, each in its own column, then the totals of the run', () => {
    // Seven different counters in each row, and no counter of one row in another, so that a
    // column or a row taken for another shows.
    const tidewater = {
      itemsRead: 14,
      newArticles: 3,
      duplicates: 6,
      tooOld: 2,
      incomplete: 1,
      unsupportedLanguage: 4,
      dateAnomalies: 5,
    };
    const granite = {
      itemsRead: 1190,
      newArticles: 20,
      duplicates: 30,
      tooOld: 40,
      incomplete: 50,
      unsupportedLanguage: 60,
      dateAnomalies: 70,
    };
    const graniteRead: SourceRead = {
      ...tidewaterRead(granite),
      pressSourceId: GRANITE,
      outletName: 'Granite Ridge Gazette',
    };

    render(
      <RunEntry
        entry={entry({
          reads: [tidewaterRead(tidewater), graniteRead],
          totals: {
            itemsRead: 1204,
            newArticles: 23,
            duplicates: 36,
            tooOld: 42,
            incomplete: 51,
            unsupportedLanguage: 64,
            dateAnomalies: 75,
          },
        })}
        zone={ZONE}
        names={NAMES}
      />,
    );

    const table = screen.getByRole('table', { name: 'Counters by source' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toStrictEqual([
      'Source',
      'Items read',
      'New articles',
      'Duplicates',
      'Too old',
      'Incomplete',
      'Unsupported language',
      'Date anomalies',
    ]);
    expect(
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((cell) => cell.textContent),
        ),
    ).toStrictEqual([
      ['Tidewater Tribune Sports', '14', '3', '6', '2', '1', '4', '5'],
      ['Granite Ridge Gazette', '1,190', '20', '30', '40', '50', '60', '70'],
      ['Total', '1,204', '23', '36', '42', '51', '64', '75'],
    ]);
  });

  it('fails on a gap of a source that the journal does not list, which is a bug', () => {
    const gap = {
      id: 7,
      pressSourceId: 99,
      gapStartAt: new Date(STARTED_AT - HOUR_MS),
      gapEndAt: new Date(STARTED_AT),
      detectedAt: new Date(STARTED_AT),
      taskRunId: 41,
    };

    expect(() =>
      renderToStaticMarkup(<RunEntry entry={entry({ gaps: [gap] })} zone={ZONE} names={NAMES} />),
    ).toThrow('The collection journal names the source 99, which it does not list.');
  });
});
