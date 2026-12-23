import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { IllustrationSources, SheetFacts } from './sheet-facts';

import type { IllustrationSource, TypeDetail } from '@/lib/taxonomy';

const ZONE = 'Europe/Paris';
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Tuesday 3 November 2026, 09:15 in Paris, and Wednesday 25 November 2026, 10:30.
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 3, 8, 15));
const VALIDATED_AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const HARD_RISK =
  'The events found will mostly be those people remember, often because a big game followed, which threatens exhaustive counting.';

// A validated research type, its sheet complete, which each test changes where it needs to.
const TYPE: TypeDetail = {
  id: 'sideline-dispute',
  status: 'validated',
  origin: 'exploration',
  createdAt: CREATED_AT,
  currentVersionNumber: 1,
  calendarDerivation: null,
  switchedOffCriterion: null,
  rejectionReason: null,
  rejectionComment: null,
  withdrawalReasonKind: null,
  withdrawalReason: null,
  noFitReason: null,
  rowVersion: 3,
  sheet: {
    name: 'Sideline dispute',
    definition: 'A public argument between a player and his coach during a game.',
    inclusionCriteria: 'Two outlets or more report the argument.',
    exclusionCriteria: 'A routine talk on the bench.',
    datingRule: 'The day of the game of the argument.',
    knownInAdvance: false,
    genericExample: 'Player A argues with his coach in a timeout.',
    documentationDifficulty: 'medium',
    cautionNotes: null,
    isIntimateSubject: false,
    coverageThresholdOutlets: null,
    coverageThresholdDays: null,
  },
  mergedInto: null,
  mergedFrom: [],
  splitFrom: null,
  splitInto: [],
  transitions: [{ at: VALIDATED_AT, from: 'proposed', to: 'validated' }],
  occurrenceCount: 0,
  illustrationSources: [],
};

type Fact = readonly [string | null, string | null];

/** The facts shown, each as its label and the text of its value: the label alone of a glossary term. */
function facts(): readonly Fact[] {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index): Fact => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

/** The value of the fact labeled `term`. */
function factOf(term: string): string | null {
  return facts().find(([label]) => label === term)?.[1] ?? null;
}

/** What React writes to the console during the test, such as two items of a list under one key. */
function reactErrorsOfTest() {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  onTestFinished(() => {
    consoleError.mockRestore();
  });
  return consoleError;
}

