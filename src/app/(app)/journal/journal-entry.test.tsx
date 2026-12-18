import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { StatusPill } from '@/lib/ui';

import { itemHref, JournalEntry, JournalPass, OneEntry } from './journal-entry';

import type { JournalEntryView, JournalObjectRef } from '@/lib/journal';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const FAILED_CALL =
  'The call to the statistics source failed. The statistics are fetched again at the next pass. What to do: nothing.';
const PASS_DEFINITION =
  "One run of a scheduled task plus everything chained to it, such as the day's collection and detection or the statistics fetched after the games.";

/** An entry of the journal, a failed call to a service unless `overrides` says otherwise. */
function entryOf(overrides: Partial<JournalEntryView> = {}): JournalEntryView {
  return {
    id: 7,
    occurredAt: AT,
    category: 'service_failure',
    level: 'warning',
    messageKey: 'service_call_failed',
    text: FAILED_CALL,
    objectRef: null,
    passId: null,
    importRequestId: null,
    technicalDetails: null,
    ...overrides,
  };
}

/** The screen that an entry about `ref` leads to. */
const hrefOf = (ref: JournalObjectRef, importRequestId: number | null = null): string | null =>
  itemHref(entryOf({ objectRef: ref, importRequestId }));

describe('an entry of the journal', () => {
  it('[TRV-42] [TRV-43] [TRV-24] shows when in the short form, its level and category written, and what happened, the consequence and what to do', () => {
    render(<JournalEntry entry={entryOf()} zone={ZONE} />);

    expect(screen.getByText('Wed 18 Nov 2026, 01:30')).toBeVisible();
    expect(screen.getByText('Warning')).toBeVisible();
    expect(screen.getByText('Service failure')).toBeVisible();
    expect(screen.getByText(FAILED_CALL)).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['info', 'Info', 'info'],
    ['warning', 'Warning', 'warning'],
    ['incident', 'Incident', 'danger'],
  ] as const)(
    '[TRV-43] [IHM-61] writes the level %s and marks it with the tone of its pill',
    (level, label, tone) => {
      const { container } = render(<JournalEntry entry={entryOf({ level })} zone={ZONE} />);

      expect(screen.getByText(label)).toBeVisible();
      expect(container).toContainHTML(
        renderToStaticMarkup(<StatusPill label={label} tone={tone} />),
      );
    },
  );

  it('[IHM-38] links to the screen of the item it is about', () => {
    render(
      <JournalEntry
        entry={entryOf({ level: 'incident', objectRef: { kind: 'case', id: 12 } })}
        zone={ZONE}
      />,
    );

    expect(screen.getByText('Incident')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the item concerned' })).toHaveAttribute(
      'href',
      '/cases/12',
    );
  });

  it('[IHM-38] leads each kind of item to its screen, an incident and a task run to the status screen, and an article or a Telegram message nowhere', () => {
    expect([
      hrefOf({ kind: 'player', id: 'a1b2' }),
      hrefOf({ kind: 'event', id: 3 }),
      hrefOf({ kind: 'eventType', id: 'media-storm' }),
      hrefOf({ kind: 'backtestRequest', id: 4 }),
      hrefOf({ kind: 'import', id: 5 }, 4),
      hrefOf({ kind: 'import', id: 5 }),
      hrefOf({ kind: 'case', id: 6 }),
      hrefOf({ kind: 'incident', id: 7 }),
      hrefOf({ kind: 'taskRun', id: 8 }),
      hrefOf({ kind: 'pressSource', id: 9 }),
      hrefOf({ kind: 'article', id: 10 }),
      hrefOf({ kind: 'alertSheet', id: 11 }),
      hrefOf({ kind: 'notificationMessage', id: 12 }),
    ]).toStrictEqual([
      '/players/a1b2',
      '/events/3',
      '/types/media-storm',
      '/backtests/4',
      '/backtests/4/import',
      null,
      '/cases/6',
      '/status',
      '/status',
      '/collection/sources/9',
      null,
      '/alerts/11',
      null,
    ]);
  });

  it("[TRV-44] [TRV-24] shows the technical details, once asked for, their instants in the owner's zone and their numbers with a decimal point", () => {
    render(
      <JournalEntry
        entry={entryOf({
          technicalDetails: {
            at: AT,
            httpStatus: 503,
            durationMs: 812.5,
            service: 'stats_source',
            validation: { field: 'gameId', position: 2 },
          },
        })}
        zone={ZONE}
      />,
    );

    expect(
      screen.getByText('Technical details, for the person who helps you diagnose a problem'),
    ).toBeVisible();
    expect(screen.getAllByRole('definition').map((details) => details.textContent)).toStrictEqual([
      'Wed 18 Nov 2026, 01:30',
      '503',
      '812.5',
      'stats_source',
      '{"field":"gameId","position":2}',
    ]);
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'at',
      'httpStatus',
      'durationMs',
      'service',
      'validation',
    ]);
  });
});

describe('a pass of the journal', () => {
  const runs = [
    entryOf({ id: 1, category: 'task_pass', level: 'info', text: 'First run.' }),
    entryOf({ id: 2, category: 'task_pass', level: 'info', text: 'Second run.' }),
  ];

  it('[TRV-26] [IHM-15] shows its runs together, in the order they ran, under the term that opens its definition', () => {
    render(<JournalPass runs={runs} zone={ZONE} plainTerm={false} />);
    const heading = screen.getByRole('heading', { level: 2 });

    expect(within(heading).getByRole('button', { name: 'Pass' })).toBeVisible();
    expect(screen.getByText(PASS_DEFINITION)).toBeInTheDocument();
    expect(
      within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      expect.stringContaining('First run.'),
      expect.stringContaining('Second run.'),
    ]);
  });

  it('[IHM-15] writes the term plain once an earlier pass of the screen defines it', () => {
    render(<JournalPass runs={runs} zone={ZONE} plainTerm />);

    expect(screen.getByRole('heading', { level: 2, name: 'Pass' })).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('one entry of the journal', () => {
  it('[IHM-51] [TRV-24] shows the entry under the zone of its instants, the link back to every entry and the one that shows its technical details', () => {
    render(<OneEntry screen={{ kind: 'entry', zone: ZONE, entry: entryOf(), details: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Activity journal' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(screen.getByText(FAILED_CALL)).toBeVisible();
    expect(screen.getByRole('link', { name: 'See every entry' })).toHaveAttribute(
      'href',
      '/journal',
    );
    expect(screen.getByRole('link', { name: 'Show the technical details' })).toHaveAttribute(
      'href',
      '/journal?entry=7&details=on',
    );
  });

  it('[TRV-44] offers no link to the technical details once they are shown', () => {
    render(
      <OneEntry
        screen={{
          kind: 'entry',
          zone: ZONE,
          entry: entryOf({ technicalDetails: { httpStatus: 503 } }),
          details: true,
        }}
      />,
    );

    expect(screen.getByRole('definition')).toHaveTextContent('503');
    expect(
      screen.queryByRole('link', { name: 'Show the technical details' }),
    ).not.toBeInTheDocument();
  });

  it('[IHM-61] passes the WCAG 2.2 AA checks, with a pass, its details and a link', async () => {
    const { container } = render(
      <>
        <OneEntry
          screen={{
            kind: 'entry',
            zone: ZONE,
            entry: entryOf({
              objectRef: { kind: 'incident', id: 2 },
              technicalDetails: { at: AT },
            }),
            details: true,
          }}
        />
        <JournalPass runs={[entryOf({ id: 3 })]} zone={ZONE} plainTerm={false} />
      </>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
