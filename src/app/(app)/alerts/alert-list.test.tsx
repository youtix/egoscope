import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { AlertList } from './alert-list';

import type { AlertsScreen } from './queries';
import type { AlertsAddress } from './schema';
import type { AlertHistory, AlertSheetLine } from '@/lib/alerts';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Two invented players and two types.
const DARNELL = { id: '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f', name: 'Darnell Quayle' };
const OREN = { id: '0b8e2f4c-6d1a-4e3b-9c5f-7a8d9e0f1a2b', name: 'Oren Halloway' };
const STORM = { id: 'media-storm', name: 'Media storm' };
const BIRTHDAY = { id: 'birthday', name: "Player's birthday" };
const HOUR_MS = 3_600_000;
const PRODUCED = toEpochMs(Date.UTC(2026, 10, 17, 9));
// Tuesday 17 November 2026, 19:30 in New York: 01:30 the next day in Paris (CA-IHM-15).
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));

// Each count has its own value, so that a line can show none but that of the valid cases.
const ISSUED: NonNullable<AlertSheetLine['issuedProfile']> = {
  meanGap: 0.42,
  rangeLow: 0.1,
  rangeHigh: 0.74,
  validCount: 9,
  historicalCount: 7,
  trackedCount: 2,
  excludedCount: 1,
  playerCount: null,
  verdictLevel: 'probable',
  verdictDirection: 'increase',
  profileConfidence: 'high',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: PRODUCED,
  detail: null,
};

const CURRENT_GAME: NonNullable<AlertSheetLine['expectedGame']> = {
  id: 3,
  state: 'current',
  gameId: 41,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  opponent: { id: 2, abbreviation: 'TWO', name: 'Team Two' },
  isHome: true,
  passedGameId: null,
  unknownReason: null,
  recordedAt: PRODUCED,
  supersededAt: null,
  supersessionReason: null,
};

const UNKNOWN_GAME: AlertSheetLine['expectedGame'] = {
  ...CURRENT_GAME,
  state: 'unknown',
  gameId: null,
  scheduledStartAt: null,
  opponent: null,
  isHome: null,
  unknownReason: 'schedule_not_published',
};

const REFUTED: AlertSheetLine['outcomes'][number] = {
  eventId: 71,
  caseId: 8,
  gap: -0.8,
  gapStatus: 'final',
  category: 'refuted',
};

const NO_ADDRESS: AlertsAddress = {
  query: {
    playerId: null,
    eventTypeId: null,
    verdict: null,
    period: { from: null, to: null },
    lateOnly: false,
  },
  days: { from: '', to: '' },
  errors: {},
};

/** Sheet `number`, open, of Darnell Quayle's media storm: a probable increase on nine valid cases, unless `overrides` says otherwise. */
function lineOf(number: number, overrides: Partial<AlertSheetLine> = {}): AlertSheetLine {
  return {
    number,
    player: { id: DARNELL.id, displayName: DARNELL.name },
    producedAt: PRODUCED,
    eventTypes: [STORM],
    issuedProfile: ISSUED,
    isProfilePending: false,
    expectedGame: CURRENT_GAME,
    status: 'open',
    cancellationReason: null,
    isLate: false,
    outcomes: [],
    ...overrides,
  };
}

const closedLine = (number: number, overrides: Partial<AlertSheetLine> = {}): AlertSheetLine =>
  lineOf(number, { status: 'closed', outcomes: [REFUTED], ...overrides });

const canceledLine = (number: number, overrides: Partial<AlertSheetLine> = {}): AlertSheetLine =>
  lineOf(number, {
    status: 'canceled',
    cancellationReason: 'all_events_dismissed',
    ...overrides,
  });

/** The screen of the sheets of `history`, unfiltered, unless `more` says otherwise. */
function screenOf(history: Partial<AlertHistory>, more: Partial<AlertsScreen> = {}): AlertsScreen {
  const full = { open: [], closed: [], canceled: [], ...history };
  return {
    address: NO_ADDRESS,
    isFiltered: false,
    history: full,
    total: full.open.length + full.closed.length + full.canceled.length,
    players: [DARNELL, OREN],
    types: [STORM, BIRTHDAY],
    zone: 'Europe/Paris',
    ...more,
  };
}

