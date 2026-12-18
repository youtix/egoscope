import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { JournalScreenView } from './journal-filters';
import { listedCategories, readAddress } from './schema';

import type { JournalItem, JournalListScreen } from './queries';
import type { AddressParams } from './schema';
import type { JournalEntryView } from '@/lib/journal';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
// Where the next page starts: the instant and the identifier of the last entry shown.
const NEXT = { occurredAt: AT, id: 3 };
const NEXT_PARAM = encodeURIComponent('2026-11-18T00:30:00.000Z_3');
const REFUSED_LOGIN =
  'A login was refused. Nothing changes. What to do: nothing, if it was you who typed a wrong password.';

/** An entry of the journal, a refused login unless `overrides` says otherwise. */
function entryOf(overrides: Partial<JournalEntryView> = {}): JournalEntryView {
  return {
    id: 1,
    occurredAt: AT,
    category: 'login_refused',
    level: 'warning',
    messageKey: 'login_refused',
    text: REFUSED_LOGIN,
    objectRef: null,
    passId: null,
    importRequestId: null,
    technicalDetails: null,
    ...overrides,
  };
}

/** A run of the pass `passId`. */
const runOf = (id: number, passId: string): JournalItem => ({
  kind: 'pass',
  passId,
  runs: [entryOf({ id, category: 'task_pass', level: 'info', text: `Run ${String(id)}.`, passId })],
});

/** The list that the address `params` asks for, in Lot 1, showing `items`. */
function listOf(
  params: AddressParams,
  items: readonly JournalItem[] = [{ kind: 'entry', entry: entryOf() }],
  next: JournalListScreen['next'] = null,
): JournalListScreen {
  const categories = listedCategories(1);
  return {
    kind: 'list',
    zone: ZONE,
    categories,
    address: readAddress(params, categories),
    items,
    shownCount: items.length,
    next,
  };
}

