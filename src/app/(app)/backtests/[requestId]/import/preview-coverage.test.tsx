import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toIsoDate } from '@/lib/time';
import { definition } from '@/lib/wording';

import { LeadsAndLimitations, PreviewCoverage } from './preview-coverage';

import type { ResearchResult, UnverifiedLead } from '@/lib/ai-exchange';
import type { Preview } from '@/lib/imports';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const TYPE_NAMES = { injury: 'Return from injury', trade: 'Traded player' };
const DISTRIBUTION_SUMMARY = 'Events to add by type and season';
const LEADS_SUMMARY = 'Leads and limitations';

const retained = {
  eventTypeId: 'injury',
  startOn: toIsoDate('2019-10-22'),
  endOn: toIsoDate('2021-05-16'),
};

const coverage: Preview['coverage'] = {
  retainedPeriods: [retained],
  coverageGaps: [
    { eventTypeId: 'injury', startOn: undefined, endOn: toIsoDate('2019-10-21') },
    {
      eventTypeId: 'injury',
      startOn: toIsoDate('2021-05-17'),
      endOn: toIsoDate('2021-12-31'),
    },
  ],
};

const distribution: Preview['distribution'] = [
  {
    eventTypeId: 'injury',
    seasons: [
      { season: '2019-20', count: 2 },
      { season: '2020-21', count: 0 },
      { season: '2021-22', count: 1 },
    ],
    toConfirm: [{ candidates: ['2023-24', '2024-25'], count: 3 }],
  },
  { eventTypeId: 'trade', seasons: [], toConfirm: [] },
];

/** A lead that has every part, with the parts that `parts` change. */
function lead(parts: Partial<UnverifiedLead> = {}): UnverifiedLead {
  return {
    eventType: 'trade_rumor',
    approximatePeriod: 'the 2020-21 season',
    description: 'A rumored exchange of teams.',
    reason: 'No dated article was found.',
    ...parts,
  };
}

/** The checks of a result that keeps `limitations` and ignores the leads at `ignored`. */
function checks(
  limitations: readonly string[] = [],
  ignored: readonly number[] = [],
): Preview['leadsAndLimitations'] {
  return {
    leadCounts: {},
    limitations,
    warnings: ignored.map((detail) => ({ kind: 'lead_ignored', detail })),
  };
}

/** The coverage block of `shown`, with the named types. */
function renderCoverage(
  shown: Readonly<{
    coverage?: Preview['coverage'];
    distribution?: Preview['distribution'];
  }> = {},
) {
  return render(
    <PreviewCoverage
      coverage={shown.coverage ?? coverage}
      distribution={shown.distribution ?? distribution}
      typeNames={TYPE_NAMES}
    />,
  );
}

/** The block of the leads and the limitations of `leads`, with the checks `read`. */
function renderLeads(
  leads: ResearchResult['unverifiedLeads'],
  read: Preview['leadsAndLimitations'],
) {
  return render(<LeadsAndLimitations leads={leads} checks={read} />);
}

/** Opens a folded block as a person does, by its summary. */
async function open(summary: string): Promise<void> {
  await userEvent.setup().click(screen.getByText(summary));
}

/** The block under a subheading, which it names. */
function under(heading: string): HTMLElement {
  return screen.getByRole('region', { name: heading });
}

/** The facts under a subheading, each its term and its value as read, in their order. */
function factsUnder(heading: string): readonly (readonly [string, string])[] {
  const block = within(under(heading));
  const values = block.queryAllByRole('definition');
  return block
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? ''] as const);
}

/** The violations of the WCAG rules on what is rendered. */
async function violations(container: HTMLElement): Promise<readonly string[]> {
  const report = await axe.run(container, WCAG_22_AA);
  return report.violations.map(({ id }) => id);
}

