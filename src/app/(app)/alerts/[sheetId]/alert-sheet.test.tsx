import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { AlertSheet } from './alert-sheet';

import type { AlertSheetView } from './queries';
import type { ExpectedGameEntry, SheetOutcome, SheetSection, SheetSnapshot } from '@/lib/alerts';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PLAYER = { id: '5d8c2a3e-7b14-4c6f-9a21-3e0f6b8d4c17', displayName: 'Ansel Varga' };
const STANDING_NOTICE =
  'This sheet describes past games. It does not predict the next game and is not a betting recommendation.';
// The mark that the service worker looks for in the screen it loads (src/app/sw-copies.ts).
const NOT_KEPT_MARK = 'data-egoscope-not-kept=""';
// The example of 09: calculated at 09:05 and read at 22:10 Paris time on Tuesday 17 November
// 2026, before the game of Wednesday 18 November at 01:30; closed that Wednesday at 09:10.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 17, 8, 5));
const READ_AT = toEpochMs(Date.UTC(2026, 10, 17, 21, 10));
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const CLOSED_AT = toEpochMs(Date.UTC(2026, 10, 18, 8, 10));

// +0.83 on 7 valid cases, 5 historical and 2 tracked, possible, increase, low confidence.
const PROFILE: SheetSnapshot = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
  detail: null,
};
const SECTION: SheetSection = {
  id: 1,
  kind: 'initial',
  eventTypeId: 'public-humiliation',
  eventTypeName: 'Public humiliation',
  addedAt: COMPUTED_AT,
  profileState: 'frozen',
  frozenAt: COMPUTED_AT,
  profileStatusNotice: null,
  typeNotCovered: false,
  profile: PROFILE,
  trend: null,
  profileChangedSinceIssue: false,
  currentProfileLink: paths.profile(PLAYER.id, 'public-humiliation'),
  events: [],
};
const EXPECTED_GAME: ExpectedGameEntry = {
  id: 2,
  state: 'current',
  gameId: 40,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  opponent: { id: 7, abbreviation: 'RVF', name: 'Riverton Foxes' },
  isHome: false,
  passedGameId: null,
  unknownReason: null,
  recordedAt: COMPUTED_AT,
  supersededAt: null,
  supersessionReason: null,
};
const OUTCOME: SheetOutcome = {
  eventId: 31,
  caseId: null,
  recordedAt: CLOSED_AT,
  profileAfter: null,
  currentCase: null,
};
const OPEN: AlertSheetView = {
  sheet: {
    number: 12,
    player: PLAYER,
    teamAtProduction: null,
    producedAt: COMPUTED_AT,
    profileValuesEnteredAt: COMPUTED_AT,
    status: 'open',
    cancellationReason: null,
    isLate: false,
    caveatsFrozenAt: null,
    summary: null,
    sections: [SECTION],
    expectedGames: [EXPECTED_GAME],
    caveats: [
      {
        id: 1,
        kind: 'small_sample',
        eventTypeId: SECTION.eventTypeId,
        playerEventId: null,
        knownContextReasons: null,
        computedAt: COMPUTED_AT,
      },
    ],
    updates: [],
    outcomes: [],
    relatedSheets: [],
    subjectNotices: [],
  },
  sections: [
    {
      section: SECTION,
      facts: {
        confidenceReasons: ['high_dispersion'],
        warnings: [],
        isIncompleteProfile: false,
        earlierVersionCaseCount: 0,
        excludedByCriterion: [{ criterion: 'manual', count: 2 }],
      },
    },
  ],
  outcomes: [],
  zone: 'Europe/Paris',
};
const CLOSED: AlertSheetView = {
  ...OPEN,
  sheet: { ...OPEN.sheet, status: 'closed', outcomes: [OUTCOME] },
  outcomes: [{ outcome: OUTCOME, caseDetail: null, trackedCase: null }],
};
const CANCELED: AlertSheetView = {
  ...OPEN,
  sheet: { ...OPEN.sheet, status: 'canceled', cancellationReason: 'all_events_dismissed' },
};
const LATE: AlertSheetView = { ...OPEN, sheet: { ...OPEN.sheet, isLate: true } };

const shown = (view: AlertSheetView): HTMLElement =>
  render(<AlertSheet view={view} now={READ_AT} />).container;

/** The HTML of the sheet, in which the service worker looks for the mark. */
const htmlOf = (view: AlertSheetView): string =>
  renderToStaticMarkup(<AlertSheet view={view} now={READ_AT} />);

