// The facts of the games block of the player page, as its definition lists show them:
// his next game, his indicators, a season baseline and the progress of a long fetch, each
// written by the formatters of `@/lib/time` and `@/lib/wording` (IHM-22, IHM-61).
import { formatDate, formatGameTime, toEpochMs, toIsoDate, userDay } from '@/lib/time';
import { Badge, GlossaryTerm } from '@/lib/ui';
import {
  formatCount,
  formatDecimal,
  formatIndex,
  label,
  sentence,
  valueLabel,
} from '@/lib/wording';

import type { FetchProgress, ReadRefusal, TeamName } from '@/lib/games';
import type {
  NextGame,
  NoGameScheduled,
  PlayerIndicators,
  SeasonBaseline,
} from '@/lib/stats-engine';
import type { DefinitionItem } from '@/lib/ui';

/** His next game as `games.nextGame` reads it, once a known player is established. */
export type NextGameRead = Readonly<
  | { ok: true; value: NextGame | NoGameScheduled }
  | { ok: false; error: Extract<ReadRefusal, { kind: 'schedule_not_read' }> }
>;

/** A season baseline that the block shows, with its phase (STA-16, STA-18). */
export type ShownBaseline = Readonly<{
  phase: 'regular_season' | 'postseason';
  baseline: SeasonBaseline;
}>;

// The average minutes have one decimal, as the minutes of a case do (STA-12).
const ONE_DECIMAL = 1;

/**
 * His next game: its start in the owner's zone with its US date and part of day when they
 * differ, or its day and "time TBD", its opponent, home or away and its phase; or "No game
 * scheduled" with its reason; or the seasons whose schedule is not read yet (STA-26,
 * STA-30, STA-31, CL-STA-14, CL-STA-20, CL-TRV-02).
 */
export function nextGameItems(
  next: NextGameRead,
  opponent: TeamName | null,
  zone: string,
): readonly DefinitionItem[] {
  const term = sentence('statistics.nextGame');
  if (!next.ok) {
    const [first, second] = next.error.candidates;
    return [{ term, details: sentence('statistics.scheduleNotRead', { first, second }) }];
  }
  const game = next.value;
  if (game.kind === 'no_game_scheduled') {
    const details = (
      <span className="flex flex-wrap gap-x-2">
        <span>{sentence('statistics.noGameScheduled')}</span>
        <span className="text-ink-muted">{valueLabel('NoNextGameReason', game.reason)}</span>
      </span>
    );
    return [{ term, details }];
  }
  return [
    {
      term,
      details: formatGameTime(
        { scheduledStartAt: toEpochMs(game.scheduledStartAt), isStartTimeTbd: game.isStartTimeTbd },
        zone,
        'full',
      ),
    },
    {
      term: sentence('interface.opponent'),
      details:
        opponent === null
          ? sentence('interface.unknownValue')
          : sentence('interface.teamName', opponent),
    },
    { term: sentence('interface.homeOrAway'), details: valueLabel('GameVenue', game.venue) },
    { term: sentence('statistics.phase'), details: valueLabel('GamePhase', game.phase) },
  ];
}

/**
 * His minutes per game played. Without an average, he played no game that season, or the
 * minutes of none of those he played can be used: a suspect line, or one without a known
 * time on court, counts as a game played and stays out of the average (CL-STA-21, CL-JOU-15).
 */
function minutesPerGame(stored: PlayerIndicators): string {
  const minutes = stored.averageMinutesThisSeason;
  if (minutes !== null) {
    return formatDecimal(minutes, ONE_DECIMAL);
  }
  return stored.gamesPlayedThisSeason === 0
    ? sentence('statistics.noGamePlayed')
    : sentence('interface.unknownValue');
}

/**
 * His indicators of the season they name: the games he played and his minutes per game
 * played, the date of his last game played and the team games he missed in a row since,
 * never a cause (JOU-02, JOU-21, STA-46).
 */
export function indicatorItems(stored: PlayerIndicators): readonly DefinitionItem[] {
  const none = sentence('statistics.noGamePlayed');
  const lastOn = stored.lastGamePlayedOn;
  return [
    { term: sentence('sensitivity.season'), details: stored.indicatorSeason },
    {
      term: sentence('statistics.gamesPlayed'),
      details: formatCount(stored.gamesPlayedThisSeason),
    },
    {
      term: sentence('statistics.minutesPerGame'),
      details: minutesPerGame(stored),
    },
    {
      term: sentence('statistics.lastGamePlayed'),
      details: lastOn === null ? none : formatDate(toIsoDate(lastOn)),
    },
    {
      term: sentence('statistics.consecutiveGamesMissed'),
      details: formatCount(stored.consecutiveTeamGamesMissed),
    },
  ];
}

/**
 * A season baseline: its phase and its games, its mean and standard deviation when it has
 * both, and its status, marked partial when it is (STA-16 to STA-24, IHM-22, IHM-61).
 */
export function baselineItems(
  { phase, baseline }: ShownBaseline,
  isFirst: boolean,
): readonly DefinitionItem[] {
  const { mean, standardDeviation } = baseline;
  const figures =
    mean === null || standardDeviation === null
      ? []
      : [
          { term: sentence('sensitivity.seasonMean'), details: formatIndex(mean) },
          {
            term: sentence('sensitivity.seasonStandardDeviation'),
            details: formatIndex(standardDeviation),
          },
        ];
  return [
    {
      term: sentence('sensitivity.baselinePhase'),
      details: (
        <span className="flex flex-wrap gap-x-2">
          <span>{valueLabel('BaselinePhase', phase)}</span>
          <span>
            {sentence('sensitivity.baselineGames', { k: formatCount(baseline.gameCount) })}
          </span>
        </span>
      ),
    },
    ...figures,
    {
      term: <GlossaryTerm term="seasonBaselineStatus" plain={!isFirst} />,
      key: 'status',
      details: (
        <span className="flex flex-wrap items-center gap-2">
          <span>{label('SeasonBaselineStatus', baseline.status)}</span>
          {baseline.isPartial && <Badge label={sentence('sensitivity.partialBaseline')} />}
        </span>
      ),
    },
  ];
}

/** The progress of a long fetch of his career, "9 of 14 seasons", and its estimated end once a quota is entered (STA-41). */
export function progressItems(progress: FetchProgress, zone: string): readonly DefinitionItem[] {
  const { seasonsRead: read, seasonsTotal: total, estimatedEndAt } = progress;
  return [
    {
      term: sentence('statistics.careerFetch'),
      details: sentence('statistics.seasonsRead', {
        read: formatCount(read),
        total: formatCount(total),
      }),
    },
    ...(estimatedEndAt === null
      ? []
      : [
          {
            term: sentence('statistics.estimatedEnd'),
            details: formatDate(userDay(estimatedEndAt, zone)),
          },
        ]),
  ];
}
