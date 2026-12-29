import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { ResponsePreview } from './response-preview';
import { pickField, tickField } from './schema';

import type { TargetProposal } from './actions';
import type { ProposedType } from '@/lib/ai-exchange';
import type { ExplorationPreview, PreviewedType } from '@/lib/taxonomy';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const FEUD: ProposedType = {
  canBecomeProposal: true,
  name: 'Locker room feud',
  definition: 'A public dispute between two teammates.',
  inclusionCriteria: 'A national outlet names both players.',
  exclusionCriteria: undefined,
  datingRule: 'The day of the first report.',
  knownInAdvance: false,
  genericExample: undefined,
  documentationDifficulty: 'medium',
  possibleOverlaps: ['Conflict between players covers an argument during a game.'],
  illustrationSources: [],
  missingElements: ['exclusion_criteria', 'generic_example'],
  citationMarkers: [],
};
const NAMELESS: ProposedType = {
  canBecomeProposal: false,
  name: undefined,
  definition: undefined,
  inclusionCriteria: undefined,
  exclusionCriteria: undefined,
  datingRule: undefined,
  knownInAdvance: undefined,
  genericExample: 'Player A skips practice.',
  documentationDifficulty: undefined,
  possibleOverlaps: undefined,
  illustrationSources: undefined,
  missingElements: [],
  citationMarkers: [],
};
const FEUD_PREVIEWED: PreviewedType = {
  proposedType: FEUD,
  possibleDuplicates: [
    {
      closeness: 'both',
      other: {
        kind: 'type',
        id: 'teammate-conflict',
        name: 'Conflict between players',
        definition: null,
        status: 'validated',
      },
    },
    {
      closeness: 'names',
      other: { kind: 'proposed_type', position: 2, name: undefined, definition: 'A rift.' },
    },
  ],
  illustrationSources: {
    kept: [
      {
        position: 1,
        url: 'https://www.example.com/news/feud',
        cleanedUrl: 'https://www.example.com/news/feud',
        outlet: 'Hoops Daily Ledger',
        title: 'A feud',
        publicationDate: { kind: 'date', on: '2026-11-10' },
        dateWarning: undefined,
      },
    ],
    warnings: [
      { kind: 'source_dropped', position: 2, cause: 'disallowed_domain' },
      { kind: 'source_outlet_or_title_missing', position: 3 },
    ],
  },
};
const PREVIEW: ExplorationPreview = {
  proposedTypes: [
    FEUD_PREVIEWED,
    {
      proposedType: NAMELESS,
      possibleDuplicates: [],
      illustrationSources: { kept: [], warnings: [] },
    },
  ],
  warnings: [
    {
      kind: 'format_or_version_missing',
      message: 'Format or version missing: version 1.0 assumed',
    },
  ],
};
const PROPOSAL: TargetProposal = {
  id: 'public-humiliation',
  version: 3,
  sheet: {
    name: 'Public humiliation',
    definition: 'A public mockery of the player.',
    inclusionCriteria: null,
    exclusionCriteria: null,
    datingRule: null,
    knownInAdvance: false,
    genericExample: null,
    documentationDifficulty: 'easy',
    cautionNotes: null,
    isIntimateSubject: false,
    coverageThresholdOutlets: null,
    coverageThresholdDays: null,
  },
};

/** Which of `texts` the element shows, in the order given. */
const shownIn = (element: HTMLElement, texts: readonly string[]): readonly string[] =>
  texts.filter((text) => within(element).queryAllByText(text).length > 0);

/** The names of the boxes in `element`, each with whether it is ticked. */
const boxesIn = (element: HTMLElement): readonly (readonly [string, boolean])[] =>
  within(element)
    .queryAllByRole('checkbox')
    .map((box) => [box.getAttribute('name') ?? '', box.matches(':checked')]);

// A proposed type whose sheet is complete, with no possible overlap.
const COMPLETE: ProposedType = {
  ...FEUD,
  exclusionCriteria: 'A dispute that stays inside the locker room.',
  genericExample: 'Player A and player B trade words in the press.',
  possibleOverlaps: [],
  missingElements: [],
};
const ALONE: PreviewedType = {
  proposedType: COMPLETE,
  possibleDuplicates: [],
  illustrationSources: { kept: [], warnings: [] },
};
const ASSUMED = 'Format or version missing: version 1.0 assumed';

/** The terms "Dating rule" in `element` that open the definition, the first of the screen. */
const definedDatingRules = (element: HTMLElement): number =>
  within(element).queryAllByRole('button', { name: 'Dating rule' }).length;

const FEUD_TEXTS = [
  'A proposal with missing elements can be created, but validated only once its sheet is complete.',
  'Conflict between players covers an argument during a game.',
  'Close names and definitions',
  'Close names',
  'This proposed type',
  'Existing type',
  'Validated',
  'No definition',
  'A rift.',
  'https://www.example.com/news/feud',
  'Source 2 dropped: Disallowed domain',
  'Outlet or title missing in source 3',
];
const NAMELESS_TEXTS = [
  'This type has no name, so it cannot become a proposal.',
  'No possible duplicate.',
  'No illustration source.',
  'Player A skips practice.',
];

