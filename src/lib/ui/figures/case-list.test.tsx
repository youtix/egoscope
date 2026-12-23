import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { CaseList } from './case-list';

import type { CaseListGroup, CaseListItem, CaseListProps } from './case-list';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const PATH = '/players/5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f/profiles/media-storm';
type Path = typeof PATH;
type CasePath = `/cases/${string}`;

// The definition of a valid case, glossary section 7.7.
const VALID_CASE_DEFINITION =
  'A measured case whose normalized gap is computed with no doubtful-case criterion met; only valid cases enter a verdict.';

/** A valid case of two grouped events, with every fact and mark a case can carry. */
const VALID: CaseListItem<CasePath> = {
  key: '12',
  href: '/cases/12',
  events: [
    { key: '40', when: '11/11/2026', description: 'A storm over his comments on the coach' },
    { key: '41', when: '12/11/2026, 09:30', description: 'The storm reaches a second outlet' },
  ],
  facts: [
    { key: 'origin', label: { text: 'Origin' }, values: ['Historical'], marks: [] },
    {
      key: 'referenceInstant',
      label: { text: 'Reference instant', term: 'referenceInstant', plain: false },
      values: ['12/11/2026, 09:30'],
      marks: ['uncertain precedence'],
    },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: false },
      values: ['13/11/2026, 01:30 — 12/11 in the US', 'against Harbor City Gulls'],
      marks: [],
    },
    {
      key: 'baseline',
      label: { text: 'Season baseline', term: 'seasonBaseline', plain: false },
      values: ['2026-27', 'Regular season'],
      marks: ['Provisional', 'partial'],
    },
  ],
  gap: {
    label: { text: 'Gap', term: 'normalizedGap', plain: false },
    value: 1.234,
    marks: ['Provisional'],
  },
};

/** An excluded case with its criteria, its labels plain after the valid case's. */
const EXCLUDED: CaseListItem<CasePath> = {
  key: '13',
  href: '/cases/13',
  events: [{ key: '42', when: '20/11/2026', description: 'Questions about his contract' }],
  facts: [
    { key: 'origin', label: { text: 'Origin' }, values: ['Tracked'], marks: [] },
    {
      key: 'criteria',
      label: { text: 'Criteria met' },
      values: ['Unusual stakes', 'Excluded by you'],
      marks: [],
    },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: true },
      values: ['22/11/2026, time TBD'],
      marks: [],
    },
  ],
  gap: null,
};

/** A group of `cases`, counted. */
const groupOf = (
  key: string,
  heading: string,
  cases: readonly CaseListItem<CasePath>[],
): CaseListGroup<CasePath> => ({
  key,
  heading: { text: heading },
  count: String(cases.length),
  empty: 'No case in this group.',
  cases,
});

/** The list with `groups`, unfiltered, unless `overrides` say otherwise. */
function listOf(
  groups: readonly CaseListGroup<CasePath>[],
  overrides: Partial<CaseListProps<Path, CasePath>> = {},
): CaseListProps<Path, CasePath> {
  return {
    heading: { text: 'Cases', term: 'case', plain: false },
    filter: {
      label: 'Cases by origin',
      path: PATH,
      fields: [
        {
          kind: 'choice',
          name: 'origin',
          label: 'Origin',
          options: [
            { value: '', label: 'Every origin' },
            { value: 'tracked', label: 'Tracked' },
          ],
          value: '',
        },
      ],
      applyLabel: 'Show the cases',
    },
    filterStatus: null,
    notice: 'The source rounds minutes to the nearest minute.',
    groups,
    openLabel: 'Open the case',
    noMatch: null,
    ...overrides,
  };
}

// The four groups, the valid cases' heading naming its term.
const FILLED: readonly CaseListGroup<CasePath>[] = [
  {
    ...groupOf('measured', 'Valid cases', [VALID]),
    heading: { text: 'Valid cases', term: 'validCase' },
  },
  groupOf('excluded', 'Excluded cases', [EXCLUDED]),
  groupOf('notMeasurable', 'Cases not measurable', []),
  groupOf('awaitingGame', 'Cases awaiting their game', []),
];

// The four groups once a filter leaves no case, each said empty.
const EMPTIED: readonly CaseListGroup<CasePath>[] = FILLED.map((group) => ({
  ...group,
  heading: { text: group.heading.text },
  count: '0',
  cases: [],
}));

const NO_MATCH: NonNullable<CaseListProps<Path, CasePath>['noMatch']> = {
  title: 'No case of this origin',
  reason: 'No case has the origin you chose. Clear the filters to see every case.',
  clearLabel: 'Clear the filters',
  clearHref: PATH,
};

/** The group, a region named by its heading, whose name starts with `name`, before its count. */
const groupNamed = (name: string): HTMLElement =>
  screen.getByRole('region', { name: new RegExp(`^${name}`, 'u') });

/** How many times each text shows, whole, in `group`. */
const countsIn = (group: HTMLElement, texts: readonly string[]): readonly number[] =>
  texts.map((text) => within(group).queryAllByText(text).length);