describe('SheetFacts', () => {
  it('[TAX-01] [TAX-10] [IHM-15] shows every element of the sheet in its order, an empty one as None, and the dated changes of status', async () => {
    const { container } = render(<SheetFacts type={TYPE} zone={ZONE} />);

    expect(facts()).toStrictEqual([
      ['Name', 'Sideline dispute'],
      ['Identifier', 'sideline-dispute'],
      ['Status', 'Validated'],
      ['Origin', 'Exploration'],
      ['Created', 'Tue 3 Nov 2026, 09:15'],
      ['Status changes', 'Proposed to Validated, Wed 25 Nov 2026, 10:30'],
      ['Definition', 'A public argument between a player and his coach during a game.'],
      ['Inclusion criteria', 'Two outlets or more report the argument.'],
      ['Exclusion criteria', 'A routine talk on the bench.'],
      ['Dating rule', 'The day of the game of the argument.'],
      ['Coverage threshold, outlets', 'None'],
      ['Coverage threshold, days', 'None'],
      ['Example', 'Player A argues with his coach in a timeout.'],
      ['Documentation difficulty', 'Medium'],
      ['Caution notes', 'None'],
      ['Intimate subject', 'No'],
      ['Criterion switched off', 'None'],
    ]);
    expect(screen.getByRole('button', { name: 'Dating rule' })).toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[TAX-01] shows a proposal with no element yet as None, and its first status alone', () => {
    render(
      <SheetFacts
        type={{
          ...TYPE,
          status: 'proposed',
          sheet: {
            ...TYPE.sheet,
            definition: null,
            inclusionCriteria: null,
            exclusionCriteria: null,
            datingRule: null,
            genericExample: null,
            documentationDifficulty: null,
          },
          transitions: [{ at: CREATED_AT, from: null, to: 'proposed' }],
        }}
        zone={ZONE}
      />,
    );

    expect(facts()).toMatchObject([
      ['Name', 'Sideline dispute'],
      ['Identifier', 'sideline-dispute'],
      ['Status', 'Proposed'],
      ['Origin', 'Exploration'],
      ['Created', 'Tue 3 Nov 2026, 09:15'],
      ['Status changes', 'Proposed, Tue 3 Nov 2026, 09:15'],
      ['Definition', 'None'],
      ['Inclusion criteria', 'None'],
      ['Exclusion criteria', 'None'],
      ['Dating rule', 'None'],
      ['Coverage threshold, outlets', 'None'],
      ['Coverage threshold, days', 'None'],
      ['Example', 'None'],
      ['Documentation difficulty', 'None'],
      ['Caution notes', 'None'],
      ['Intimate subject', 'No'],
      ['Criterion switched off', 'None'],
    ]);
  });

  it('[TAX-10] says None when no change of status is recorded', () => {
    render(<SheetFacts type={{ ...TYPE, transitions: [] }} zone={ZONE} />);

    expect(factOf('Status changes')).toBe('None');
  });

  it('[TAX-10] shows two changes of status recorded at the same instant, each on its line', () => {
    const reactErrors = reactErrorsOfTest();
    render(
      <SheetFacts
        type={{
          ...TYPE,
          transitions: [
            { at: VALIDATED_AT, from: 'proposed', to: 'rejected' },
            { at: VALIDATED_AT, from: 'rejected', to: 'proposed' },
          ],
        }}
        zone={ZONE}
      />,
    );

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Proposed to Rejected, Wed 25 Nov 2026, 10:30',
      'Rejected to Proposed, Wed 25 Nov 2026, 10:30',
    ]);
    expect(reactErrors).not.toHaveBeenCalled();
  });

  it('[TAX-01] [CL-TAX-20] marks a dating rule known in advance alone, when no calendar gives its dates', () => {
    render(
      <SheetFacts type={{ ...TYPE, sheet: { ...TYPE.sheet, knownInAdvance: true } }} zone={ZONE} />,
    );

    expect(factOf('Dating rule')).toBe('The day of the game of the argument.Known in advance');
  });

  it('[TAX-01] [CL-TAX-20] marks the dating rule known in advance and derived from the calendar, and writes the other elements given', () => {
    render(
      <SheetFacts
        type={{
          ...TYPE,
          calendarDerivation: 'birthday',
          switchedOffCriterion: 'injury_return',
          sheet: {
            ...TYPE.sheet,
            knownInAdvance: true,
            cautionNotes: 'Mind the rivalry games.',
            isIntimateSubject: true,
            coverageThresholdOutlets: 3,
            coverageThresholdDays: 2,
          },
        }}
        zone={ZONE}
      />,
    );

    expect(factOf('Dating rule')).toBe(
      'The day of the game of the argument.Known in advancederived from the calendar',
    );
    expect([
      factOf('Coverage threshold, outlets'),
      factOf('Coverage threshold, days'),
      factOf('Caution notes'),
      factOf('Intimate subject'),
      factOf('Criterion switched off'),
    ]).toStrictEqual(['3', '2', 'Mind the rivalry games.', 'Yes', 'Return from injury']);
  });

  it.each([
    ['easy', 'Easy'],
    ['medium', 'Medium'],
  ] as const)(
    '[TAX-08] shows the documentation difficulty %s without the risk of a hard type',
    (difficulty, shown) => {
      render(
        <SheetFacts
          type={{ ...TYPE, sheet: { ...TYPE.sheet, documentationDifficulty: difficulty } }}
          zone={ZONE}
        />,
      );

      expect(factOf('Documentation difficulty')).toBe(shown);
      expect(screen.queryByText(HARD_RISK)).not.toBeInTheDocument();
    },
  );

  it('[TAX-08] shows a hard type with the risk it carries for exhaustive counting', () => {
    render(
      <SheetFacts
        type={{ ...TYPE, sheet: { ...TYPE.sheet, documentationDifficulty: 'hard' } }}
        zone={ZONE}
      />,
    );

    expect(factOf('Documentation difficulty')).toBe(`Hard${HARD_RISK}`);
  });

  it('[TAX-13] [CL-TAX-11] shows the reason of a rejection and its comment, None without one', () => {
    const { rerender } = render(
      <SheetFacts
        type={{
          ...TYPE,
          status: 'rejected',
          rejectionReason: 'duplicate_of_existing_type',
          rejectionComment: 'Same as the media storm.',
        }}
        zone={ZONE}
      />,
    );

    expect(facts().slice(-2)).toStrictEqual([
      ['Reason', 'Duplicate of an existing type'],
      ['Comment', 'Same as the media storm.'],
    ]);

    rerender(
      <SheetFacts
        type={{ ...TYPE, status: 'rejected', rejectionReason: 'not_clean' }}
        zone={ZONE}
      />,
    );

    expect(facts().slice(-2)).toStrictEqual([
      ['Reason', 'Not clean'],
      ['Comment', 'None'],
    ]);
  });

  it('[TAX-31] [SEN-19] [CL-TAX-11] shows a withdrawn type archived, with the reason the owner typed', () => {
    render(
      <SheetFacts
        type={{
          ...TYPE,
          status: 'withdrawn',
          withdrawalReasonKind: 'entered',
          withdrawalReason: 'Covered by the media storm.',
        }}
        zone={ZONE}
      />,
    );

    expect(factOf('Status')).toBe('WithdrawnArchived');
    expect(facts().at(-1)).toStrictEqual(['Reason', 'Covered by the media storm.']);
  });

  it('[CL-TAX-11] shows None for a withdrawal whose typed reason is missing', () => {
    render(
      <SheetFacts
        type={{ ...TYPE, status: 'withdrawn', withdrawalReasonKind: 'entered' }}
        zone={ZONE}
      />,
    );

    expect(facts().at(-1)).toStrictEqual(['Reason', 'None']);
  });

  it('[CL-TAX-11] writes the withdrawal of a merge as "Merged into" its type, with a link to its sheet', () => {
    render(
      <SheetFacts
        type={{
          ...TYPE,
          status: 'withdrawn',
          withdrawalReasonKind: 'merged_into',
          mergedInto: { id: 'media-storm', name: 'Media storm' },
        }}
        zone={ZONE}
      />,
    );

    const reason = screen.getAllByRole('definition').at(-1);
    expect(reason).toHaveTextContent('Merged into Media storm');
    expect(
      within(reason ?? document.body)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([['Media storm', '/types/media-storm']]);
  });

  it('[CL-TAX-11] [CL-TAX-20] writes the withdrawal of a split as "Split into" its types, joined, with a link to each sheet', () => {
    render(
      <SheetFacts
        type={{
          ...TYPE,
          status: 'withdrawn',
          withdrawalReasonKind: 'split_into',
          splitInto: [
            { id: 'public-feud', name: 'Public feud' },
            { id: 'locker-room-feud', name: 'Locker-room feud' },
          ],
        }}
        zone={ZONE}
      />,
    );

    const reason = screen.getAllByRole('definition').at(-1);
    expect(
      within(reason ?? document.body).getByText('Split into Public feud, Locker-room feud'),
    ).toBeVisible();
    expect(
      within(reason ?? document.body)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Public feud', '/types/public-feud'],
      ['Locker-room feud', '/types/locker-room-feud'],
    ]);
  });

  it('[CL-TAX-11] writes a merge whose type is gone from the reads as its typed reason', () => {
    render(
      <SheetFacts
        type={{ ...TYPE, status: 'withdrawn', withdrawalReasonKind: 'merged_into' }}
        zone={ZONE}
      />,
    );

    expect(facts().at(-1)).toStrictEqual(['Reason', 'None']);
  });
});

