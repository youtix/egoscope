import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { CorrectionMessage } from './preview-problems';
import { ImportSummaryView } from './summary-view';

import type { ImportSummaryViewProps } from './summary-view';

type Summary = ImportSummaryViewProps['summary'];
type AcceptAction = ImportSummaryViewProps['acceptAction'];
type Statistics = Summary['statistics'];

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';
const PLAYER_ID = 'a0d3c1de-0000-4000-8000-000000000001';
const REQUEST_ID = 14;
const CORRECTION = 'Correction request for an Egoscope backtest result\n\n1. Event 3 — public_date';
const NOT_KEPT =
  'The app keeps no copy of the correction message: paste the result and check it again to get it.';
const NO_SOURCE =
  'The stats source is not set up, so no statistics are fetched: set up its access first.';
const NO_SEASON =
  'No season of this player is known yet: open this summary again after the next statistics update.';
const UPDATE = 'The player already has a request to do: update it to take in this supplement.';
const WAIT = 'Available once the current request is imported or canceled.';
const OFFLINE = 'Unavailable offline: connect to the internet to do this.';
const REFUSAL = 'This supplement is no longer proposed. Reload the page.';
const ACCEPT = { name: 'Accept the supplement' };
const COPY = { name: 'Copy the correction message' };
const HELD_BACK = /^The quota of the stats source/u;
// 23:30 on 18 November in New York, 05:30 on 19 November in Paris.
const RESUMES_AT = toEpochMs(Date.UTC(2026, 10, 19, 4, 30));

const TALLY: Summary['tally'] = {
  added: 5,
  addedWithWarning: 2,
  duplicatesNotAdded: 3,
  sourcesAttached: 4,
  ignored: 1,
  refused: 6,
  deletedByReplacement: 0,
};
const REFUSALS: Summary['remainingRefusals'] = [
  {
    position: 3,
    eventTypeAsRead: 'media-storm',
    dateAsRead: '2021-02-30',
    reason: 'public_date_nonexistent',
  },
  { position: 8, eventTypeAsRead: null, dateAsRead: null, reason: 'type_missing' },
];
const SUPPLEMENT: NonNullable<Summary['supplement']> = {
  types: [
    {
      eventType: { id: 'injury', name: 'Injury' },
      firstUncoveredOn: '2022-07-01',
      path: '/types/injury',
    },
    {
      eventType: { id: 'birth', name: 'Birth of a child' },
      firstUncoveredOn: null,
      path: '/types/birth',
    },
  ],
  offer: { action: 'create' },
};
const IN_PROGRESS: Statistics = {
  kind: 'in_progress',
  seasonsRead: 9,
  seasonsTotal: 14,
  estimatedEndAt: null,
  resumesAt: null,
};

/** A supplement whose player has a request to do, to update or to wait for. */
const pending = (action: 'update' | 'wait'): Summary['supplement'] => ({
  ...SUPPLEMENT,
  offer: { action, reference: 'BT-2026-021', path: '/backtests/21' },
});

/** The summary of an import that leaves nothing to do, with `changes`. */
function summaryWith(changes: Partial<Summary> = {}): Summary {
  return {
    importId: 41,
    sequenceNumber: 2,
    player: { id: PLAYER_ID, displayName: 'Marlon Quist', path: `/players/${PLAYER_ID}` },
    tally: TALLY,
    types: [
      {
        eventTypeId: 'injury',
        name: 'Injury',
        path: '/types/injury',
        covered: { startOn: '2019-10-23', endOn: '2022-06-30' },
      },
      { eventTypeId: 'birth', name: 'Birth of a child', path: '/types/birth', covered: null },
    ],
    supplement: null,
    remainingRefusals: [],
    statistics: { kind: 'finished', seasonsTotal: 14 },
    isRecalculating: false,
    day: '2026-11-11',
    ...changes,
  };
}

/** Renders the summary with `changes`, and gives its container. */
function show(
  changes: Partial<Summary> = {},
  props: Partial<Omit<ImportSummaryViewProps, 'summary'>> = {},
): HTMLElement {
  return render(
    <ImportSummaryView
      requestId={REQUEST_ID}
      summary={summaryWith(changes)}
      timeZone={PARIS}
      acceptAction={vi.fn<AcceptAction>()}
      {...props}
    />,
  ).container;
}

