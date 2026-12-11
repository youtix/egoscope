import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { TrackingSummary } from './tracking-block-summary';

import type { TipOff } from '@/lib/time';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// Friday 20 November 2026, 09:15 Paris time.
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
// Saturday 21 November 2026, 01:30 Paris time: Friday evening, 20 November, in the US.
const START_AT = toEpochMs(Date.UTC(2026, 10, 21, 0, 30));
const EXPECTED_GAME: TipOff = { scheduledStartAt: START_AT, isStartTimeTbd: false };
const GAME_IN_FULL = 'Saturday 21 November 2026, 01:30 Paris time — Friday evening in the US';
const EXPECTED_NOTE = 'Expected only: the measured game is set once the game has been played';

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

describe('the summary of the tracking of a case', () => {
  it('[SUI-03] [SUI-06] [CL-TRV-02] shows the expected game with its tip-off in the owner’s zone, zone named and US day recalled, as expected only', () => {
    const { container } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: 'recorded_in_time' }}
        games={{ expected: EXPECTED_GAME, measured: null }}
        zone={ZONE}
      />,
    );

    expect(factsOf(container)).toStrictEqual([
      ['Created', 'Friday 20 November 2026, 09:15 Paris time'],
      ['Recording', 'Recorded in time'],
      ['Expected game', `${GAME_IN_FULL}${EXPECTED_NOTE}`],
    ]);
  });

  it('[SUI-03] [SUI-06] stops presenting the game as expected once the measured game is established, and shows the case as recorded after tip-off', () => {
    const { container } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: 'recorded_after_tip_off' }}
        games={{
          expected: EXPECTED_GAME,
          measured: { ...EXPECTED_GAME, scheduledStartAt: CREATED_AT },
        }}
        zone={ZONE}
      />,
    );

    expect(factsOf(container)).toStrictEqual([
      ['Created', 'Friday 20 November 2026, 09:15 Paris time'],
      ['Recording', 'Recorded after tip-off'],
      ['Measured game', 'Friday 20 November 2026, 09:15 Paris time'],
    ]);
    expect(container).not.toHaveTextContent('Expected');
  });

  it('[SUI-03] [IHM-14] writes a game whose time is to be determined with its day and "time TBD", never 00:00', () => {
    const { container } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: 'recorded_in_time' }}
        games={{ expected: { ...EXPECTED_GAME, isStartTimeTbd: true }, measured: null }}
        zone={ZONE}
      />,
    );

    expect(factsOf(container)[2]).toStrictEqual([
      'Expected game',
      `Friday 20 November 2026, time TBD${EXPECTED_NOTE}`,
    ]);
  });

  it('[SUI-03] says that no game is in the calendar, and shows no recording timing while the case has no game to judge it against', () => {
    const { container } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: null }}
        games={{ expected: null, measured: null }}
        zone={ZONE}
      />,
    );

    expect(factsOf(container)).toStrictEqual([
      ['Created', 'Friday 20 November 2026, 09:15 Paris time'],
      ['Expected game', 'No upcoming game in the calendar'],
    ]);
  });

  it('[IHM-15] [IHM-61] names the part by its glossary term, which opens its definition, and passes axe in each state', async () => {
    const { container } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: 'recorded_in_time' }}
        games={{ expected: EXPECTED_GAME, measured: null }}
        zone={ZONE}
      />,
    );
    const { container: measuredView } = render(
      <TrackingSummary
        tracked={{ createdAt: CREATED_AT, recordingTiming: 'recorded_in_time' }}
        games={{ expected: null, measured: EXPECTED_GAME }}
        zone={ZONE}
      />,
    );

    expect(screen.getAllByRole('button', { name: 'Tracked case' })).toHaveLength(2);
    expect(screen.getAllByRole('region', { name: 'Tracked case' })).toHaveLength(2);
    // The measured game's term is written plain: the case block above opens it.
    expect(
      within(measuredView).queryByRole('button', { name: 'Measured game' }),
    ).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await expect(axe.run(measuredView, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