describe('IllustrationSources', () => {
  const sources: readonly IllustrationSource[] = [
    {
      url: 'https://sports.example.net/timeout',
      outlet: 'Example Sports',
      title: 'A heated timeout',
      publicationDate: {
        on: toIsoDate('2026-10-15'),
        at: toEpochMs(Date.UTC(2026, 9, 15, 18, 30)),
        offsetMinutes: -240,
      },
    },
    {
      url: 'https://news.example.org/sideline',
      outlet: null,
      title: null,
      publicationDate: { on: toIsoDate('2026-10-14'), at: null },
    },
  ];

  it('[TAX-03] [CL-TAX-16] [CL-IHM-04] shows each source in its stored order: its link, its outlet and title when it has them, and its date, with its time in the owner zone when it has one', async () => {
    const { container } = render(<IllustrationSources sources={sources} zone={ZONE} />);

    expect(
      screen.getAllByRole('listitem').map((item) =>
        within(item)
          .getAllByRole('term')
          .map((term, index) => [
            term.textContent,
            within(item).getAllByRole('definition')[index]?.textContent,
          ]),
      ),
    ).toStrictEqual([
      [
        ['Link', 'https://sports.example.net/timeout'],
        ['Outlet', 'Example Sports'],
        ['Title', 'A heated timeout'],
        ['Published', 'Thu 15 Oct 2026, 20:30'],
      ],
      [
        ['Link', 'https://news.example.org/sideline'],
        ['Published', 'Wed 14 Oct 2026'],
      ],
    ]);
    expect(screen.getByRole('link', { name: 'https://news.example.org/sideline' })).toHaveAttribute(
      'href',
      'https://news.example.org/sideline',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[TAX-03] shows two sources of one address, which an exploration may cite twice, each with its facts', () => {
    const reactErrors = reactErrorsOfTest();
    const [, source] = sources;
    render(
      <IllustrationSources
        sources={source === undefined ? [] : [source, { ...source, outlet: 'Example Daily' }]}
        zone={ZONE}
      />,
    );

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Linkhttps://news.example.org/sidelinePublishedWed 14 Oct 2026',
      'Linkhttps://news.example.org/sidelineOutletExample DailyPublishedWed 14 Oct 2026',
    ]);
    expect(reactErrors).not.toHaveBeenCalled();
  });
});