/** The headings of the sheet, in their order. */
const headings = (): readonly string[] =>
  screen.getAllByRole('heading').map((heading) => heading.textContent);

describe('AlertSheet', () => {
  it('[IHM-34] shows from top to bottom the heading, the verdict with its cases, the expected game and the caveats, with nothing to expand', () => {
    shown(OPEN);

    expect(headings()).toStrictEqual([
      'Sheet no. 12',
      'Sensitivity to this type',
      'Public humiliation',
      'Expected game',
      'Caveats',
    ]);
    expect(screen.getByText('possible, increase')).toBeVisible();
    expect(screen.getAllByText(/7 valid cases/u)[0]).toBeVisible();
    expect(
      screen.getByText('Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US'),
    ).toBeVisible();
    expect(screen.getByText('Small sample')).toBeVisible();
  });

  it('[IHM-34] shows the outcome of a closed sheet after its caveats', () => {
    shown(CLOSED);

    expect(headings()).toStrictEqual([
      'Sheet no. 12',
      'Sensitivity to this type',
      'Public humiliation',
      'Expected game',
      'Caveats',
      'Outcome',
      'Wednesday 18 November 2026, 09:10 Paris time',
    ]);
  });

  it('[ALE-28] [ALE-17] shows the updates of a closed sheet between its outcome and the standing notice', () => {
    const { sheet } = CLOSED;
    const recorded = {
      id: 1,
      occurredAt: CLOSED_AT,
      playerEventId: OUTCOME.eventId,
      sectionId: null,
      kind: 'outcome_recorded',
      detail: null,
    } as const;
    const { textContent } = shown({ ...CLOSED, sheet: { ...sheet, updates: [recorded] } });

    const shownHeadings = headings();
    expect(shownHeadings.slice(shownHeadings.indexOf('Outcome'))).toStrictEqual([
      'Outcome',
      'Wednesday 18 November 2026, 09:10 Paris time',
      'Updates',
    ]);
    expect(screen.getByRole('list', { name: 'Updates' })).toHaveTextContent('Outcome recorded');
    expect(textContent.slice(-STANDING_NOTICE.length)).toBe(STANDING_NOTICE);
  });

  it('hands the frozen facts of the profile to the sensitivity block', () => {
    shown(OPEN);

    expect(screen.getByText('Cases disagree')).toBeVisible();
    expect(screen.getByText('Excluded by you 2')).toBeVisible();
  });

  it.each([
    { name: 'an open sheet', view: OPEN, status: 'Open', lateMarks: 0 },
    { name: 'a closed sheet', view: CLOSED, status: 'Closed', lateMarks: 0 },
    { name: 'a canceled sheet', view: CANCELED, status: 'Canceled', lateMarks: 0 },
    { name: 'a late sheet', view: LATE, status: 'Open', lateMarks: 1 },
  ])(
    '[IHM-34] gives in the heading of $name its player with their link, its status and whether it is late',
    async ({ view, status, lateMarks }) => {
      const container = shown(view);

      expect(screen.getByRole('link', { name: 'Ansel Varga' })).toHaveAttribute(
        'href',
        `/players/${PLAYER.id}`,
      );
      expect(screen.getByText(status, { exact: true })).toBeVisible();
      expect(screen.queryAllByRole('button', { name: 'Late' })).toHaveLength(lateMarks);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );

  it.each([
    ['an open sheet', OPEN],
    ['a closed sheet', CLOSED],
    ['a canceled sheet', CANCELED],
    ['a late sheet', LATE],
  ])(
    '[ALE-17] [ALE-18] ends %s with the standing notice, and holds no betting word',
    (_name, view) => {
      const { textContent } = shown(view);

      expect(textContent.slice(-STANDING_NOTICE.length)).toBe(STANDING_NOTICE);
      expect(screen.getByText(STANDING_NOTICE)).toBeVisible();
      assertNoBettingWords(textContent);
    },
  );

  it.each([
    ['keeps a copy of an open sheet', OPEN, false],
    ['keeps a copy of an open sheet that is late', LATE, false],
    ['keeps no copy of a closed sheet', CLOSED, true],
    ['keeps no copy of a canceled sheet', CANCELED, true],
  ])('[IHM-57] [CL-IHM-15] %s on the device', (_name, view, isMarked) => {
    expect(htmlOf(view).includes(NOT_KEPT_MARK)).toBe(isMarked);
  });

  it('[IHM-15] opens the definition of a late sheet from its mark', () => {
    shown(LATE);

    expect(screen.getByText(definition('lateSheet').text)).toBeInTheDocument();
  });
});