/** The address with `query` applied, as the read gives it back. */
const applied = (query: Partial<AlertsAddress['query']>): AlertsAddress => ({
  ...NO_ADDRESS,
  query: { ...NO_ADDRESS.query, ...query },
});

const renderList = (shown: AlertsScreen) => render(<AlertList screen={shown} />);

/** The sheets of a section, in their order. */
const section = (name: string): readonly HTMLElement[] =>
  within(screen.getByRole('list', { name })).getAllByRole('listitem');

/** The facts of a line: each label with its value. */
function factsOf(line: HTMLElement): readonly (readonly [string | null, string | null])[] {
  const values = within(line).getAllByRole('definition');
  return within(line)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null] as const);
}

/** The labels of the options of the choice `name`. */
const choicesOf = (name: string): readonly (string | null)[] =>
  within(screen.getByRole('combobox', { name }))
    .getAllByRole('option')
    .map((option) => option.textContent);

/** Expects the screen to break no WCAG 2.2 A or AA rule and to hold no betting word (IHM-50). */
async function expectSoundScreen(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

/** The controls of the screen: the names of the filter's fields, its buttons, and every link with its address. */
const controls = () => ({
  fields: [
    ...screen.getAllByRole('combobox'),
    ...screen.getAllByLabelText(/^(?:First|Last) day$/u),
    ...screen.getAllByRole('checkbox'),
  ].map((field) => field.getAttribute('name')),
  buttons: screen
    .getAllByRole('button')
    .filter((button) => !button.hasAttribute('popovertarget'))
    .map((button) => button.textContent),
  links: screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
});

/** Expects each field of the filter to show the value that the address applies. */
function expectFields(
  choices: Readonly<{ player: string; type: string; verdict: string }>,
  period: readonly [string, string],
  isLate: boolean,
): void {
  const { player, type, verdict } = choices;
  expect(screen.getByRole('search', { name: 'Alerts' })).toHaveFormValues({
    player,
    type,
    verdict,
    from: period[0],
    to: period[1],
    late: isLate,
  });
}

/** The titles of the sections, or of the empty state. */
const titles = (): readonly (string | null)[] =>
  screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

/** Which of `texts` the screen shows. */
const shownAmong = (texts: readonly string[]): readonly string[] =>
  texts.filter((text) => screen.queryByText(text) !== null);

/** The number, the address and the values of the facts of each sheet of a section. */
const sheetsOf = (name: string) =>
  section(name).map((line) => {
    const link = within(line).getByRole('link');
    return [link.textContent, link.getAttribute('href'), factsOf(line).map(([, value]) => value)];
  });

/** The labels of a line that open a definition. */
const openLabels = (line: HTMLElement): readonly (string | null)[] =>
  within(line)
    .queryAllByRole('button')
    .map((button) => button.textContent);

/** The labels that open a definition on each line of a section. */
const labelsOf = (name: string) => section(name).map((line) => openLabels(line));

describe('AlertList', () => {
  it('[IHM-33] [ALE-28] shows the three sections, each line with its number, player, types, game and, once closed, its gap and category', async () => {
    renderList(
      screenOf({
        open: [
          lineOf(12, { eventTypes: [BIRTHDAY, STORM] }),
          lineOf(9, { player: { id: OREN.id, displayName: OREN.name } }),
        ],
        closed: [closedLine(7)],
        canceled: [canceledLine(5)],
      }),
    );

    expect(titles()).toStrictEqual(['Open', 'Closed', 'Canceled']);
    const game = 'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US';
    expect([sheetsOf('Open'), sheetsOf('Closed'), sheetsOf('Canceled')]).toStrictEqual([
      [
        ['Sheet no. 12', '/alerts/12', [DARNELL.name, "Player's birthday, Media storm", game]],
        ['Sheet no. 9', '/alerts/9', [OREN.name, 'Media storm', game]],
      ],
      [['Sheet no. 7', '/alerts/7', [DARNELL.name, 'Media storm', game, '−0.80', 'Refuted']]],
      [['Sheet no. 5', '/alerts/5', [DARNELL.name, 'Media storm', game, 'All events dismissed']]],
    ]);
    await expectSoundScreen();
  });

  it('[IHM-33] [CL-IHM-22] [CL-IHM-27] lists the sheets of each section in the order that the read gives', () => {
    // The second sheet of each section differs from the two others in its player, its type, its
    // verdict, its game, its production and its late mark, so that a sort by any of them, up or
    // down, moves a sheet.
    const second: Partial<AlertSheetLine> = {
      player: { id: OREN.id, displayName: OREN.name },
      producedAt: toEpochMs(PRODUCED + HOUR_MS),
      eventTypes: [BIRTHDAY],
      issuedProfile: { ...ISSUED, verdictLevel: 'possible', validCount: 11 },
      expectedGame: { ...CURRENT_GAME, scheduledStartAt: toEpochMs(TIP_OFF + HOUR_MS) },
      isLate: true,
    };
    renderList(
      screenOf({
        open: [lineOf(12), lineOf(9, second), lineOf(15)],
        closed: [closedLine(7), closedLine(8, second), closedLine(3)],
        canceled: [canceledLine(5), canceledLine(6, second), canceledLine(4)],
      }),
    );

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toStrictEqual(
      [12, 9, 15, 7, 8, 3, 5, 6, 4].map((number) => `Sheet no. ${String(number)}`),
    );
  });

  it('[IHM-33] [SEN-38] writes on each line its status and its verdict at issue with its confidence and valid cases', () => {
    renderList(
      screenOf({ open: [lineOf(12)], closed: [closedLine(7)], canceled: [canceledLine(5)] }),
    );

    for (const name of ['Open', 'Closed', 'Canceled']) {
      const [line] = section(name);
      expect(line).toHaveTextContent(new RegExp(String.raw`^Sheet no\. \d+${name}`, 'u'));
      expect(line).toHaveTextContent(/probable, increaseProfile confidence.*High9 valid cases/u);
    }
  });

  it('[CL-IHM-04] [CL-TRV-02] titles the screen and names the zone of its dates', () => {
    renderList(screenOf({ open: [lineOf(12)] }, { zone: 'America/New_York' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    expect(screen.getByText('Times in New York time')).toBeVisible();
    expect(screen.getByRole('group', { name: 'Period' })).toHaveAccessibleDescription(
      'Days in New York time',
    );
    expect(screen.getByText('Tuesday 17 November 2026, 19:30 New York time')).toBeVisible();
  });

  it('[CA-ALE-16] [ALE-28] offers no control but the filter and the links to the sheets, a refuted closed sheet included', () => {
    const history = { closed: [closedLine(7)], canceled: [canceledLine(5)] };
    const sheets = [
      ['Sheet no. 7', '/alerts/7'],
      ['Sheet no. 5', '/alerts/5'],
    ];
    const filter = {
      fields: ['player', 'type', 'verdict', 'from', 'to', 'late'],
      buttons: ['Show the alert sheets'],
    };
    const { unmount } = renderList(screenOf(history));
    expect(controls()).toStrictEqual({ ...filter, links: sheets });
    unmount();

    renderList(screenOf(history, { isFiltered: true, address: applied({ lateOnly: true }) }));

    expect(controls()).toStrictEqual({
      ...filter,
      links: [['Clear the filters', '/alerts'], ...sheets],
    });
  });

  it('[IHM-33] offers every player, type and verdict after the option that filters none, and applies none by default', () => {
    renderList(screenOf({ open: [lineOf(12)] }));

    expect([choicesOf('Player'), choicesOf('Type'), choicesOf('Verdict')]).toStrictEqual([
      ['All players', 'Darnell Quayle', 'Oren Halloway'],
      ['All types', 'Media storm', "Player's birthday"],
      ['All verdicts', 'Inconclusive', 'Possible', 'Probable'],
    ]);
    expectFields({ player: '', type: '', verdict: '' }, ['', ''], false);
    expect(screen.getByRole('checkbox', { name: 'Late sheets only' })).toBeVisible();
    expect(screen.getByText('1 alert sheet in all')).toBeVisible();
  });

  it('[IHM-33] [IHM-49] shows the active filters in their fields, with the sheets kept over the total', async () => {
    const search = `?player=${OREN.id}&type=birthday&verdict=possible&from=2026-11-16&to=2026-11-20&late=on`;
    globalThis.history.replaceState(null, '', search);
    onTestFinished(() => {
      globalThis.history.replaceState(null, '', '/');
    });
    const address: AlertsAddress = {
      query: {
        playerId: OREN.id,
        eventTypeId: BIRTHDAY.id,
        verdict: 'possible',
        period: { from: toIsoDate('2026-11-16'), to: toIsoDate('2026-11-20') },
        lateOnly: true,
      },
      days: { from: '2026-11-16', to: '2026-11-20' },
      errors: {},
    };
    const kept = { open: [lineOf(12)], closed: [closedLine(7)], canceled: [canceledLine(5)] };
    renderList(screenOf(kept, { address, isFiltered: true, total: 1204 }));

    expect(screen.getByText('3 alert sheets of 1,204')).toBeVisible();
    expectFields(
      { player: OREN.id, type: 'birthday', verdict: 'possible' },
      ['2026-11-16', '2026-11-20'],
      true,
    );
    expect(screen.queryByText('These filters were not applied')).not.toBeInTheDocument();
    await expectSoundScreen();
  });

  it('[IHM-49] says which day of the period was refused and why, and still lists every sheet', async () => {
    const address = {
      ...NO_ADDRESS,
      days: { from: '2026-11-16', to: 'tomorrow' },
      errors: { to: 'This date cannot be read: choose a day in the field.' },
    };
    renderList(screenOf({ open: [lineOf(12)] }, { address }));

    expect(screen.getByText('These filters were not applied')).toBeVisible();
    expect(screen.getByLabelText('Last day')).toHaveAccessibleDescription(
      /This date cannot be read: choose a day in the field\./u,
    );
    expect(screen.getByLabelText('First day')).toHaveValue('2026-11-16');
    expect(section('Open')).toHaveLength(1);
    await expectSoundScreen();
  });

  it('[IHM-49] keeps both days of a refused period that ends before it starts in their fields', () => {
    const address = {
      ...NO_ADDRESS,
      days: { from: '2026-11-20', to: '2026-11-18' },
      errors: { to: 'The last day is before the first day: choose the first day or a later one.' },
    };
    renderList(screenOf({ open: [lineOf(12)] }, { address }));

    expectFields({ player: '', type: '', verdict: '' }, ['2026-11-20', '2026-11-18'], false);
    expect(screen.getByLabelText('Last day')).toHaveAccessibleDescription(
      /The last day is before the first day/u,
    );
  });

  it('[IHM-33] [IHM-56] says of each section without a sheet why it is empty, beside the others', async () => {
    const noOpen =
      'No open sheet in this list: a sheet is open while one of its events awaits its game.';
    const noClosed =
      'No closed sheet in this list: a sheet closes once the cases of its events are measured, excluded or not measurable.';
    const noCanceled =
      'No canceled sheet in this list: a sheet is canceled when none of its events still counts for this player.';
    const { unmount } = renderList(screenOf({ open: [lineOf(12)] }));
    expect(shownAmong([noOpen, noClosed, noCanceled])).toStrictEqual([noClosed, noCanceled]);
    await expectSoundScreen();
    unmount();

    renderList(screenOf({ closed: [closedLine(7)], canceled: [canceledLine(5)] }));

    expect(titles()).toStrictEqual(['Open', 'Closed', 'Canceled']);
    expect(shownAmong([noOpen, noClosed, noCanceled])).toStrictEqual([noOpen]);
  });

  it('[IHM-56] says that no sheet was produced yet, and what produces one', async () => {
    renderList(screenOf({}, { players: [], types: [] }));

    expect(titles()).toStrictEqual(['No alert sheet yet']);
    expect(
      screen.getByText('an alert is produced when a profiled player has a new event'),
    ).toBeVisible();
    expect(screen.getByText('0 alert sheets in all')).toBeVisible();
    await expectSoundScreen();
  });

  it('[IHM-56] says that no sheet was produced yet, and not that none matches, when a filter applies to an empty history', () => {
    renderList(screenOf({}, { isFiltered: true, address: applied({ verdict: 'possible' }) }));

    expect(titles()).toStrictEqual(['No alert sheet yet']);
  });

  it('[IHM-56] [IHM-49] says that the filters keep no sheet, with the total and how to see every sheet', async () => {
    renderList(
      screenOf({}, { total: 3, isFiltered: true, address: applied({ verdict: 'possible' }) }),
    );

    expect(titles()).toStrictEqual(['No alert sheet to show']);
    expect(
      screen.getByText('No alert sheet matches these filters: clear them to see every sheet.'),
    ).toBeVisible();
    expect(screen.getByText('0 alert sheets of 3')).toBeVisible();
    await expectSoundScreen();
  });

  it('[IHM-33] [CL-ALE-20] [CL-ALE-27] writes the marks that an open sheet may carry', async () => {
    renderList(
      screenOf({
        open: [
          lineOf(12, { isLate: true, expectedGame: { ...CURRENT_GAME, isStartTimeTbd: true } }),
          lineOf(11, { issuedProfile: null, isProfilePending: true, expectedGame: UNKNOWN_GAME }),
          lineOf(10, { issuedProfile: null, expectedGame: null }),
        ],
      }),
    );

    const [late, pending, unmeasured] = section('Open');
    expect(late).toHaveTextContent(
      /^Sheet no\. 12OpenLate.*Expected gameTuesday 17 November 2026, time TBD/u,
    );
    expect(pending).toHaveTextContent(
      /^Sheet no\. 11OpenPlayer.*Expected game unknownSchedule not publishedProfile being computed$/u,
    );
    expect(unmeasured).toHaveTextContent(
      /^Sheet no\. 10OpenPlayer.*Media stormNo measured case for this type yet$/u,
    );
    await expectSoundScreen();
  });

  it('[IHM-33] [CL-ALE-12] writes one gap and one category per outcome of a closed sheet, provisional while they are', async () => {
    const outcomes = [
      { ...REFUTED, gapStatus: 'provisional' as const },
      { ...REFUTED, eventId: 72, caseId: 9, gap: 0.5, category: 'confirmed' as const },
    ];
    renderList(screenOf({ closed: [closedLine(7, { outcomes })] }));

    expect(section('Closed').map((line) => factsOf(line).slice(-4))).toStrictEqual([
      [
        [expect.stringMatching(/^Gap/u), '−0.80Provisional'],
        [expect.stringMatching(/^Category/u), 'RefutedProvisional'],
        ['Gap', '+0.50'],
        ['Category', 'Confirmed'],
      ],
    ]);
    await expectSoundScreen();
  });

  it('[IHM-33] [CL-ALE-29] shows a canceled sheet with its values at issue, or still waiting for them', () => {
    const waitingLine = canceledLine(4, { issuedProfile: null, isProfilePending: true });
    renderList(screenOf({ canceled: [canceledLine(5), waitingLine] }));

    const [valued, waiting] = section('Canceled');
    expect(valued).toHaveTextContent(/probable, increase.*High9 valid cases$/u);
    expect(waiting).toHaveTextContent(/All events dismissedProfile being computed$/u);
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of each term at its first label on the screen, whatever its section', async () => {
    const open = [lineOf(12, { issuedProfile: null }), lineOf(11), lineOf(10)];
    const empty = closedLine(8, { outcomes: [] });
    const withoutGap = closedLine(7, { outcomes: [{ ...REFUTED, gap: null, gapStatus: null }] });
    const withoutCategory = closedLine(6, { outcomes: [{ ...REFUTED, category: null }] });
    const { unmount } = renderList(
      screenOf({ open, closed: [empty, withoutGap, withoutCategory, closedLine(3)] }),
    );
    expect([labelsOf('Open'), labelsOf('Closed')]).toStrictEqual([
      [['Player', 'Type'], ['Verdict', 'Profile confidence'], []],
      [[], ['Category'], ['Gap'], []],
    ]);
    await expectSoundScreen();
    unmount();

    // The same closed sheets, the one without a category before the one without a gap.
    const view = renderList(
      screenOf({ open, closed: [empty, withoutCategory, withoutGap, closedLine(3)] }),
    );
    expect(labelsOf('Closed')).toStrictEqual([[], ['Gap'], ['Category'], []]);
    view.unmount();

    renderList(screenOf({ canceled: [canceledLine(5), canceledLine(4)] }));

    expect(labelsOf('Canceled')).toStrictEqual([
      ['Player', 'Type', 'Verdict', 'Profile confidence'],
      [],
    ]);
  });
});
