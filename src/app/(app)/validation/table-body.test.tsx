import { getNodeText, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { validationRows } from '@/lib/stats-engine';
import { assertNoBettingWords, definition } from '@/lib/wording';
import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { TableBody } from './table-body';

import type { NamedItem, RowSubject, ScreenRow } from './queries';
import type {
  EngineParams,
  Forecast,
  TableTrackedCase,
  ValidationRow,
  ValidationTableInput,
} from '@/lib/stats-engine';
import type { ComponentProps } from 'react';

type BodyProps = ComponentProps<typeof TableBody>;

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The registry's defaults. JSON gives the baseline phase as a string, which the comparison
// narrows to a BaselinePhase.
const PARAMS: EngineParams = {
  ...engineParams,
  games: {
    ...engineParams.games,
    postseasonBaseline:
      engineParams.games.postseasonBaseline === 'regular_season' ? 'regular_season' : 'postseason',
  },
};
const DISPLAY = {
  countsBelowCases: PARAMS.sensitivity.countsBelowCases,
  minTrackedCasesForAssessment: PARAMS.tracking.minTrackedCasesForAssessment,
};

// Two followed players and a withdrawn one, two validated types and a withdrawn one, invented.
const VARGA: NamedItem = { id: 'player-a', name: 'Ansel Varga' };
const CASTELL: NamedItem = { id: 'player-b', name: 'Dario Castell' };
const HELLER: NamedItem = { id: 'player-c', name: 'Bram Heller' };
const STORM: NamedItem = { id: 'media-storm', name: 'Media storm' };
const ARENA: NamedItem = { id: 'arena-change', name: 'Arena change' };
const FEUD: NamedItem = { id: 'old-feud', name: 'Old feud' };
const PLAYERS = [VARGA, CASTELL, HELLER];
const TYPES = [STORM, ARENA, FEUD];

// Instants in milliseconds: every case is created before its game, which starts at START, and
// a decision after tip-off is taken at AFTER.
const CREATED_AT = 1000;
const START = 10_000;
const AFTER = START + 500;
/** The measured outcome of a case with the final gap `normalizedGap`. */
const measuredAt = (normalizedGap: number) =>
  ({ status: 'measured', measuredGameStartAt: START, normalizedGap, gapStatus: 'final' }) as const;
const PROBABLE: Forecast = {
  source: 'player_profile',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: 0.95,
  caseCount: 12,
  profileConfidence: 'medium',
};

/** A measured tracked case of Ansel Varga's media storm, recorded in time and confirmed, unless `plan` says otherwise. */
function trackedCase(plan: Partial<TableTrackedCase> = {}): TableTrackedCase {
  return {
    caseId: 1,
    playerId: VARGA.id,
    eventTypeId: STORM.id,
    createdAt: CREATED_AT,
    expectedGameStartAt: START,
    outcome: measuredAt(1),
    frozenForecast: { state: 'frozen', forecast: PROBABLE },
    isCoOccurring: false,
    decisions: [],
    allEventsDismissedAt: null,
    ...plan,
  };
}

const casesOf = (count: number, plan: Partial<TableTrackedCase> = {}): TableTrackedCase[] =>
  Array.from({ length: count }, (_, index) => trackedCase({ caseId: index + 1, ...plan }));

/** The item of `items` that `id` names. */
function itemOf(items: readonly NamedItem[], id: string): NamedItem {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) {
    throw new Error(`No item is named ${id}.`);
  }
  return item;
}

/** What `row` is the row of; the profile of a pair is stored for the media storm alone. */
function subjectOf(row: ValidationRow): RowSubject {
  switch (row.scope) {
    case 'overall': {
      return { scope: row.scope };
    }
    case 'overall_subrow': {
      return { scope: row.scope, subrowKind: row.subrowKind };
    }
    case 'type': {
      return { scope: row.scope, type: itemOf(TYPES, row.eventTypeId) };
    }
    case 'player': {
      return { scope: row.scope, player: itemOf(PLAYERS, row.playerId) };
    }
    case 'player_type_pair': {
      return {
        scope: row.scope,
        player: itemOf(PLAYERS, row.playerId),
        type: itemOf(TYPES, row.eventTypeId),
        hasProfile: row.eventTypeId === STORM.id,
      };
    }
  }
}