describe('the list of the journal', () => {
  it('[IHM-38] [TRV-24] [CL-TRV-02] names the zone of its instants once at its top and shows the entries', () => {
    render(<JournalScreenView screen={listOf({})} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Activity journal' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(
      within(screen.getByRole('list', { name: 'Journal entries' })).getByText(REFUSED_LOGIN),
    ).toBeVisible();
    expect(screen.getByText('Wed 18 Nov 2026, 01:30')).toBeVisible();
    expect(
      screen.queryByRole('navigation', { name: 'Pages of the journal' }),
    ).not.toBeInTheDocument();
  });

  it('[IHM-38] [TEL-34] filters by a category of the list, the Telegram messages left out outside Lot 2, by the days of a period and by the technical details', () => {
    render(
      <JournalScreenView
        screen={listOf({
          category: 'incident',
          from: '2026-11-01',
          to: '2026-11-30',
          details: 'on',
        })}
      />,
    );
    const category = screen.getByRole('combobox', { name: 'Category' });

    expect(category).toHaveValue('incident');
    expect(
      within(category)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual([
      'All categories',
      'Task',
      'Recalculation',
      'Service failure',
      'Incident',
      'Your action',
      'Import refused',
      'Parameter change',
      'Login refused',
      'Login locked',
      'Refused trigger',
    ]);
    expect(screen.getByLabelText('First day')).toHaveValue('2026-11-01');
  });

  it('[IHM-38] [TRV-44] keeps the last day and the technical-details mark, and offers to clear the filters', () => {
    render(<JournalScreenView screen={listOf({ to: '2026-11-30', details: 'on' })} />);

    expect(screen.getByLabelText('Last day')).toHaveValue('2026-11-30');
    expect(screen.getByRole('checkbox', { name: 'Show the technical details' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Show the entries' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/journal',
    );
  });

  it('[TRV-49] [TRV-44] exports the filtered period, with the technical details when they are shown', () => {
    const { unmount } = render(
      <JournalScreenView screen={listOf({ from: '2026-11-01', to: '2026-11-30' })} />,
    );

    expect(screen.getByRole('link', { name: 'Export this period' })).toHaveAttribute(
      'href',
      '/api/exports/journal?from=2026-11-01&to=2026-11-30',
    );
    unmount();
    render(
      <JournalScreenView
        screen={listOf({ from: '2026-11-01', to: '2026-11-30', details: 'on' })}
      />,
    );
    expect(screen.getByRole('link', { name: 'Export this period' })).toHaveAttribute(
      'href',
      '/api/exports/journal?from=2026-11-01&to=2026-11-30&details=1',
    );
  });

  it('[TRV-49] [IHM-61] keeps the export unavailable, saying why, while a day of the period is open', () => {
    render(<JournalScreenView screen={listOf({ from: '2026-11-01' })} />);

    expect(screen.getByRole('button', { name: 'Export this period' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export this period' })).toHaveAccessibleDescription(
      'Choose the first and the last day of the period to export it.',
    );
    expect(screen.queryByRole('link', { name: 'Export this period' })).not.toBeInTheDocument();
  });

  it('[IHM-49] [IHM-38] names in the summary each refused filter and an unreadable page, and keeps what the owner wrote', () => {
    render(
      <JournalScreenView
        screen={listOf({ category: 'gossip', from: '2026-02-30', to: '2026-03-05', after: 'soon' })}
      />,
    );
    const summary = screen.getByRole('alert');

    expect(within(summary).getByRole('heading', { level: 2 })).toHaveTextContent(
      'These filters were not applied',
    );
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([
      'This category is not in the list: choose one in the field.',
      'This day does not exist: choose another day.',
      'The page asked for cannot be read: the newest entries are shown.',
    ]);
    // A date field holds no day that does not exist; the other day of the period stays.
    expect(screen.getByLabelText('Last day')).toHaveValue('2026-03-05');
  });

  it('[IHM-18] moves to the next page after the last entry shown, with the count shown', () => {
    render(<JournalScreenView screen={listOf({ category: 'login_refused' }, undefined, NEXT)} />);
    const firstPages = screen.getByRole('navigation', { name: 'Pages of the journal' });

    expect(within(firstPages).getByText('1 entry shown')).toBeVisible();
    expect(within(firstPages).getByRole('link', { name: 'Next page' })).toHaveAttribute(
      'href',
      `/journal?category=login_refused&from=&to=&after=${NEXT_PARAM}`,
    );
    expect(
      within(firstPages).queryByRole('link', { name: 'Newest entries' }),
    ).not.toBeInTheDocument();
  });

  it('[IHM-18] leads back to the newest entries from a later page, the last one without a next page', () => {
    render(
      <JournalScreenView
        screen={listOf({ category: 'login_refused', after: decodeURIComponent(NEXT_PARAM) }, [
          runOf(1, 'pass-a'),
          runOf(2, 'pass-b'),
        ])}
      />,
    );
    const lastPages = screen.getByRole('navigation', { name: 'Pages of the journal' });

    expect(within(lastPages).getByText('2 entries shown')).toBeVisible();
    expect(within(lastPages).getByRole('link', { name: 'Newest entries' })).toHaveAttribute(
      'href',
      '/journal?category=login_refused&from=&to=',
    );
    expect(within(lastPages).queryByRole('link', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('[TRV-26] [IHM-15] shows each pass under its term, the first one opening its definition and the others plain', () => {
    render(
      <JournalScreenView
        screen={listOf({}, [
          runOf(3, 'pass-a'),
          { kind: 'entry', entry: entryOf() },
          runOf(1, 'pass-b'),
        ])}
      />,
    );

    expect(screen.getAllByRole('heading', { level: 2, name: 'Pass' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Pass' })).toHaveLength(1);
    expect(screen.getByText('Run 3.')).toBeVisible();
    expect(screen.getByText('Run 1.')).toBeVisible();
  });

  it.each([
    ['no filter', {}],
    ['only the technical details shown', { details: 'on' }],
  ])(
    '[IHM-56] says that the app has written no entry yet when the journal is empty with %s',
    (_, params) => {
      render(<JournalScreenView screen={listOf(params, [])} />);

      expect(screen.getByRole('heading', { level: 2, name: 'No entries to show' })).toBeVisible();
      expect(
        screen.getByText(
          'The app has written no entry yet: it writes one at each task pass, change and refused login.',
        ),
      ).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Clear the filters' })).not.toBeInTheDocument();
    },
  );

  it.each([
    ['a category', { category: 'incident' }],
    ['a first day', { from: '2026-11-01' }],
    ['a last day', { to: '2026-11-30' }],
    ['a later page', { after: decodeURIComponent(NEXT_PARAM) }],
  ])(
    '[IHM-56] says that the filters match nothing, and offers to clear them, when the journal is empty with %s',
    (_, params) => {
      render(<JournalScreenView screen={listOf(params, [])} />);

      expect(
        screen.getByText('No entry matches these filters: clear them to see every entry.'),
      ).toBeVisible();
      expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
        'href',
        '/journal',
      );
    },
  );

  it('[IHM-51] shows one entry when the screen is one', () => {
    render(
      <JournalScreenView
        screen={{ kind: 'entry', zone: ZONE, entry: entryOf({ id: 9 }), details: false }}
      />,
    );

    expect(screen.getByRole('link', { name: 'See every entry' })).toBeVisible();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it.each([
    ['with entries, a pass and the next page', listOf({}, [runOf(1, 'pass-a')], NEXT)],
    ['empty and refused', listOf({ category: 'gossip', from: '2026-11-01', after: 'soon' }, [])],
    [
      'with a period to export',
      listOf({ from: toIsoDate('2026-11-01'), to: toIsoDate('2026-11-30') }),
    ],
  ])('[IHM-61] passes the WCAG 2.2 AA checks %s', async (_, list) => {
    const { container } = render(<JournalScreenView screen={list} />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
