import { paths } from '@/lib/navigation';
import { formatDate, formatGameTime, formatZoneStatement, toEpochMs, userDay } from '@/lib/time';
import {
  EmptyState,
  GlossaryTerm,
  LinkButton,
  PagedList,
  PageHeader,
  Pagination,
  TextLink,
} from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import { PARAMS, STATUSES } from './queries';

import type { PlayerLine, PlayersPage, PlayersQuery } from './queries';
import type { PlayerBacktestState } from '@/lib/backtests';
import type { TeamName } from '@/lib/games';
import type { NoNextGameReason } from '@/lib/stats-engine';
import type { Route } from 'next';
import type { ReactNode } from 'react';

const FIRST_PAGE = 1;

/** The current team by its location and name, or "Without team" (CL-JOU-20). */
function teamText(team: TeamName | null): string {
  return team === null ? sentence('players.withoutTeam') : `${team.location} ${team.name}`;
}

/** The backtest status, "Imported on" the owner's date of the last import (CL-JOU-14). */
function backtestText(backtest: PlayerBacktestState, zone: string): string {
  return backtest.status === 'imported'
    ? label('PlayerBacktestStatus', 'imported', {
        date: formatDate(userDay(backtest.importedAt, zone)),
      })
    : label('PlayerBacktestStatus', backtest.status);
}

/** The label of the reason why no game is scheduled (STA-26, CL-STA-20). */
function reasonText(reason: NoNextGameReason): string {
  switch (reason) {
    case 'offseason': {
      return sentence('statistics.offseason');
    }
    case 'team_eliminated': {
      return sentence('statistics.teamEliminated');
    }
    case 'player_without_team': {
      return sentence('statistics.playerWithoutTeam');
    }
    case 'schedule_not_published': {
      return sentence('statistics.scheduleNotPublished');
    }
  }
}

/**
 * The next game's start in the owner's zone, or "No game scheduled" with its reason, which
 * a schedule not read yet leaves out (STA-26, IHM-14).
 */
function NextGameText({
  nextGame,
  zone,
}: Readonly<{ nextGame: PlayerLine['nextGame']; zone: string }>): ReactNode {
  if (nextGame?.kind === 'game') {
    const tipOff = {
      scheduledStartAt: toEpochMs(nextGame.scheduledStartAt),
      isStartTimeTbd: nextGame.isStartTimeTbd,
    };
    return formatGameTime(tipOff, zone, 'short');
  }
  return (
    <span className="flex flex-wrap gap-x-2">
      <span>{sentence('statistics.noGameScheduled')}</span>
      {nextGame !== null && <span className="text-ink-muted">{reasonText(nextGame.reason)}</span>}
    </span>
  );
}

/** One fact of a player: its term, muted, and its value beside it. */
function Fact({ term, details }: Readonly<{ term: ReactNode; details: ReactNode }>): ReactNode {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-ink-muted">{term}</dt>
      <dd>{details}</dd>
    </div>
  );
}

type PlayerItemProps = Readonly<{
  player: PlayerLine;
  zone: string;
  /** Whether the labels of the defined terms are later occurrences on the screen (IHM-15). */
  plainTerms: boolean;
}>;

/** A player of the list: his name, which opens his page, and what the list shows of him (JOU-28, IHM-21). */
function PlayerItem({ player, zone, plainTerms }: PlayerItemProps): ReactNode {
  return (
    <div className="flex flex-col gap-1 border-b border-line pb-3">
      <h2 className="text-lg leading-snug font-semibold">
        <TextLink href={paths.player(player.id)} label={player.displayName} />
      </h2>
      <dl className="flex flex-col gap-1">
        <Fact term={sentence('players.currentTeam')} details={teamText(player.team)} />
        <Fact term={sentence('players.status')} details={label('PlayerStatus', player.status)} />
        <Fact
          term={<GlossaryTerm term="backtest" plain={plainTerms} />}
          details={backtestText(player.backtest, zone)}
        />
        <Fact
          term={<GlossaryTerm term="validCase" plain={plainTerms} />}
          details={formatCount(player.validCaseCount)}
        />
        <Fact
          term={sentence('statistics.nextGame')}
          details={<NextGameText nextGame={player.nextGame} zone={zone} />}
        />
      </dl>
    </div>
  );
}

/** The address of a page of the list, with the status and the name searched. */
function pageHref(query: PlayersQuery, page: number): Route {
  const params = new URLSearchParams({
    [PARAMS.status]: query.status,
    [PARAMS.search]: query.search,
    [PARAMS.page]: String(page),
  });
  return `/players?${params.toString()}`;
}

/** The move to the page before and the page after, where there are any (IHM-18). */
function PlayerPages({ page }: Readonly<{ page: PlayersPage }>): ReactNode {
  const { query, hasNextPage } = page;
  const previous = {
    href: pageHref(query, query.page - 1),
    label: sentence('interface.previousPage'),
  };
  const next = { href: pageHref(query, query.page + 1), label: sentence('interface.nextPage') };
  return (
    <Pagination
      label={sentence('interface.playerPages')}
      status={sentence('interface.pageNumber', { n: formatCount(query.page) })}
      {...(query.page > FIRST_PAGE ? { previous } : {})}
      {...(hasNextPage ? { next } : {})}
    />
  );
}

/**
 * The Players screen (IHM-21, JOU-28): the followed players of the status shown, the
 * active ones by default, searched by name and paged by `display.listPageSize` (IHM-18),
 * each with his current team, status, backtest status, total of valid cases and next
 * game, his name opening his page (IHM-17); "Add a player" opens the addition (IHM-66).
 * Without any player, the screen says why, recalls the selection criteria and offers
 * "Add a player" (IHM-54). `page` is what `readPlayers` read.
 */
export function PlayersList({ page }: Readonly<{ page: PlayersPage }>): ReactNode {
  // The screen's first label of a followed player opens its definition (IHM-15).
  const title = sentence('interface.players');
  const heading = <GlossaryTerm term="followedPlayer" label={title} />;
  const newPlayerLink = (
    <LinkButton
      href={paths.newPlayer()}
      label={sentence('interface.addPlayer')}
      variant="primary"
    />
  );
  if (!page.hasFollowedPlayers) {
    return (
      <>
        <PageHeader title={heading} />
        <EmptyState
          title={sentence('interface.noPlayerFollowed')}
          reason={sentence('interface.noPlayerReason')}
          action={newPlayerLink}
        />
      </>
    );
  }
  const { query, players, zone } = page;
  return (
    <>
      <PageHeader title={heading} description={formatZoneStatement(zone)} actions={newPlayerLink} />
      <PagedList
        label={title}
        filter={{
          path: paths.players(),
          fields: [
            {
              kind: 'choice',
              label: sentence('players.status'),
              name: PARAMS.status,
              options: STATUSES.map((status) => ({
                value: status,
                label: label('PlayerStatus', status),
              })),
              value: query.status,
            },
            {
              kind: 'search',
              label: sentence('interface.searchByName'),
              name: PARAMS.search,
              value: query.search,
            },
          ],
          applyLabel: sentence('interface.showPlayers'),
        }}
        items={players.map((player, index) => ({
          key: player.id,
          content: <PlayerItem player={player} zone={zone} plainTerms={index > 0} />,
        }))}
        emptyState={
          <EmptyState
            title={sentence('interface.noPlayerToShow')}
            reason={sentence('interface.noPlayerMatches')}
          />
        }
        pagination={(query.page > FIRST_PAGE || page.hasNextPage) && <PlayerPages page={page} />}
      />
    </>
  );
}
