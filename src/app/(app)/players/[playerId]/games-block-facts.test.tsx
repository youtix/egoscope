import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { err, ok } from '@/lib/result';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';
import { DefinitionList } from '@/lib/ui';
import { assertNoBettingWords } from '@/lib/wording';

import { baselineItems, indicatorItems, nextGameItems, progressItems } from './games-block-facts';

import type { NextGameRead } from './games-block-facts';
import type { NextGame, NoNextGameReason, PlayerIndicators } from '@/lib/stats-engine';
import type { DefinitionItem } from '@/lib/ui';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
const OPPONENT = { teamId: 12, name: 'Comets', location: 'Harbor City', abbreviation: 'HCC' };
// CA-STA-08: 19:30 US Eastern time on 14 March 2025, already summer time there (UTC-4)
// and not yet in Paris (UTC+1).
const MARCH_GAME_AT = toEpochMs(Date.UTC(2025, 2, 14, 23, 30));
// The estimated end of a long fetch: 23:30 UTC on 28 November 2026, 00:30 on 29 November in Paris.
const ESTIMATED_END_AT = toEpochMs(Date.UTC(2026, 10, 28, 23, 30));
// The words of a cause of absence, which the block never writes (JOU-21).
const CAUSE_WORDS = /injur|suspen|personal|illness|cause/iu;

/** His next game, an away regular-season game against the Comets, at `at`. */
function upcoming(overrides: Partial<NextGame> = {}): NextGameRead {
  return ok({
    kind: 'game',
    gameId: 501,
    scheduledStartAt: MARCH_GAME_AT,
    isStartTimeTbd: false,
    gameDayOn: '2025-03-14',
    phase: 'regular_season',
    opponentTeamId: OPPONENT.teamId,
    venue: 'away',
    lastGamePlayedOn: '2025-03-12',
    ...overrides,
  });
}

/** His indicators of 2024-25: 41 games played, 31.46 minutes, his last game on 4 March, 5 missed since. */
function stored(overrides: Partial<PlayerIndicators> = {}): PlayerIndicators {
  return {
    indicatorSeason: '2024-25',
    gamesPlayedThisSeason: 41,
    averageMinutesThisSeason: 31.46,
    lastGamePlayedId: 77,
    lastGamePlayedOn: '2025-03-04',
    consecutiveTeamGamesMissed: 5,
    ...overrides,
  };
}