/** The rows of the table that the engine computes from `trackedCases`, without a late sheet. */
function rowsOf(
  trackedCases: readonly TableTrackedCase[],
  roster: Partial<ValidationTableInput> = {},
): readonly ScreenRow[] {
  const rows = validationRows(
    {
      eventTypes: [
        { eventTypeId: STORM.id, status: 'validated' },
        { eventTypeId: ARENA.id, status: 'validated' },
        { eventTypeId: FEUD.id, status: 'withdrawn' },
      ],
      players: [
        { playerId: VARGA.id, status: 'active' },
        { playerId: CASTELL.id, status: 'paused' },
        { playerId: HELLER.id, status: 'withdrawn' },
      ],
      trackedCases,
      regroupingExits: [],
      historicalCases: [],
      ...roster,
    },
    PARAMS,
  );
  return rows.map((row) => ({ row, subject: subjectOf(row), lateSheetNumbers: [] }));
}

// One type and one player: axe reads every element of every block, closed ones included, so
// that the whole table would take it seconds.
const ONE_OF_EACH: Partial<ValidationTableInput> = {
  eventTypes: [{ eventTypeId: STORM.id, status: 'validated' }],
  players: [{ playerId: VARGA.id, status: 'active' }],
};

// One case of each of four pairs, two of them archived.
const ROWS = rowsOf([
  trackedCase(),
  trackedCase({ eventTypeId: ARENA.id }),
  trackedCase({ eventTypeId: FEUD.id }),
  trackedCase({ playerId: HELLER.id }),
]);

const bodyOf = (props: Partial<BodyProps> = {}): BodyProps => ({
  query: { playerId: null, eventTypeId: null },
  rows: ROWS,
  total: ROWS.length,
  players: PLAYERS,
  types: TYPES,
  display: DISPLAY,
  ...props,
});

/** The rows that a filter gives: the overall row and its sub-rows, then those that `isKept` lets through. */
const keptRows = (isKept: (subject: RowSubject) => boolean): readonly ScreenRow[] =>
  ROWS.filter(({ subject }) => subject.scope.startsWith('overall') || isKept(subject));

/** The region of the part of the table titled `title`. */
const part = (title: string): HTMLElement => screen.getByRole('region', { name: title });

/** The summary texts of the blocks in `container`, in their order. */
const summariesIn = (container: HTMLElement): readonly string[] =>
  within(container)
    .getAllByText(/, assessment: /u)
    .map((summary) => summary.textContent);

/** Opens the row named `name` by a click on its summary, as a person does, and gives its block. */
async function openRow(name: string): Promise<HTMLElement> {
  const isSummary = (text: string) => text.startsWith(`${name}, assessment: `);
  await userEvent.setup().click(screen.getByText(isSummary));
  const block = screen
    .getAllByRole('group')
    .find((group) => within(group).queryByText(isSummary) !== null);
  if (block === undefined) {
    throw new Error(`The table has no row ${name}.`);
  }
  return block;
}

/** The links that show in `container`: text and address. */
const linksIn = (container: HTMLElement): readonly (readonly [string, string | null])[] =>
  within(container)
    .queryAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);

/** Every text that the screen shows, each element's own text apart, as a person reads them. */
const shownTexts = (): string =>
  Array.from(screen.getAllByText(/\S/u), (element) => getNodeText(element)).join(' ');

/** Checks the state that `container` shows by the WCAG 2.2 AA rules (IHM-61) and for a betting word (IHM-35). */
async function expectAccessibleWithoutBettingWord(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  expect(() => {
    assertNoBettingWords(shownTexts());
  }).not.toThrow();
}

/** The options of `choice`: value and label. */
const optionsIn = (choice: HTMLElement) =>
  within(choice)
    .getAllByRole<HTMLOptionElement>('option')
    .map((option) => [option.value, option.textContent]);

const tooFew = (count: number): string =>
  `too few tracked cases to conclude (${String(count)} of 10)`;