describe('PreviewCoverage', () => {
  it('[IMP-22] [IHM-61] shows the retained coverage and folds the distribution until its summary is opened', async () => {
    renderCoverage();

    expect(factsUnder('Covered')).toStrictEqual([
      ['Return from injury', 'From Tue 22 Oct 2019 to Sun 16 May 2021'],
    ]);
    expect(screen.getByRole('group')).not.toHaveAttribute('open');
    expect(screen.getByRole('heading', { name: 'Traded player', hidden: true })).not.toBeVisible();

    await open(DISTRIBUTION_SUMMARY);

    expect(screen.getByRole('group')).toHaveAttribute('open');
    expect(screen.getByRole('heading', { name: 'Traded player' })).toBeVisible();
  });

  it('[CL-IMP-09] says that a gap without a start runs from his first NBA game, beside the other gap of the type', () => {
    renderCoverage();

    const gaps = within(under('Gaps')).getAllByRole('listitem');
    expect(gaps.map((gap) => gap.textContent)).toStrictEqual([
      'Return from injury, uncovered from his first NBA game to Mon 21 Oct 2019',
      'Return from injury, uncovered from Mon 17 May 2021 to Fri 31 Dec 2021',
    ]);
  });

  it('[IHM-56] says that there is no gap, and that nothing requested is covered', () => {
    renderCoverage({ coverage: { retainedPeriods: [], coverageGaps: [] } });

    expect(under('Gaps')).toHaveTextContent('No gap: everything requested is covered.');
    expect(under('Covered')).toHaveTextContent(
      'Nothing requested is covered: paste a result whose research covers a requested type and period.',
    );
  });

  it('[IMP-22] [CL-IMP-36] lists every season of a type, zero included, then the seasons to confirm', async () => {
    renderCoverage();
    await open(DISTRIBUTION_SUMMARY);

    expect(factsUnder('Return from injury')).toStrictEqual([
      ['2019-20', '2'],
      ['2020-21', '0'],
      ['2021-22', '1'],
      ['season to confirm: 2023-24 or 2024-25', '3'],
    ]);
  });

  it('[IMP-22] says that a type without a row has no event to add and no known season', async () => {
    renderCoverage();
    await open(DISTRIBUTION_SUMMARY);

    expect(under('Traded player')).toHaveTextContent(
      'No event to add, and its seasons are not known yet.',
    );
  });

  it('[IHM-56] says that there is nothing to add in place of the rows when every count is zero', async () => {
    renderCoverage({
      distribution: [
        { eventTypeId: 'injury', seasons: [{ season: '2019-20', count: 0 }], toConfirm: [] },
        { eventTypeId: 'trade', seasons: [], toConfirm: [] },
      ],
    });
    await open(DISTRIBUTION_SUMMARY);

    expect(screen.getByRole('group')).toHaveTextContent(
      'There is nothing to add: paste a result with new events to see them by type and season.',
    );
    expect(screen.queryByText('2019-20')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Traded player' })).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of coverage from its one first label, and writes no label Type', async () => {
    renderCoverage();
    await open(DISTRIBUTION_SUMMARY);

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(definition('coverage').label);
    expect(screen.getByText(definition('coverage').text)).toBeInTheDocument();
    expect(screen.queryByText('Type')).not.toBeInTheDocument();
  });

  it('throws for a type that the retained coverage holds without a name', () => {
    expect(() =>
      renderCoverage({
        coverage: {
          retainedPeriods: [{ ...retained, eventTypeId: 'unnamed' }],
          coverageGaps: [],
        },
      }),
    ).toThrow('No name for the event type unnamed.');
  });

  it('throws for a type of the distribution without a name', () => {
    expect(() =>
      renderCoverage({
        distribution: [
          { eventTypeId: 'unnamed', seasons: [{ season: '2019-20', count: 1 }], toConfirm: [] },
        ],
      }),
    ).toThrow('No name for the event type unnamed.');
  });

  it.each([
    ['periods, gaps and rows', coverage, distribution],
    [
      'nothing covered, no gap and nothing to add',
      { retainedPeriods: [], coverageGaps: [] },
      [],
    ] as const,
  ])(
    '[IHM-60] [IHM-61] passes axe with %s, folded and open',
    async (_, shownCoverage, shownDistribution) => {
      const { container } = renderCoverage({
        coverage: shownCoverage,
        distribution: shownDistribution,
      });

      await expect(violations(container)).resolves.toStrictEqual([]);
      await open(DISTRIBUTION_SUMMARY);
      await expect(violations(container)).resolves.toStrictEqual([]);
    },
  );
});

describe('LeadsAndLimitations', () => {
  it('[IMP-22] [IHM-61] folds the leads and the limitations until their summary is opened', async () => {
    renderLeads([lead()], checks(['Only the English press was read.']));

    expect(screen.getByRole('group')).not.toHaveAttribute('open');
    expect(screen.getByText('Only the English press was read.')).not.toBeVisible();

    await open(LEADS_SUMMARY);

    expect(screen.getByRole('group')).toHaveAttribute('open');
    expect(screen.getByText('Only the English press was read.')).toBeVisible();
  });

  it('[IMP-22] shows each part of a lead as written, and offers nothing to change', async () => {
    renderLeads([lead()], checks());
    await open(LEADS_SUMMARY);

    expect(factsUnder('Unverified leads')).toStrictEqual([
      ['Type as written', 'trade_rumor'],
      ['Approximate period', 'the 2020-21 season'],
      ['Description', 'A rumored exchange of teams.'],
      ['Reason', 'No dated article was found.'],
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Type')).not.toBeInTheDocument();
  });

  it('shows nothing in the place of a missing type or period', async () => {
    renderLeads([lead({ eventType: undefined, approximatePeriod: undefined })], checks());
    await open(LEADS_SUMMARY);

    expect(factsUnder('Unverified leads')).toStrictEqual([
      ['Description', 'A rumored exchange of teams.'],
      ['Reason', 'No dated article was found.'],
    ]);
  });

  it('[CL-IMP-09] [IHM-56] does not list an ignored lead, and keeps the position of the next', async () => {
    const read: Preview['leadsAndLimitations'] = {
      leadCounts: {},
      limitations: [],
      warnings: [
        { kind: 'lead_ignored', detail: 1 },
        { kind: 'limitation_ignored', detail: 2 },
      ],
    };
    renderLeads(
      [lead({ description: 'The ignored one.' }), lead({ description: 'The kept one.' })],
      read,
    );
    await open(LEADS_SUMMARY);

    const items = within(under('Unverified leads')).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('The kept one.');
    expect(items[0]).toHaveValue(2);
    expect(screen.queryByText('The ignored one.')).not.toBeInTheDocument();
  });

  it.each([
    ['no lead', [], []],
    ['every lead ignored', [lead(), lead()], [1, 2]],
  ] as const)(
    '[IHM-56] says that there is no unverified lead with %s',
    async (_, leads, ignored) => {
      renderLeads(leads, checks([], ignored));
      await open(LEADS_SUMMARY);

      expect(under('Unverified leads')).toHaveTextContent(
        'No unverified lead: the AI declared none that can be shown.',
      );
      expect(within(under('Unverified leads')).queryByRole('listitem')).not.toBeInTheDocument();
    },
  );

  it('[IHM-56] says that there is no limitation', async () => {
    renderLeads([], checks());
    await open(LEADS_SUMMARY);

    expect(under('Limitations')).toHaveTextContent(
      'No limitation: the AI declared none that can be shown.',
    );
  });

  it('[IMP-22] shows the limitations that the checks keep, two equal texts both', async () => {
    renderLeads(
      [],
      checks(['Only the English press was read.', 'Only the English press was read.']),
    );
    await open(LEADS_SUMMARY);

    expect(within(under('Limitations')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('[IMP-16] writes markup, a script tag and a bare address as plain text, with no link and no image', async () => {
    const hostile = [
      '<b>bold</b>',
      '<script>alert(1)</script>',
      'https://news.example.com/story',
      '<a href="https://news.example.com">story</a>',
      '<img src="x" alt="x">',
    ].join(' ');
    renderLeads(
      [
        lead({
          eventType: hostile,
          approximatePeriod: hostile,
          description: hostile,
          reason: hostile,
        }),
      ],
      checks([hostile]),
    );
    await open(LEADS_SUMMARY);

    const texts = [
      ...factsUnder('Unverified leads').map(([, value]) => value),
      within(under('Limitations')).getByRole('listitem').textContent,
    ];
    expect(texts).toStrictEqual([hostile, hostile, hostile, hostile, hostile]);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it.each([
    ['leads and limitations', [lead(), lead({ eventType: undefined })], ['A limit.']],
    ['empty lists', [], []],
  ] as const)(
    '[IHM-60] [IHM-61] passes axe with %s, folded and open',
    async (_, leads, limitations) => {
      const { container } = renderLeads(leads, checks(limitations));

      await expect(violations(container)).resolves.toStrictEqual([]);
      await open(LEADS_SUMMARY);
      await expect(violations(container)).resolves.toStrictEqual([]);
    },
  );
});
