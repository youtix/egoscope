import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { SheetExpectedGame } from './sheet-expected-game';

import type { ExpectedGameEntry } from '@/lib/alerts';
import type { EpochMs } from '@/lib/time';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
const PLAYER = 'Player A';
const OPPONENT = { id: 7, abbreviation: 'RVF', name: 'Riverton Foxes' };

// The example of 09: tip-off on Wednesday 18 November 2026 at 01:30 Paris time, Tuesday
// 19:30 in New York, read on Tuesday 17 November at 22:10 Paris time, 3 h 20 before.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const READ_AT = toEpochMs(Date.UTC(2026, 10, 17, 21, 10));
// A game on Thursday 19 November whose time is to be determined: its deemed start is 00:00
// in New York, 05:00 UTC; read on Wednesday 18 November at noon Paris time.
const TBD_START = toEpochMs(Date.UTC(2026, 10, 19, 5));
const DAY_BEFORE_TBD = toEpochMs(Date.UTC(2026, 10, 18, 11));
// The game first expected, on Monday 16 November at 02:00 Paris time.
const FIRST_START = toEpochMs(Date.UTC(2026, 10, 16, 1));

const CURRENT: ExpectedGameEntry = {
  id: 2,
  state: 'current',
  gameId: 40,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  opponent: OPPONENT,
  isHome: false,
  passedGameId: null,
  unknownReason: null,
  recordedAt: READ_AT,
  supersededAt: null,
  supersessionReason: null,
};
const POSTPONED: ExpectedGameEntry = {
  ...CURRENT,
  id: 1,
  state: 'superseded',
  gameId: 39,
  scheduledStartAt: FIRST_START,
  isHome: true,
  supersededAt: READ_AT,
  supersessionReason: 'postponed',
};
const UNKNOWN: ExpectedGameEntry = {
  ...CURRENT,
  id: 3,
  state: 'unknown',
  gameId: null,
  scheduledStartAt: null,
  opponent: null,
  isHome: null,
  unknownReason: 'offseason',
};

const shown = (entries: readonly ExpectedGameEntry[], now: EpochMs = READ_AT) =>
  render(<SheetExpectedGame playerName={PLAYER} entries={entries} zone={ZONE} now={now} />)
    .container;

/** The facts of the current game: each label with its value. */
function factsOf(): readonly (readonly [string, string])[] {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? '']);
}

/** The paragraphs of the block, in their order. */
function paragraphsOf(): readonly string[] {
  return screen.queryAllByRole('paragraph').map((line) => line.textContent);
}

/** The parts of a superseded game that are struck through: its start and its opponent. */
function struckParts(item: HTMLElement | undefined): readonly string[] {
  return Array.from(item?.querySelector('s')?.children ?? [], (part) => part.textContent);
}

describe('the expected-game block of an alert sheet', () => {
  it('[ALE-15] gives the tip-off in the owner’s zone with the zone named and the US day, the opponent, away, the time remaining, and the game measured unless the player is absent', () => {
    const container = shown([CURRENT]);

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Expected game');
    expect(paragraphsOf()).toStrictEqual([
      'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US',
      'Unless Player A is absent, this is the game measured for this event.',
    ]);
    expect(factsOf()).toStrictEqual([
      ['Opponent', 'Riverton Foxes'],
      ['Home or away', 'Away'],
      ['Time remaining', 'in 3 h 20'],
    ]);
    assertNoBettingWords(container.textContent);
  });

  it('[ALE-15] counts a time to be determined in whole days, "tomorrow" on the day before, and shows its day without an hour', () => {
    const tbd = { ...CURRENT, scheduledStartAt: TBD_START, isStartTimeTbd: true, isHome: true };
    shown([tbd], DAY_BEFORE_TBD);

    expect(paragraphsOf()[0]).toBe('Thursday 19 November 2026, time TBD');
    expect(factsOf()).toStrictEqual([
      ['Opponent', 'Riverton Foxes'],
      ['Home or away', 'Home'],
      ['Time remaining', 'tomorrow'],
    ]);
  });

  it('[ALE-15] shows no time remaining once the game has started, from its tip-off on', () => {
    shown([CURRENT], TIP_OFF);

    expect(factsOf()).toStrictEqual([
      ['Opponent', 'Riverton Foxes'],
      ['Home or away', 'Away'],
    ]);
    expect(screen.queryByText('Time remaining')).not.toBeInTheDocument();
  });

  it('[ALE-15] leaves out the opponent and home or away when the calendar does not give them', () => {
    shown([{ ...CURRENT, opponent: null, isHome: null }]);

    expect(factsOf()).toStrictEqual([['Time remaining', 'in 3 h 20']]);
  });

  it('[ALE-15] explains why the expected game is the next one when the reference date follows the tip-off of the team’s game that day (CL-ALE-02, example 21 of 09)', () => {
    shown([{ ...CURRENT, passedGameId: 38 }]);

    expect(paragraphsOf().at(-1)).toBe(
      "The reference date of this event falls after the tip-off of the team's game that day, so the expected game is the next one.",
    );
    expect(paragraphsOf()).toHaveLength(3);
  });

  it('[ALE-23] keeps a superseded game visible, struck through with its recorded start and its reason, below the current one', () => {
    shown([POSTPONED, CURRENT]);
    const [struck] = screen.getAllByRole('listitem');

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(struckParts(struck)).toStrictEqual([
      'Monday 16 November 2026, 02:00 Paris time — Sunday evening in the US',
      'Riverton Foxes',
    ]);
    expect(struck && within(struck).getByText('Postponed')).toBeVisible();
    expect(paragraphsOf()[0]).toBe(
      'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US',
    );
    expect(factsOf()).toHaveLength(3);
  });

  it('[ALE-23] [ALE-15] says the expected game is unknown, with its reason, and keeps the games it replaced', () => {
    shown([{ ...POSTPONED, supersessionReason: 'player_did_not_play' }, UNKNOWN]);

    expect(paragraphsOf()).toStrictEqual(['Expected game unknownOffseason']);
    expect(screen.getByText('Player did not play')).toBeVisible();
    expect(screen.queryByText('Time remaining')).not.toBeInTheDocument();
    expect(screen.queryByText(/measured for this event/u)).not.toBeInTheDocument();
  });

  it('[ALE-15] shows each reason of an unknown expected game by its label', () => {
    shown([{ ...UNKNOWN, unknownReason: 'stats_source_unavailable' }]);

    expect(screen.getByText('Stats source unavailable')).toBeVisible();
  });

  it('[IHM-61] passes axe in each state', async () => {
    const { container } = render(
      <>
        <SheetExpectedGame
          playerName={PLAYER}
          entries={[POSTPONED, CURRENT]}
          zone={ZONE}
          now={READ_AT}
        />
        <SheetExpectedGame playerName={PLAYER} entries={[UNKNOWN]} zone={ZONE} now={READ_AT} />
        <SheetExpectedGame
          playerName={PLAYER}
          entries={[{ ...CURRENT, passedGameId: 38, opponent: null, isHome: null }]}
          zone={ZONE}
          now={TIP_OFF}
        />
      </>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