describe('CaseList', () => {
  it('[SEN-40] [IHM-24] [IHM-46] shows each case with its events, its origin in full, its facts and marks, its gap linked to its page and the link that opens it', () => {
    render(<CaseList {...listOf(FILLED)} />);
    const group = groupNamed('Valid cases');
    const valid = within(group);

    expect(valid.getAllByRole('listitem').map((item) => item.textContent)).toContain(
      '11/11/2026A storm over his comments on the coach',
    );
    expect(
      countsIn(group, [
        'The storm reaches a second outlet',
        'Historical',
        'uncertain precedence',
        'against Harbor City Gulls',
        'partial',
        'Provisional',
      ]),
    ).toStrictEqual([1, 1, 1, 1, 1, 2]);
    expect(valid.getByRole('link', { name: '+1.23' })).toHaveAttribute('href', '/cases/12');
    expect(valid.getByRole('link', { name: 'Open the case' })).toHaveAttribute('href', '/cases/12');
  });

  it('[SEN-40] [IHM-24] shows an excluded case with its criteria, without a gap', () => {
    render(<CaseList {...listOf(FILLED)} />);
    const group = groupNamed('Excluded cases');
    const excluded = within(group);

    expect(countsIn(group, ['Unusual stakes', 'Excluded by you', 'Tracked', 'Gap'])).toStrictEqual([
      1, 1, 1, 0,
    ]);
    expect(excluded.getByRole('link', { name: 'Open the case' })).toHaveAttribute(
      'href',
      '/cases/13',
    );
  });

  it('[IHM-24] [IHM-48] [CA-IHM-11] shows every group under its heading and count, and says so of an empty group', () => {
    const plain = FILLED.map((group) => ({ ...group, heading: { text: group.heading.text } }));
    render(<CaseList {...listOf(plain)} />);

    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Valid cases1',
      'Excluded cases1',
      'Cases not measurable0',
      'Cases awaiting their game0',
    ]);
    expect(
      within(groupNamed('Cases not measurable')).getByText('No case in this group.'),
    ).toBeVisible();
    expect(
      within(groupNamed('Excluded cases')).queryByText('No case in this group.'),
    ).not.toBeInTheDocument();
  });

  it('[CL-STA-06] states once that the source rounds minutes', () => {
    render(<CaseList {...listOf(FILLED)} />);

    expect(screen.getAllByText('The source rounds minutes to the nearest minute.')).toHaveLength(1);
  });

  it('[IHM-46] offers the filter by origin, and while one applies, the cases it leaves of the total', () => {
    const { rerender } = render(<CaseList {...listOf(FILLED)} />);
    const filter = screen.getByRole('search', { name: 'Cases by origin' });

    expect(filter).toHaveFormValues({ origin: '' });
    expect(within(filter).getByRole('button', { name: 'Show the cases' })).toBeVisible();
    expect(screen.queryByText('1 "Tracked" case of 2')).not.toBeInTheDocument();

    rerender(<CaseList {...listOf(FILLED, { filterStatus: '1 "Tracked" case of 2' })} />);
    expect(screen.getByText('1 "Tracked" case of 2')).toBeVisible();
  });

  it('[IHM-56] [IHM-46] [IHM-48] says why a filter that leaves no case empties the list, and offers the way back, above the four groups, each said empty', () => {
    render(
      <CaseList
        {...listOf(EMPTIED, { filterStatus: '0 "Tracked" cases of 2', noMatch: NO_MATCH })}
      />,
    );

    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'No case of this origin',
      'Valid cases0',
      'Excluded cases0',
      'Cases not measurable0',
      'Cases awaiting their game0',
    ]);
    expect(screen.getByText(NO_MATCH.reason)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute('href', PATH);
    expect(screen.getAllByText('No case in this group.')).toHaveLength(4);
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of a term from each label that is not plain, and writes a plain one as text', async () => {
    render(<CaseList {...listOf(FILLED)} />);

    expect(screen.getAllByRole('button', { name: 'Measured game' })).toHaveLength(1);
    expect(screen.getAllByText('Measured game')).toHaveLength(2);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Cases' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Valid cases' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(VALID_CASE_DEFINITION).id,
    );
  });

  it('fits the outline of its screen: its groups one level below its own heading', () => {
    const { rerender } = render(<CaseList {...listOf(FILLED)} />);
    expect(screen.getByRole('heading', { level: 2, name: /^Cases/u })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(4);

    rerender(<CaseList {...listOf(FILLED, { headingLevel: 'h3' })} />);
    expect(screen.getByRole('heading', { level: 3, name: /^Cases/u })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 4 })).toHaveLength(4);
  });

  it('fits the outline of its screen: the reason of a filter that leaves no case at the level of its groups', () => {
    render(<CaseList {...listOf(EMPTIED, { headingLevel: 'h3', noMatch: NO_MATCH })} />);

    expect(screen.getByRole('heading', { level: 4, name: 'No case of this origin' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 4 })).toHaveLength(5);
  });

  it.each([
    ['filled', listOf(FILLED)],
    [
      'with every group empty',
      listOf(FILLED.map((group) => ({ ...group, count: '0', cases: [] }))),
    ],
    [
      'filtered to no case',
      listOf(EMPTIED, { filterStatus: '0 "Tracked" cases of 2', noMatch: NO_MATCH }),
    ],
  ])(
    '[IHM-61] passes the WCAG 2.2 AA rules and writes no betting word, %s',
    async (_state, props) => {
      const { container } = render(<CaseList {...props} />);

      assertNoBettingWords(container.textContent);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
