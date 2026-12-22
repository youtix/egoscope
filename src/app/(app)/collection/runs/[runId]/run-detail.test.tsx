import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { RunDetail } from './run-detail';

import type { RunDetailScreen } from './queries';
import type { CollectionCounters, SourceRead } from '@/lib/collection';

const ZONE = 'Europe/Paris';
const HOUR_MS = 3_600_000;
// Thursday 5 November 2026, 22:00 in Paris.
const STARTED_AT = toEpochMs(Date.UTC(2026, 10, 5, 21));
const NO_COUNTERS: CollectionCounters = {
  itemsRead: 0,
  newArticles: 0,
  duplicates: 0,
  tooOld: 0,
  incomplete: 0,
  unsupportedLanguage: 0,
  dateAnomalies: 0,
};
const READ: SourceRead = {
  outcome: 'success',
  pressSourceId: 3,
  outletName: 'Tidewater Tribune Sports',
  readAt: STARTED_AT,
  readAttempts: 1,
  counters: NO_COUNTERS,
  uncollectedPeriod: null,
  permanentRedirectUrl: null,
  interruptionStartedAt: null,
};

/** The detail of a run of `reads`, with `articles` kept and `noLongerKept` gone. */
function detail(reads: readonly SourceRead[], noLongerKept = 0): RunDetailScreen {
  return {
    zone: ZONE,
    run: {
      taskRunId: 41,
      origin: 'scheduled',
      withCatchUp: false,
      catchUp: [],
      startedAt: STARTED_AT,
      finishedAt: STARTED_AT,
      result: 'succeeded',
      reads,
      totals: NO_COUNTERS,
      gaps: [],
      incidents: [],
    },
    articles: [],
    noLongerKept,
  };
}

/**
 * The facts that the detail gives of its sources, in order, as term and value: each term of
 * a definition list comes with its value, so the two lists of the page pair them.
 */
function facts(): (string | null)[][] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null]);
}

describe('RunDetail', () => {
  it('[COL-48] [COL-49] titles the detail, states the zone and gives the result of each source the run read', () => {
    render(
      <RunDetail
        screen={detail([
          READ,
          {
            ...READ,
            outcome: 'failure',
            failureReason: 'requires_identification',
            pressSourceId: 8,
            outletName: 'Granite Ridge Gazette',
            readAttempts: 3,
          },
        ])}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Run detail' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Run of Thu 5 Nov 2026, 22:00' }),
    ).toBeVisible();
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual(['Tidewater Tribune Sports', 'Granite Ridge Gazette', 'No article recorded']);
    expect(facts()).toStrictEqual([
      ['Result', 'Succeeded'],
      ['Read attempts', '1'],
      ['Result', 'Failed'],
      ['Failure reason', 'The feed asks for an identification'],
      ['Read attempts', '3'],
    ]);
  });

  it('[CL-COL-04] [CL-COL-19] [CL-COL-06] gives the uncollected period of a reactivated source, the new address of a moved feed and the interruption a read ended', () => {
    render(
      <RunDetail
        screen={detail([
          {
            ...READ,
            uncollectedPeriod: {
              startAt: toEpochMs(STARTED_AT - 72 * HOUR_MS),
              endAt: toEpochMs(STARTED_AT - 2 * HOUR_MS),
            },
            permanentRedirectUrl: 'https://feeds.example.test/tidewater/new.xml',
            interruptionStartedAt: toEpochMs(STARTED_AT - 48 * HOUR_MS),
          },
        ])}
      />,
    );

    expect(facts()).toStrictEqual([
      ['Result', 'Succeeded'],
      ['Read attempts', '1'],
      [
        'Uncollected period (source deactivated)',
        'From Mon 2 Nov 2026, 22:00 to Thu 5 Nov 2026, 20:00',
      ],
      ['New feed address', 'https://feeds.example.test/tidewater/new.xml'],
      ['Interruption ended', 'From Tue 3 Nov 2026, 22:00 to Thu 5 Nov 2026, 22:00'],
    ]);
  });

  it('[COL-49] [IHM-56] says that a run recorded no article, its heading opening the definition of an article', () => {
    render(<RunDetail screen={detail([READ])} />);

    expect(screen.getByRole('button', { name: 'Articles' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'No article recorded' })).toBeVisible();
    expect(
      screen.getByText(
        'This run recorded no new article, so there is none to open. The next collection run records the new articles of its sources.',
      ),
    ).toBeVisible();
  });

  it('[COL-49] [CA-COL-27] counts the articles of a run that are all gone, without listing them or saying it recorded none', () => {
    render(<RunDetail screen={detail([READ], 1)} />);

    expect(screen.getByText('1 article no longer kept, purged or erased')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'No article recorded' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