/** The facts on the screen, each as its term, a glossary term by its button, and its value. */
function facts(): readonly (readonly [string | null | undefined, string | null])[] {
  const values = screen.getAllByRole('definition').map((value) => value.textContent);
  return screen
    .getAllByRole('term')
    .map((term, index) => [
      (within(term).queryByRole('button') ?? term).textContent,
      values[index] ?? null,
    ]);
}

/** The value of the fact named `term`, undefined when the screen does not show it. */
const fact = (term: string): string | null | undefined =>
  facts().find(([shown]) => shown === term)?.[1];

/** The titles of the parts, in their order, a glossary term by its button. */
const titles = (): readonly (string | null)[] =>
  screen
    .getAllByRole('heading')
    .map((heading) => (within(heading).queryByRole('button') ?? heading).textContent);

/** The device without its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

describe('the parts of the summary', () => {
  it('[IMP-35] [IHM-30] shows every part in its order, for an import that left everything to do', () => {
    show({ remainingRefusals: REFUSALS, supplement: SUPPLEMENT });

    expect(titles()).toStrictEqual([
      'Summary',
      'Remaining refusals',
      'Coverage',
      'Proposed supplements',
      'Statistics',
    ]);
    expect(screen.getByRole('region', { name: 'Summary' })).toBeVisible();
    expect(screen.getByText('Import no. 2')).toBeVisible();
    expect(fact('Player')).toBe('Marlon Quist');
  });

  it('[IMP-35] leaves out the refusals, the coverage and the supplement that do not apply', () => {
    show({ types: [] }, { correctionText: CORRECTION });

    expect(titles()).toStrictEqual(['Summary', 'Statistics']);
    expect(screen.queryByRole('button', COPY)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_KEPT)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', ACCEPT)).not.toBeInTheDocument();
  });

  it('[IHM-30] leads to the page of the player', () => {
    show();

    expect(screen.getByRole('link', { name: 'Open the player page' })).toHaveAttribute(
      'href',
      `/players/${PLAYER_ID}`,
    );
  });

  it('[IHM-17] leads from the player and from each type of the coverage and of the supplement to its screen', () => {
    show({ supplement: SUPPLEMENT });

    const cited: readonly (readonly [string, string])[] = [
      ['Marlon Quist', `/players/${PLAYER_ID}`],
      ['Injury', '/types/injury'],
      ['Birth of a child', '/types/birth'],
      ['Injury, uncovered from Fri 1 Jul 2022 to Wed 11 Nov 2026', '/types/injury'],
      ['Birth of a child, uncovered from his first NBA game to Wed 11 Nov 2026', '/types/birth'],
    ];
    for (const [name, href] of cited) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    }
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of coverage from the first label of the term', () => {
    show();

    expect(screen.getByRole('button', { name: 'Coverage' })).toHaveAttribute('popovertarget');
  });
});

describe('the tally of the summary', () => {
  it('[IMP-35] counts once the events added with a warning, and leaves out what is zero or unknown', () => {
    show({ types: [], statistics: { kind: 'not_configured' } });

    expect(facts()).toStrictEqual([
      ['Player', 'Marlon Quist'],
      ['Added', '5, of which 2 with a warning'],
      ['Duplicate, not added', '3'],
      ['Sources added to existing events', '4'],
      ['Ignored', '1'],
      ['Refused', '6'],
    ]);
  });

  it('[IMP-35] [IMP-37] counts the events deleted by a replacement and those not recorded, above zero', () => {
    show({ tally: { ...TALLY, deletedByReplacement: 7 } }, { notRecordedCount: 2 });

    expect(fact('Existing events deleted')).toBe('7');
    expect(fact('Not recorded: sensitive data')).toBe('2');
  });

  it('[IMP-37] shows no line for a count of zero events not recorded', () => {
    show({}, { notRecordedCount: 0 });

    expect(fact('Not recorded: sensitive data')).toBeUndefined();
  });
});

describe('the refusals that remain', () => {
  it('[IMP-35] [IMP-24] [CL-IMP-24] gives each with its rank, its type, its date as read and its reason', () => {
    show({ remainingRefusals: REFUSALS });

    expect(fact('Event 3 (media-storm, 2021-02-30)')).toBe('Public date does not exist');
    expect(fact('Event 8 (not provided, not provided)')).toBe('Type missing');
  });

  it('[IMP-35] [IHM-43] copies the correction message exactly while the tab holds it', async () => {
    const user = userEvent.setup();
    show({ remainingRefusals: REFUSALS }, { correctionText: CORRECTION });

    await user.click(screen.getByRole('button', COPY));

    expect(await navigator.clipboard.readText()).toBe(CORRECTION);
    expect(screen.queryByText(NOT_KEPT)).not.toBeInTheDocument();
  });

  it('[IMP-35] [CL-IMP-04] says how to get the correction message again once the tab no longer holds it', () => {
    show({ remainingRefusals: REFUSALS });

    expect(screen.getByText(NOT_KEPT)).toBeVisible();
    expect(screen.queryByRole('button', COPY)).not.toBeInTheDocument();
  });

  it('[IHM-43] selects its own message when the phone refuses the clipboard, beside that of a new preview', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new DOMException('Refused', 'NotAllowedError'),
    );
    render(<CorrectionMessage text="Correct event 8." />);
    show({ remainingRefusals: REFUSALS }, { correctionText: CORRECTION });
    const [ofPreview, ofSummary] = screen.getAllByRole('button', COPY);

    await user.click(ofSummary ?? document.body);
    await waitFor(() => {
      expect(globalThis.getSelection()?.toString()).toBe(CORRECTION);
    });
    await user.click(ofPreview ?? document.body);
    await waitFor(() => {
      expect(globalThis.getSelection()?.toString()).toBe('Correct event 8.');
    });
  });
});

describe('what the import covers', () => {
  it('[IMP-35] gives the period that this import covers of each requested type, and the types it leaves out', () => {
    show();

    expect(fact('Injury')).toBe('Covered by this import from Wed 23 Oct 2019 to Thu 30 Jun 2022');
    expect(fact('Birth of a child')).toBe('Not covered by this import');
  });
});

describe('the supplement after the import', () => {
  it('[BKT-06] [IMP-35] [CA-BKT-08] proposes each uncovered type up to the day of the read', () => {
    show({ supplement: SUPPLEMENT });

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Injury, uncovered from Fri 1 Jul 2022 to Wed 11 Nov 2026',
      'Birth of a child, uncovered from his first NBA game to Wed 11 Nov 2026',
    ]);
  });

  it('[BKT-06] [CL-BKT-26] creates it only when the owner accepts it, for the player of this request', async () => {
    const user = userEvent.setup();
    const acceptAction = vi.fn<AcceptAction>().mockResolvedValue({ status: 'idle' });
    show({ supplement: SUPPLEMENT }, { acceptAction });

    expect(acceptAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', ACCEPT));

    await waitFor(() => {
      expect(acceptAction).toHaveBeenCalledExactlyOnceWith({
        requestId: REQUEST_ID,
        playerId: PLAYER_ID,
      });
    });
  });

  it('[IHM-58] [BKT-06] shows why an acceptance was refused, and keeps the summary', async () => {
    const user = userEvent.setup();
    const acceptAction = vi
      .fn<AcceptAction>()
      .mockResolvedValue({ status: 'refused', message: REFUSAL });
    const container = show({ supplement: SUPPLEMENT }, { acceptAction });

    await user.click(screen.getByRole('button', ACCEPT));

    expect(await screen.findByText(REFUSAL)).toBeVisible();
    expect(screen.getByText('The supplement was not accepted')).toBeVisible();
    expect(fact('Added')).toBe('5, of which 2 with a warning');
    expect(screen.getByRole('button', ACCEPT)).toBeEnabled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-58] is unavailable offline, says why and sends nothing', async () => {
    const user = userEvent.setup();
    const acceptAction = vi.fn<AcceptAction>();
    const container = show({ supplement: SUPPLEMENT }, { acceptAction });
    goOffline();

    await user.click(screen.getByRole('button', ACCEPT));

    expect(screen.getByRole('button', ACCEPT)).toBeDisabled();
    expect(screen.getByRole('button', ACCEPT)).toHaveAccessibleDescription(OFFLINE);
    expect(acceptAction).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it.each([
    { action: 'update', mention: UPDATE, absent: WAIT },
    { action: 'wait', mention: WAIT, absent: UPDATE },
  ] as const)(
    '[BKT-07] [CL-BKT-26] leads to the request to do in place of an acceptance, to $action',
    ({ action, mention, absent }) => {
      show({ supplement: pending(action) });

      expect(screen.getByRole('link', { name: 'Open request BT-2026-021' })).toHaveAttribute(
        'href',
        '/backtests/21',
      );
      expect(screen.getByText(mention)).toBeVisible();
      expect(screen.queryByText(absent)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', ACCEPT)).not.toBeInTheDocument();
    },
  );
});

describe('the statistics and the calculation', () => {
  it('[STA-41] [IHM-30] gives the seasons read alone while no end is estimated and nothing holds the source back', () => {
    show({ statistics: IN_PROGRESS });

    expect(fact('Career fetch')).toBe('9 of 14 seasons');
    expect(fact('Estimated end')).toBeUndefined();
    expect(screen.queryByText(HELD_BACK)).not.toBeInTheDocument();
  });

  it.each([
    {
      timeZone: NEW_YORK,
      end: 'Wed 18 Nov 2026',
      at: 'Wednesday 18 November 2026, 23:30 New York time',
    },
    { timeZone: PARIS, end: 'Thu 19 Nov 2026', at: 'Thursday 19 November 2026, 05:30 Paris time' },
  ])(
    '[STA-41] [IHM-30] gives the estimated end and when the source resumes under a quota, in $timeZone',
    ({ timeZone, end, at }) => {
      show(
        { statistics: { ...IN_PROGRESS, estimatedEndAt: RESUMES_AT, resumesAt: RESUMES_AT } },
        { timeZone },
      );

      expect(fact('Estimated end')).toBe(end);
      expect(
        screen.getByText(
          `The quota of the stats source holds the career fetch back: it resumes on ${at}.`,
        ),
      ).toBeVisible();
    },
  );

  it('[STA-41] gives a finished fetch as all its seasons read', () => {
    show();

    expect(fact('Career fetch')).toBe('14 of 14 seasons');
  });

  it.each([
    { kind: 'not_configured', text: NO_SOURCE },
    { kind: 'no_season_known', text: NO_SEASON },
  ] as const)('[IHM-30] [STA-41] says why no season is counted: $kind', ({ kind, text }) => {
    show({ statistics: { kind } });

    expect(screen.getByText(text)).toBeVisible();
    expect(fact('Career fetch')).toBeUndefined();
  });

  it('[IHM-30] says that a calculation is in progress only while one is', () => {
    show();
    expect(screen.queryByText('Recalculation in progress')).not.toBeInTheDocument();

    show({ isRecalculating: true });
    expect(screen.getByText('Recalculation in progress')).toBeVisible();
  });
});

describe('the accessibility of the summary', () => {
  it.each<Readonly<{ state: string; changes: Partial<Summary>; correctionText?: string }>>([
    { state: 'with nothing left to do', changes: {} },
    {
      state: 'with refusals, their message and a supplement to accept',
      changes: { remainingRefusals: REFUSALS, supplement: SUPPLEMENT },
      correctionText: CORRECTION,
    },
    {
      state: 'with refusals without their message and a request to update',
      changes: { remainingRefusals: REFUSALS, supplement: pending('update') },
    },
    {
      state: 'with a supplement that waits, a fetch held back and a calculation',
      changes: {
        supplement: pending('wait'),
        statistics: { ...IN_PROGRESS, estimatedEndAt: RESUMES_AT, resumesAt: RESUMES_AT },
        isRecalculating: true,
      },
    },
    { state: 'without a stats source', changes: { statistics: { kind: 'not_configured' } } },
    { state: 'without a known season', changes: { statistics: { kind: 'no_season_known' } } },
  ])('[IHM-61] passes the WCAG 2.2 AA rules $state', async ({ changes, correctionText }) => {
    const container = show(changes, { correctionText });

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