/** The facts `items` as a definition list shows them, each term with its written value. */
function shown(items: readonly DefinitionItem[]) {
  const view = render(<DefinitionList items={items} />);
  const definitions = screen.getAllByRole('definition');
  // A term that opens its definition is named by its button, its definition aside.
  const facts = screen
    .getAllByRole('term')
    .map((term, index) => [
      within(term).queryByRole('button')?.textContent ?? term.textContent,
      definitions[index]?.textContent,
    ]);
  return { ...view, facts };
}

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('nextGameItems', () => {
  it('[CA-STA-08] [STA-30] [CL-TRV-02] shows a 19:30 Eastern game of 14 March 2025 at 00:30 on Saturday 15 March in Paris, Friday evening in the US', async () => {
    const { container, facts } = shown(nextGameItems(upcoming(), OPPONENT, PARIS));

    expect(facts).toStrictEqual([
      ['Next game', 'Saturday 15 March 2025, 00:30 Paris time — Friday evening in the US'],
      ['Opponent', 'Harbor City Comets'],
      ['Home or away', 'Away'],
      ['Phase', 'Regular season'],
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-30] [CL-TRV-02] recalls no US date when it is the date of the zone in use', () => {
    const { facts } = shown(nextGameItems(upcoming(), OPPONENT, 'America/Chicago'));

    expect(facts[0]).toStrictEqual(['Next game', 'Friday 14 March 2025, 18:30 Chicago time']);
  });

  it('[STA-31] [CL-STA-14] shows a game whose time is to be determined on its US date with "time TBD", never 00:00', () => {
    const tbd = upcoming({
      scheduledStartAt: gameDayStart(toIsoDate('2025-03-14')),
      isStartTimeTbd: true,
      venue: 'home',
      phase: 'playoffs',
    });

    const { facts } = shown(nextGameItems(tbd, OPPONENT, PARIS));

    expect(facts).toStrictEqual([
      ['Next game', 'Friday 14 March 2025, time TBD'],
      ['Opponent', 'Harbor City Comets'],
      ['Home or away', 'Home'],
      ['Phase', 'Playoffs'],
    ]);
  });

  it('[STA-26] writes the opponent as unknown when its name is not read', () => {
    const { facts } = shown(nextGameItems(upcoming({ phase: 'play_in' }), null, PARIS));

    expect(facts.slice(1)).toStrictEqual([
      ['Opponent', 'Unknown'],
      ['Home or away', 'Away'],
      ['Phase', 'Play-in'],
    ]);
  });

  it.each<readonly [NoNextGameReason, string]>([
    ['offseason', 'Offseason'],
    ['team_eliminated', 'Team eliminated'],
    ['player_without_team', 'Player without a team'],
    ['schedule_not_published', 'Schedule not published'],
  ])('[STA-26] writes "No game scheduled" with its reason, %s', (reason, written) => {
    const { facts } = shown(
      nextGameItems(ok({ kind: 'no_game_scheduled', reason }), OPPONENT, PARIS),
    );

    expect(facts).toStrictEqual([['Next game', `No game scheduled${written}`]]);
    expect(screen.getByText(written)).toBeInTheDocument();
  });

  it('[STA-48] names the two seasons whose schedule is not read when the next game cannot be known', () => {
    const refused: NextGameRead = err({
      kind: 'schedule_not_read',
      candidates: ['2025-26', '2026-27'],
    });

    const { facts } = shown(nextGameItems(refused, null, PARIS));

    expect(facts).toStrictEqual([
      [
        'Next game',
        'Not known yet: the schedule of 2025-26 or 2026-27 is not read from the stats source.',
      ],
    ]);
  });
});

describe('indicatorItems', () => {
  it('[CA-STA-16] [JOU-21] [JOU-02] [STA-46] shows his games and minutes of the season, five games missed in a row and his last game, never a cause', async () => {
    const { container, facts } = shown(indicatorItems(stored()));

    expect(facts).toStrictEqual([
      ['Season', '2024-25'],
      ['Games played', '41'],
      ['Minutes per game', '31.5'],
      ['Last game played', 'Tue 4 Mar 2025'],
      ['Consecutive games missed', '5'],
    ]);
    expect(container).not.toHaveTextContent(CAUSE_WORDS);
    assertNoBettingWords(container.textContent);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[JOU-02] [JOU-21] writes "No game played" for his minutes and his last game before he played one', () => {
    const { facts } = shown(
      indicatorItems(
        stored({
          gamesPlayedThisSeason: 0,
          averageMinutesThisSeason: null,
          lastGamePlayedId: null,
          lastGamePlayedOn: null,
          consecutiveTeamGamesMissed: 0,
        }),
      ),
    );

    expect(facts).toStrictEqual([
      ['Season', '2024-25'],
      ['Games played', '0'],
      ['Minutes per game', 'No game played'],
      ['Last game played', 'No game played'],
      ['Consecutive games missed', '0'],
    ]);
  });

  it('[JOU-02] [CL-STA-21] [CL-JOU-15] writes his minutes as unknown, never "No game played", when he played and the minutes of no game can be used', () => {
    const { facts } = shown(
      indicatorItems(
        stored({
          gamesPlayedThisSeason: 1,
          averageMinutesThisSeason: null,
          lastGamePlayedOn: '2024-10-22',
          consecutiveTeamGamesMissed: 0,
        }),
      ),
    );

    expect(facts).toStrictEqual([
      ['Season', '2024-25'],
      ['Games played', '1'],
      ['Minutes per game', 'Unknown'],
      ['Last game played', 'Tue 22 Oct 2024'],
      ['Consecutive games missed', '0'],
    ]);
  });
});

describe('baselineItems', () => {
  it('[STA-16] [STA-24] [IHM-15] shows a final baseline with its games, mean, deviation and partial status, its status label opening its definition', async () => {
    const { container, facts } = shown(
      baselineItems(
        {
          phase: 'regular_season',
          baseline: {
            gameCount: 14,
            isPartial: true,
            status: 'final',
            mean: 0.4512,
            standardDeviation: 0.12,
          },
        },
        true,
      ),
    );

    expect(facts).toStrictEqual([
      ['Baseline', 'Regular season14 games'],
      ['Mean', '0.451'],
      ['SD', '0.120'],
      ['Status', 'Finalpartial'],
    ]);
    expect(screen.getByRole('button', { name: 'Status' })).toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-24] [IHM-61] shows a building baseline with its games and status, and no figure while its deviation is missing', () => {
    const { facts } = shown(
      baselineItems(
        {
          phase: 'postseason',
          baseline: {
            gameCount: 1,
            isPartial: false,
            status: 'building',
            mean: -0.2,
            standardDeviation: null,
          },
        },
        false,
      ),
    );

    expect(facts).toStrictEqual([
      ['Baseline', 'Postseason1 game'],
      ['Status', 'Being built'],
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('[STA-19] [IHM-61] shows an insufficient baseline with its games and status, and no figure while its mean is missing', () => {
    const { facts } = shown(
      baselineItems(
        {
          phase: 'regular_season',
          baseline: {
            gameCount: 0,
            isPartial: false,
            status: 'insufficient',
            mean: null,
            standardDeviation: 0.3,
          },
        },
        true,
      ),
    );

    expect(facts).toStrictEqual([
      ['Baseline', 'Regular season0 games'],
      ['Status', 'Insufficient'],
    ]);
  });
});

describe('progressItems', () => {
  it('[STA-41] writes the progress of a long fetch of his career, "9 of 14 seasons", and its estimated end in the zone in use', async () => {
    const progress = {
      seasonsRead: 9,
      seasonsTotal: 14,
      isFinished: false,
      estimatedEndAt: ESTIMATED_END_AT,
    };

    const { container, facts } = shown(progressItems(progress, PARIS));

    expect(facts).toStrictEqual([
      ['Career fetch', '9 of 14 seasons'],
      ['Estimated end', 'Sun 29 Nov 2026'],
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-41] writes the estimated end on its day in the zone in use', () => {
    const { facts } = shown(
      progressItems(
        {
          seasonsRead: 9,
          seasonsTotal: 14,
          isFinished: false,
          estimatedEndAt: ESTIMATED_END_AT,
        },
        'America/New_York',
      ),
    );

    expect(facts[1]).toStrictEqual(['Estimated end', 'Sat 28 Nov 2026']);
  });

  it('[STA-41] writes no end while no quota is entered', () => {
    const { facts } = shown(
      progressItems(
        { seasonsRead: 1, seasonsTotal: 1, isFinished: false, estimatedEndAt: null },
        PARIS,
      ),
    );

    expect(facts).toStrictEqual([['Career fetch', '1 of 1 season']]);
  });
});
