import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { TrackingForecast } from './tracking-block-forecast';

import type { Forecast } from '@/lib/stats-engine';
import type { TrackedCase } from '@/lib/tracking';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';

const PROFILE: Forecast = {
  source: 'player_profile',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: 0.6,
  caseCount: 12,
  profileConfidence: 'medium',
};
const TREND: Forecast = {
  source: 'general_trend',
  level: 'possible',
  direction: 'decrease',
  announcedMeanGap: -0.4,
  caseCount: 11,
  profileConfidence: 'low',
};
const UNSTABLE_PROFILE: Forecast = {
  ...PROFILE,
  direction: 'decrease',
  announcedMeanGap: -1.25,
  profileConfidence: 'high',
};

// Versions in force from Wednesday 18 November 2026, 09:00 Paris time, from Thursday 19,
// 17:30, when none was in force, and from Friday 20, 09:15.
const VERSIONS: TrackedCase['forecastVersions'] = [
  { id: 1, effectiveAt: toEpochMs(Date.UTC(2026, 10, 18, 8)), forecast: PROFILE },
  { id: 2, effectiveAt: toEpochMs(Date.UTC(2026, 10, 19, 16, 30)), forecast: null },
  { id: 3, effectiveAt: toEpochMs(Date.UTC(2026, 10, 20, 8, 15)), forecast: TREND },
  { id: 4, effectiveAt: toEpochMs(Date.UTC(2026, 10, 21, 8, 15)), forecast: UNSTABLE_PROFILE },
];
const FROZEN_AT = toEpochMs(Date.UTC(2026, 10, 21, 0, 30));

type Tracked = Parameters<typeof TrackingForecast>[0]['tracked'];

const FROZEN: Tracked = {
  status: 'measured',
  forecast: { state: 'frozen', forecast: PROFILE, frozenAt: FROZEN_AT },
  forecastVersions: VERSIONS,
};

type Fact = readonly [string, string];

/** The facts of the block in their order: the label, a glossary term's own button when it is one, and the text of the value. */
function factsOf(view: HTMLElement): readonly Fact[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index): Fact => [
      within(term).queryByRole('button')?.textContent ?? term.textContent,
      values[index]?.textContent ?? '',
    ]);
}

/** The block of a tracked case, in a state of its forecast. */
const shown = (tracked: Tracked & Partial<Pick<TrackedCase, 'forecastAtTipOff'>>) =>
  render(<TrackingForecast tracked={tracked} zone={ZONE} />).container;

describe('the forecast of a tracked case', () => {
  it('[SUI-09] [SUI-08] shows a frozen forecast with its source, level, direction, announced gap, case count and confidence, and the versions it was chosen from', () => {
    const container = shown(FROZEN);

    expect(screen.getByRole('region', { name: 'Frozen forecast' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Frozen forecast' })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Forecast source', 'Player profile'],
      ['Level', 'probable'],
      ['Direction', 'increase'],
      ['Announced gap', '+0.60'],
      ['Cases', '12 valid cases'],
      ['Profile confidence', 'Medium'],
      [
        'Wed 18 Nov 2026, 09:00',
        'Player profileprobable, increaseAnnounced gap +0.6012 valid casesProfile confidence Medium',
      ],
      ['Thu 19 Nov 2026, 17:30', 'No forecast'],
      [
        'Fri 20 Nov 2026, 09:15',
        'General trendpossible, decreaseAnnounced gap −0.4011 valid casesProfile confidence Low',
      ],
      [
        'Sat 21 Nov 2026, 09:15',
        'Player profileprobable, decreaseAnnounced gap −1.2512 valid casesProfile confidence High',
      ],
    ]);
    expect(within(container).getByRole('heading', { level: 3 })).toHaveTextContent(
      'Forecast versions',
    );
  });

  it('[SUI-10] [SUI-08] shows a late forecast under the term "Late forecast", from a general trend, with its decrease and its confidence', () => {
    const container = shown({
      status: 'measured',
      forecast: { state: 'late', forecast: TREND, frozenAt: FROZEN_AT },
      forecastVersions: [],
    });

    expect(screen.getByRole('region', { name: 'Late forecast' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Late forecast' })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Forecast source', 'General trend'],
      ['Level', 'possible'],
      ['Direction', 'decrease'],
      ['Announced gap', '−0.40'],
      ['Cases', '11 valid cases'],
      ['Profile confidence', 'Low'],
    ]);
    expect(within(container).queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('[SUI-09] [SUI-10] shows a stored "No forecast" as its label alone, with no source, level, direction, gap or version', () => {
    const container = shown({
      status: 'measured',
      forecast: { state: 'none', frozenAt: FROZEN_AT, awaitingLateForecast: true },
      forecastVersions: VERSIONS,
    });

    expect(screen.getByRole('region', { name: 'No forecast' })).toBeVisible();
    expect(container).toHaveTextContent(/^No forecast$/u);
    expect(factsOf(container)).toStrictEqual([]);
  });

  it('[IHM-50] [SUI-09] shows only the status "Awaiting game" while the case awaits its game, whatever versions the case holds', () => {
    const container = shown({
      status: 'awaiting_game',
      forecast: null,
      forecastVersions: VERSIONS,
    });

    expect(screen.getByRole('region', { name: 'Awaiting game' })).toBeVisible();
    expect(container).toHaveTextContent(/^Awaiting game$/u);
    expect(factsOf(container)).toStrictEqual([]);
    expect(container).not.toHaveTextContent(/forecast|probable|possible|increase|decrease/iu);
  });

  it.each(['excluded', 'not_measurable', 'measured'] as const)(
    '[IHM-50] [SUI-09] shows nothing of a forecast for a case that is %s and has none, neither its versions nor a forecast at tip-off',
    (status) => {
      const container = shown({
        status,
        forecast: null,
        forecastVersions: VERSIONS,
        forecastAtTipOff: { tipOffAt: FROZEN_AT, forecast: PROFILE },
      });

      expect(container).toBeEmptyDOMElement();
    },
  );

  it('[IHM-61] passes axe in each state', async () => {
    const states: readonly Tracked[] = [
      FROZEN,
      {
        status: 'measured',
        forecast: { state: 'late', forecast: TREND, frozenAt: FROZEN_AT },
        forecastVersions: [],
      },
      {
        status: 'measured',
        forecast: { state: 'none', frozenAt: FROZEN_AT, awaitingLateForecast: false },
        forecastVersions: [],
      },
      { status: 'awaiting_game', forecast: null, forecastVersions: [] },
    ];
    const { container } = render(
      <>
        {states.map((state) => (
          <TrackingForecast
            key={state.forecast?.state ?? state.status}
            tracked={state}
            zone={ZONE}
          />
        ))}
      </>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