describe('ResponsePreview', () => {
  it('[TAX-17] [CL-TAX-04] [CL-TAX-05] shows each proposed type with its box, missing elements, duplicates side by side and sources', async () => {
    render(
      <ResponsePreview
        preview={PREVIEW}
        proposal={null}
        chosen={[tickField(1)]}
        isSheetAbove={false}
      />,
    );

    expect(
      shownIn(document.body, ['Preview', 'Format or version missing: version 1.0 assumed']),
    ).toHaveLength(2);
    const feud = screen.getByRole('region', { name: 'Proposed type 1' });
    const nameless = screen.getByRole('region', { name: 'Proposed type 2' });
    const missing = within(feud)
      .getAllByRole('definition')
      .find((details) => details.previousElementSibling?.textContent === 'Missing elements');
    const missingItems = missing === undefined ? [] : within(missing).getAllByRole('listitem');
    expect(missingItems.map((item) => item.textContent)).toStrictEqual([
      'Exclusion criteria',
      'Example',
    ]);
    expect([
      shownIn(feud, [...FEUD_TEXTS, 'Copy into the proposal']),
      boxesIn(feud),
      shownIn(nameless, NAMELESS_TEXTS),
      boxesIn(nameless),
    ]).toStrictEqual([FEUD_TEXTS, [[tickField(1), true]], NAMELESS_TEXTS, []]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] shows the response beside the targeted proposal, with a box for each element it may take over', async () => {
    render(
      <ResponsePreview
        preview={PREVIEW}
        proposal={PROPOSAL}
        chosen={[pickField(1, 'definition')]}
        isSheetAbove={false}
      />,
    );

    const proposal = screen.getByRole('region', { name: 'Public humiliation' });
    expect(within(proposal).getByRole('heading', { name: /Proposal/u })).toBeVisible();
    expect(shownIn(proposal, ['A public mockery of the player.', 'Easy'])).toHaveLength(2);
    const feud = screen.getByRole('region', { name: 'Proposed type 1' });
    expect(boxesIn(feud)).toStrictEqual([
      [tickField(1), false],
      [pickField(1, 'name'), false],
      [pickField(1, 'definition'), true],
      [pickField(1, 'inclusionCriteria'), false],
      [pickField(1, 'datingRule'), false],
      [pickField(1, 'knownInAdvance'), false],
      [pickField(1, 'documentationDifficulty'), false],
      [pickField(1, 'illustrationSources'), false],
    ]);
    expect(boxesIn(screen.getByRole('region', { name: 'Proposed type 2' }))).toStrictEqual([
      [pickField(2, 'genericExample'), false],
    ]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] says that the AI proposed no type', async () => {
    render(
      <ResponsePreview
        preview={{ proposedTypes: [], warnings: [] }}
        proposal={null}
        chosen={[]}
        isSheetAbove={false}
      />,
    );

    expect(
      shownIn(document.body, [
        'The AI proposed no type, so there is nothing to create. Generate the prompt again to run another exploration.',
        'About the whole response',
      ]),
    ).toStrictEqual([
      'The AI proposed no type, so there is nothing to create. Generate the prompt again to run another exploration.',
    ]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] shows a complete type without the note of an incomplete one or overlaps, and each warning once', async () => {
    render(
      <ResponsePreview
        preview={{
          proposedTypes: [ALONE],
          warnings: [
            { kind: 'format_or_version_missing', message: ASSUMED },
            { kind: 'format_or_version_missing', message: ASSUMED },
          ],
        }}
        proposal={null}
        chosen={[]}
        isSheetAbove={false}
      />,
    );

    const complete = screen.getByRole('region', { name: 'Proposed type 1' });
    expect(
      shownIn(complete, [
        'Missing elements',
        'None',
        'A proposal with missing elements can be created, but validated only once its sheet is complete.',
        'Possible overlaps',
      ]),
    ).toStrictEqual(['Missing elements', 'None']);
    expect(screen.getAllByText(ASSUMED)).toHaveLength(1);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] opens the definition of the dating rule at the first sheet of the screen only', async () => {
    const { rerender } = render(
      <ResponsePreview preview={PREVIEW} proposal={null} chosen={[]} isSheetAbove={false} />,
    );
    const general = [
      definedDatingRules(screen.getByRole('region', { name: 'Proposed type 1' })),
      definedDatingRules(screen.getByRole('region', { name: 'Proposed type 2' })),
    ];
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    rerender(
      <ResponsePreview preview={PREVIEW} proposal={PROPOSAL} chosen={[]} isSheetAbove={false} />,
    );
    const targeted = [
      definedDatingRules(screen.getByRole('region', { name: 'Public humiliation' })),
      definedDatingRules(screen.getByRole('region', { name: 'Proposed type 1' })),
    ];
    rerender(<ResponsePreview preview={PREVIEW} proposal={PROPOSAL} chosen={[]} isSheetAbove />);

    const datingRules = screen
      .getAllByRole('term')
      .filter((term) => term.textContent === 'Dating rule');
    expect([
      general,
      targeted,
      definedDatingRules(document.body),
      datingRules.length,
    ]).toStrictEqual([[1, 0], [1, 0], 0, 3]);
  });
});