describe('TableBody', () => {
  it('[IHM-35] [SUI-23] [SUI-28] [CL-SUI-11] [CL-SUI-20] shows each row as a closed block, the overall row and its sub-rows first, then the types, the players and the pairs, and the archived rows apart', () => {
    render(<TableBody {...bodyOf()} />);

    expect(summariesIn(part('Current rows'))).toStrictEqual([
      `Overall, assessment: ${tooFew(4)}`,
      `Probable profile, assessment: ${tooFew(4)}`,
      `Possible profile, assessment: ${tooFew(0)}`,
      `General trend, assessment: ${tooFew(0)}`,
      `Media storm, assessment: ${tooFew(2)}`,
      `Arena change, assessment: ${tooFew(1)}`,
      `Ansel Varga, assessment: ${tooFew(3)}`,
      `Dario Castell, assessment: ${tooFew(0)}`,
      `Ansel Varga, Media storm, assessment: ${tooFew(1)}`,
      `Ansel Varga, Arena change, assessment: ${tooFew(1)}`,
    ]);
    expect(summariesIn(part('Archived'))).toStrictEqual([
      `Old feud, assessment: ${tooFew(1)}`,
      `Bram Heller, assessment: ${tooFew(1)}`,
      `Ansel Varga, Old feud, assessment: ${tooFew(1)}`,
      `Bram Heller, Media storm, assessment: ${tooFew(1)}`,
    ]);
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toStrictEqual(['Current rows', 'Archived']);
    expect(
      screen.getAllByRole('group').filter((group) => group.hasAttribute('open')),
    ).toStrictEqual([]);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('[CL-SUI-11] shows no archived part without an archived row', () => {
    render(<TableBody {...bodyOf({ rows: ROWS.filter(({ row }) => !row.archived) })} />);

    expect(part('Current rows')).toBeVisible();
    expect(screen.queryByText('Archived')).not.toBeInTheDocument();
  });

  it('[SUI-28] [SUI-26] gives each sub-row of the overall row its assessment once it reaches the minimum', () => {
    const general: Forecast = { ...PROBABLE, source: 'general_trend' };
    const possible: Forecast = { ...PROBABLE, level: 'possible' };
    const refuted = measuredAt(0);
    const rows = rowsOf([
      ...casesOf(10),
      ...casesOf(9, { frozenForecast: { state: 'frozen', forecast: possible } }),
      ...casesOf(10, {
        frozenForecast: { state: 'frozen', forecast: general },
        outcome: refuted,
      }),
    ]);
    render(<TableBody {...bodyOf({ rows, total: rows.length })} />);

    expect(summariesIn(part('Current rows')).slice(1, 4)).toStrictEqual([
      'Probable profile, assessment: confirmed',
      `Possible profile, assessment: ${tooFew(9)}`,
      'General trend, assessment: refuted',
    ]);
  });

  it('[IHM-35] writes the figures of the rows with the parameters in force', async () => {
    const display = { countsBelowCases: 1, minTrackedCasesForAssessment: 8 };
    render(<TableBody {...bodyOf({ display })} />);

    const block = await openRow('Media storm');

    expect(block).toHaveTextContent('too few tracked cases to conclude (2 of 8)');
    expect(block).toHaveTextContent('2 of 2 (100%), 0.8 expected by chance');
  });

  it('[IHM-35] opens from a type its general trend, from a player his page, from a pair its stored profile, archived or not, and nothing from the overall rows', async () => {
    render(<TableBody {...bodyOf()} />);

    const links = new Map<string, unknown>();
    for (const name of [
      'Overall',
      'Probable profile',
      'Media storm',
      'Ansel Varga',
      'Ansel Varga, Media storm',
      'Bram Heller, Media storm',
    ]) {
      links.set(name, linksIn(await openRow(name)));
    }

    expect([...links]).toStrictEqual([
      ['Overall', []],
      ['Probable profile', []],
      ['Media storm', [['Open the general trend', '/types/media-storm/trend']]],
      ['Ansel Varga', [['Player page', '/players/player-a']]],
      [
        'Ansel Varga, Media storm',
        [['Open the profile of Media storm', '/players/player-a/profiles/media-storm']],
      ],
      [
        'Bram Heller, Media storm',
        [['Open the profile of Media storm', '/players/player-c/profiles/media-storm']],
      ],
    ]);
  });

  it('[IHM-35] shows no link for a pair whose profile is not stored, whose page would not be found', async () => {
    render(<TableBody {...bodyOf()} />);

    expect(linksIn(await openRow('Ansel Varga, Arena change'))).toStrictEqual([]);
  });

  it('[IHM-35] lists the late sheets of a row after its separate parts, in the order given, each a link to its sheet, and nothing for a row without one', async () => {
    const rows = ROWS.map((line) => ({
      ...line,
      lateSheetNumbers: line.subject.scope === 'player' ? [12, 3] : [],
    }));
    render(<TableBody {...bodyOf({ rows })} />);

    const block = await openRow('Ansel Varga');
    const sheets = within(block).getByRole('region', { name: 'Late sheets' });

    expect(within(sheets).getByRole('heading', { level: 3 })).toBeVisible();
    expect(linksIn(sheets)).toStrictEqual([
      ['Sheet no. 12', '/alerts/12'],
      ['Sheet no. 3', '/alerts/3'],
    ]);
    const separateParts = within(block).getByRole('region', { name: 'Counted apart' });
    expect(separateParts.compareDocumentPosition(sheets)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(await openRow('Media storm')).queryByText('Late sheets')).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the terms of the rows in the overall row alone, the late sheet among them', async () => {
    const rows = ROWS.map((line) => ({ ...line, lateSheetNumbers: [7] }));
    render(<TableBody {...bodyOf({ rows })} />);

    const overall = await openRow('Overall');

    expect(within(overall).getByRole('button', { name: 'Late sheets' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('lateSheet').text).id,
    );
    expect(within(overall).getByRole('button', { name: 'Assessment' })).toBeVisible();
    for (const name of [
      'Probable profile',
      'Media storm',
      'Ansel Varga, Media storm',
      'Old feud',
    ]) {
      const block = await openRow(name);
      expect(within(block).getByRole('region', { name: 'Late sheets' })).toBeVisible();
      expect(within(block).queryAllByRole('button')).toStrictEqual([]);
    }
  });

  it('[IHM-35] offers the players and the types of the table as filters, under their parameters, the choice that applies none first and selected', () => {
    render(<TableBody {...bodyOf()} />);

    const form = screen.getByRole('search', { name: 'Validation table' });
    const player = within(form).getByRole('combobox', { name: 'Player' });
    const type = within(form).getByRole('combobox', { name: 'Type' });
    expect(optionsIn(player)).toStrictEqual([
      ['', 'All players'],
      ['player-a', 'Ansel Varga'],
      ['player-b', 'Dario Castell'],
      ['player-c', 'Bram Heller'],
    ]);
    expect(optionsIn(type)).toStrictEqual([
      ['', 'All types'],
      ['media-storm', 'Media storm'],
      ['arena-change', 'Arena change'],
      ['old-feud', 'Old feud'],
    ]);
    expect([player.getAttribute('name'), type.getAttribute('name')]).toStrictEqual([
      'player',
      'type',
    ]);
    expect([player, type]).toStrictEqual(screen.getAllByDisplayValue(/^All /u));
    expect(within(form).getByRole('button', { name: 'Show the rows' })).toBeVisible();
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the player and of the type at the labels of the filter', () => {
    render(<TableBody {...bodyOf()} />);

    expect(screen.getByText(definition('followedPlayer').text)).toBeInTheDocument();
    expect(screen.getByText(definition('eventType').text)).toBeInTheDocument();
  });

  it('[IHM-35] shows no active filter and no way to clear one while none applies', () => {
    render(<TableBody {...bodyOf()} />);

    expect(screen.queryByRole('link', { name: 'Clear the filters' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Filtered by /u)).not.toBeInTheDocument();
  });

  it.each([
    {
      filter: 'a player',
      query: { playerId: VARGA.id, eventTypeId: null },
      rows: keptRows((subject) => 'player' in subject && subject.player === VARGA),
      chosen: ['Ansel Varga', 'All types'],
      text: 'Filtered by Ansel Varga: 8 of 14 rows, the overall rows included',
    },
    {
      filter: 'a player without a case',
      query: { playerId: CASTELL.id, eventTypeId: null },
      rows: keptRows((subject) => 'player' in subject && subject.player === CASTELL),
      chosen: ['Dario Castell', 'All types'],
      text: 'Filtered by Dario Castell: 5 of 14 rows, the overall rows included',
    },
    {
      filter: 'a type',
      query: { playerId: null, eventTypeId: ARENA.id },
      rows: keptRows((subject) => 'type' in subject && subject.type === ARENA),
      chosen: ['All players', 'Arena change'],
      text: 'Filtered by Arena change: 6 of 14 rows, the overall rows included',
    },
    {
      filter: 'a player and a type',
      query: { playerId: VARGA.id, eventTypeId: ARENA.id },
      rows: keptRows(
        (subject) =>
          subject.scope === 'player_type_pair' &&
          subject.player === VARGA &&
          subject.type === ARENA,
      ),
      chosen: ['Ansel Varga', 'Arena change'],
      text: 'Filtered by Ansel Varga and Arena change: 5 of 14 rows, the overall rows included',
    },
  ])(
    '[IHM-35] shows the active filter on $filter with its rows and the total, keeps the choice in the form and offers to clear it',
    ({ query, rows, chosen, text }) => {
      render(<TableBody {...bodyOf({ query, rows })} />);

      expect(screen.getByText(text)).toBeVisible();
      expect(
        screen.getAllByRole('option', { selected: true }).map((option) => option.textContent),
      ).toStrictEqual(chosen);
      expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
        'href',
        '/validation',
      );
      expect(screen.queryByText(/have no row together yet/u)).not.toBeInTheDocument();
    },
  );

  it('[IHM-35] [IHM-56] [IHM-61] says that a player and a type have no row together, under the overall rows, which stay, accessibly and without a betting word', async () => {
    const query = { playerId: CASTELL.id, eventTypeId: STORM.id };
    const { container } = render(<TableBody {...bodyOf({ query, rows: keptRows(() => false) })} />);

    expect(
      screen.getByText(
        'Filtered by Dario Castell and Media storm: 4 of 14 rows, the overall rows included',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Dario Castell and Media storm have no row together yet: one appears with their first tracked case.',
      ),
    ).toBeVisible();
    expect(summariesIn(part('Current rows'))).toHaveLength(4);
    await expectAccessibleWithoutBettingWord(container);
  });

  it.each([
    { state: 'no tracked case', cases: [] },
    {
      state: 'only cases that await their game or cannot be measured',
      cases: (['awaiting_game', 'not_measurable'] as const).map((status) =>
        trackedCase({ outcome: { status, measuredGameStartAt: null }, frozenForecast: null }),
      ),
    },
  ])(
    '[IHM-56] [IHM-35] [IHM-61] says why the table is empty and what fills it with $state, above its rows of zero cases, accessibly and without a betting word',
    async ({ cases }) => {
      const rows = rowsOf(cases, ONE_OF_EACH);
      const { container } = render(<TableBody {...bodyOf({ rows })} />);

      expect(
        screen.getByRole('heading', { level: 2, name: 'No measured tracked case yet' }),
      ).toBeVisible();
      expect(
        screen.getByText(
          'The table fills by itself: detection or the calendar gives a followed player a new event, and his next game measures its case.',
        ),
      ).toBeVisible();
      expect(summariesIn(part('Current rows'))[0]).toBe(`Overall, assessment: ${tooFew(0)}`);
      await expectAccessibleWithoutBettingWord(container);
    },
  );

  const decided = (effect: 'exit' | 'entry' | 'measured_game_change') =>
    trackedCase({
      decisions: [
        {
          effect,
          decidedAt: AFTER,
          replacedGameStartAt: effect === 'measured_game_change' ? START : null,
        },
      ],
    });
  it.each([
    { place: 'in the testing set with a forecast', shown: trackedCase() },
    {
      place: 'in the testing set without a forecast',
      shown: trackedCase({ frozenForecast: null }),
    },
    {
      place: 'in the late-forecast part',
      shown: trackedCase({ frozenForecast: { state: 'late', forecast: PROBABLE } }),
    },
    { place: 'recorded after tip-off', shown: trackedCase({ createdAt: AFTER }) },
    {
      place: 'excluded',
      shown: trackedCase({
        outcome: { ...measuredAt(1), status: 'excluded' },
      }),
    },
    { place: 'taken out after tip-off', shown: decided('exit') },
    { place: 'brought in after tip-off', shown: decided('entry') },
    { place: 'moved to another game after tip-off', shown: decided('measured_game_change') },
  ])('[IHM-56] does not call the table empty with one case $place', ({ shown }) => {
    render(<TableBody {...bodyOf({ rows: rowsOf([shown]) })} />);

    expect(screen.queryByText('No measured tracked case yet')).not.toBeInTheDocument();
  });

  it('[CA-SUI-19] [IHM-35] with every row refuted, proposes no stop and links to nothing but the pages of the rows', () => {
    const rows = rowsOf(casesOf(10, { outcome: measuredAt(-1) }), ONE_OF_EACH);
    const { container } = render(<TableBody {...bodyOf({ rows, total: rows.length })} />);

    expect(within(container).getAllByText(/, assessment: refuted$/u)).toHaveLength(5);
    expect(container).not.toHaveTextContent(
      /\b(?:stop|pause|withdraw|give up|abandon|switch off|turn off|disable|recommend)/iu,
    );
    expect(linksIn(container).map(([text]) => text)).toStrictEqual([
      'Open the general trend',
      'Player page',
      'Open the profile of Media storm',
    ]);
  });

  it.each([
    { state: 'closed', opened: [] },
    { state: 'open', opened: ['Overall', 'Bram Heller, Media storm'] },
  ])(
    '[IHM-61] [IHM-35] passes the WCAG 2.2 AA rules and holds no betting word with its rows $state',
    async ({ opened }) => {
      // One archived pair, with late sheets, under a filter.
      const rows = rowsOf([trackedCase({ playerId: HELLER.id })]).map((line) => ({
        ...line,
        lateSheetNumbers: [12, 3],
      }));
      const query = { playerId: HELLER.id, eventTypeId: null };
      const { container } = render(<TableBody {...bodyOf({ rows, query })} />);
      for (const name of opened) {
        await openRow(name);
      }

      expect(part('Archived')).toBeVisible();
      await expectAccessibleWithoutBettingWord(container);
    },
  );
});
