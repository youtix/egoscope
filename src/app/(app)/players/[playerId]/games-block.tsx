import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb, isUuid } from '@/lib/db';
import {
  fetchProgress,
  nextGame,
  pendingMappings,
  seasonBaseline,
  seasonSpans,
  team,
} from '@/lib/games';
import { getParam } from '@/lib/params';
import { paramsInForce } from '@/lib/sensitivity';
import { seasonOfDate } from '@/lib/stats-engine';
import { formatGameTime, now, toEpochMs } from '@/lib/time';
import { Card, DefinitionList, EmptyState, GlossaryTerm, Notice, StatusPill } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import { refetchStatistics } from './games-block-actions';
import { baselineItems, indicatorItems, nextGameItems, progressItems } from './games-block-facts';
import { playerSeason, postseasonTeamOf, refetchableGames } from './games-block-reads';
import { RefetchForm } from './games-block-refetch';

import type { NextGameRead, ShownBaseline } from './games-block-facts';
import type { PlayerSeason } from './games-block-reads';
import type { Database } from '@/lib/db';
import type { ReadRefusal, TeamName } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { NextGame, NoGameScheduled } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { DefinitionItem, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The name of the opponent of his next game in its season, or null when the season of its day is not read (STA-26). */
async function opponentOf(db: Database, game: NextGame): Promise<TeamName | null> {
  const season = seasonOfDate(game.gameDayOn, await seasonSpans(db));
  return season.ok ? team(db, game.opponentTeamId, season.season) : null;
}

/**
 * The baselines of the season that his indicators name: its regular season and, while his
 * team plays a postseason that season, that postseason (STA-16, STA-18, CL-STA-02).
 */
async function baselinesOf(
  db: Database,
  { playerId, season, at }: Readonly<{ playerId: string; season: PlayerSeason; at: EpochMs }>,
): Promise<readonly ShownBaseline[]> {
  const { indicators, seasonGames } = season;
  if (indicators === null) {
    return [];
  }
  const params = await paramsInForce(db);
  const query = { playerId, season: indicators.indicatorSeason };
  const regular = await seasonBaseline(db, { ...query, phase: { regularSeasonAt: at } }, params);
  const teamId = postseasonTeamOf(seasonGames);
  if (teamId === null) {
    return [{ phase: 'regular_season', baseline: regular }];
  }
  const postseason = await seasonBaseline(
    db,
    { ...query, phase: { postseasonTeamId: teamId } },
    params,
  );
  return [
    { phase: 'regular_season', baseline: regular },
    { phase: 'postseason', baseline: postseason },
  ];
}

/** A sub-heading of the block. */
function Subheading({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return <h3 className="font-semibold">{children}</h3>;
}

/** What the block shows of his statistics once his mapping is established. */
type Statistics = Readonly<{
  season: PlayerSeason;
  baselines: readonly ShownBaseline[];
  progress: readonly DefinitionItem[];
  seasons: readonly SelectOption[];
  games: readonly SelectOption[];
}>;

/** His statistics: his season, its baselines, the progress of a long fetch while it runs, and the seasons and games a refetch offers, the latest first. */
async function statisticsOf(
  db: Database,
  { playerId, zone, at }: Readonly<{ playerId: string; zone: string; at: EpochMs }>,
): Promise<Statistics> {
  const season = await playerSeason(db, playerId, at);
  const baselines = await baselinesOf(db, { playerId, season, at });
  const progress = await fetchProgress(db, playerId);
  return {
    season,
    baselines,
    progress: progress.ok && !progress.value.isFinished ? progressItems(progress.value, zone) : [],
    seasons: season.seasons.toReversed().map((value) => ({ value, label: value })),
    games: refetchableGames(season.seasonGames)
      .toReversed()
      .map(({ game }) => ({
        value: String(game.id),
        label: formatGameTime(
          {
            scheduledStartAt: toEpochMs(game.scheduledStartAt),
            isStartTimeTbd: game.isStartTimeTbd,
          },
          zone,
          'full',
        ),
      })),
  };
}

/** His indicators, the progress of a long fetch, the baselines of his season and the refetch. */
function StatisticsPart({
  playerId,
  statistics,
}: Readonly<{ playerId: string; statistics: Statistics }>): ReactNode {
  const { season, baselines, progress, seasons, games } = statistics;
  return (
    <>
      {season.indicators === null ? (
        <EmptyState
          title={sentence('statistics.noStatisticsYet')}
          reason={sentence('statistics.noStatisticsReason')}
          headingLevel="h3"
        />
      ) : (
        <DefinitionList items={indicatorItems(season.indicators)} />
      )}
      {progress.length > 0 && <DefinitionList items={progress} />}
      {baselines.length > 0 && (
        <>
          <Subheading>
            <GlossaryTerm term="seasonBaseline" />
          </Subheading>
          {baselines.map((shown, index) => (
            <DefinitionList key={shown.phase} items={baselineItems(shown, index === 0)} />
          ))}
        </>
      )}
      <Subheading>{sentence('statistics.refetch')}</Subheading>
      <RefetchForm
        action={refetchStatistics.bind(null, playerId)}
        seasons={seasons}
        games={games}
      />
    </>
  );
}

/** His next game, the refusal of an unknown player being the one generic page (CL-IHM-19). */
function knownPlayer(next: Result<NextGame | NoGameScheduled, ReadRefusal>): NextGameRead {
  if (next.ok) {
    return next;
  }
  if (next.error.kind === 'player_not_found') {
    notFound();
  }
  return { ok: false, error: next.error };
}

/**
 * The games block of the player page (IHM-22, JOU-02, JOU-21, STA-30, STA-41, STA-44,
 * STA-46): his next game in the owner's zone; while his stats-source mapping is to
 * establish, one line that says why no statistics show (JOU-25); otherwise his
 * indicators, the baselines of their season, the progress of a long fetch of his career
 * and the refetch of a game, a season or his whole history. An identifier that matches no
 * player shows the one generic page (CL-IHM-19); a database that fails is told in words.
 */
export async function GamesBlock({ playerId }: Readonly<{ playerId: string }>): Promise<ReactNode> {
  if (!isUuid(playerId)) {
    // A malformed identifier names no player, and would make Postgres throw.
    return null;
  }
  // His statistics and his next game are read at the time of the request, never in a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    return <Notice tone="danger" message={sentence('statistics.gamesBlockNotRead')} />;
  }
  const { db } = database;
  const at = now();
  const next = knownPlayer(await nextGame(db, playerId, at));
  const zone = await getParam(db, 'display.timeZone');
  const opponent = next.ok && next.value.kind === 'game' ? await opponentOf(db, next.value) : null;
  const pending = await pendingMappings(db);
  const isMappingPending = pending.some((mapping) => mapping.playerId === playerId);
  const statistics = isMappingPending ? null : await statisticsOf(db, { playerId, zone, at });
  return (
    <Card title={sentence('statistics.gamesBlockTitle')}>
      <div className="flex flex-col gap-4">
        <DefinitionList items={nextGameItems(next, opponent, zone)} />
        {statistics === null ? (
          <p className="flex flex-wrap items-center gap-2">
            <StatusPill label={label('StatsSourceMappingStatus', 'to_establish')} />
            <span>{sentence('statistics.mappingToEstablishReason')}</span>
          </p>
        ) : (
          <StatisticsPart playerId={playerId} statistics={statistics} />
        )}
      </div>
    </Card>
  );
}
