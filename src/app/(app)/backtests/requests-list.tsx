import { paths } from '@/lib/navigation';
import { formatGameTime, formatTimeRemaining, formatZoneStatement, toEpochMs } from '@/lib/time';
import {
  EmptyState,
  GlossaryTerm,
  LinkButton,
  PagedList,
  PageHeader,
  Pagination,
  TextLink,
} from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { PARAMS, STATUSES } from './queries';

import type { RequestsPage, RequestsQuery } from './queries';
import type { BacktestRequestStatus, RequestDeadline, RequestSummary } from '@/lib/backtests';
import type { NoNextGameReason } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';
import type { ReactNode } from 'react';

const FIRST_PAGE = 1;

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

type DeadlineProps = Readonly<{
  deadline: RequestDeadline;
  /** The owner's time zone. */
  zone: string;
  /** The instant of the read, from which the time remaining is counted. */
  at: EpochMs;
}>;

/**
 * A request's deadline (BKT-16, IHM-26): its next game's start in the owner's zone with the
 * time remaining, or "The game has started" once it has; "No game scheduled" with its
 * reason; or why the games could not be read (STA-48, CL-STA-28).
 */
function DeadlineText({ deadline, zone, at }: DeadlineProps): ReactNode {
  switch (deadline.kind) {
    case 'game': {
      const tipOff = {
        scheduledStartAt: toEpochMs(deadline.scheduledStartAt),
        isStartTimeTbd: deadline.isStartTimeTbd,
      };
      return (
        <span className="flex flex-wrap gap-x-2">
          <span>{formatGameTime(tipOff, zone, 'short')}</span>
          <span className="text-ink-muted">
            {formatTimeRemaining(tipOff, at, zone) ?? sentence('backtests.gameStarted')}
          </span>
        </span>
      );
    }
    case 'no_game_scheduled': {
      return (
        <span className="flex flex-wrap gap-x-2">
          <span>{sentence('statistics.noGameScheduled')}</span>
          <span className="text-ink-muted">{reasonText(deadline.reason)}</span>
        </span>
      );
    }
    case 'schedule_not_read': {
      return sentence('backtests.deadlineScheduleNotRead');
    }
    case 'player_not_found': {
      return sentence('backtests.deadlinePlayerNotFound');
    }
  }
}

/** One fact of a request: its term, muted, and its value beside it. */
function Fact({ term, details }: Readonly<{ term: ReactNode; details: ReactNode }>): ReactNode {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-ink-muted">{term}</dt>
      <dd>{details}</dd>
    </div>
  );
}

/** A request of the list: its player, who opens it, and its reference, trigger and deadline (IHM-26). */
function RequestItem({
  request,
  zone,
  at,
}: Readonly<{ request: RequestSummary; zone: string; at: EpochMs }>): ReactNode {
  return (
    <div className="flex flex-col gap-1 border-b border-line pb-3">
      <h2 className="text-lg leading-snug font-semibold">
        <TextLink href={paths.request(request.id)} label={request.player.displayName} />
      </h2>
      <dl className="flex flex-col gap-1">
        <Fact term={sentence('backtests.reference')} details={request.reference} />
        <Fact
          term={sentence('backtests.trigger')}
          details={valueLabel('BacktestRequestTrigger', request.trigger)}
        />
        <Fact
          term={sentence('backtests.deadline')}
          details={<DeadlineText deadline={request.deadline} zone={zone} at={at} />}
        />
      </dl>
    </div>
  );
}

/** What the list shows instead of requests of `status`: what is missing and how a request is born (IHM-56). */
function EmptyStatus({ status }: Readonly<{ status: BacktestRequestStatus }>): ReactNode {
  switch (status) {
    case 'to_do': {
      return (
        <EmptyState
          title={sentence('backtests.noRequestToDo')}
          reason={sentence('backtests.noRequestToDoReason')}
          action={<LinkButton href={paths.players()} label={sentence('backtests.openPlayers')} />}
        />
      );
    }
    case 'imported': {
      return (
        <EmptyState
          title={sentence('backtests.noRequestImported')}
          reason={sentence('backtests.noRequestImportedReason')}
        />
      );
    }
    case 'canceled': {
      return (
        <EmptyState
          title={sentence('backtests.noRequestCanceled')}
          reason={sentence('backtests.noRequestCanceledReason')}
        />
      );
    }
  }
}

/** The address of a page of the list, with the status. */
function pageHref(query: RequestsQuery, page: number): Route {
  const params = new URLSearchParams({
    [PARAMS.status]: query.status,
    [PARAMS.page]: String(page),
  });
  return `/backtests?${params.toString()}`;
}

/**
 * What the list shows when it has no request to show (IHM-56, IHM-18): on the first page,
 * why the status is empty and how a request is born; on a later page, that the page is
 * past the last request, with the way back to the first page.
 */
function EmptyRequests({ query }: Readonly<{ query: RequestsQuery }>): ReactNode {
  if (query.page > FIRST_PAGE) {
    return (
      <EmptyState
        title={sentence('backtests.pageWithoutRequest')}
        reason={sentence('backtests.pageWithoutRequestReason')}
        action={
          <LinkButton
            href={pageHref(query, FIRST_PAGE)}
            label={sentence('backtests.goToFirstPage')}
          />
        }
      />
    );
  }
  return <EmptyStatus status={query.status} />;
}

/** The move to the page before and the page after, where there are any (IHM-18). */
function RequestPages({ page }: Readonly<{ page: RequestsPage }>): ReactNode {
  const { query, hasNextPage } = page;
  const previous = {
    href: pageHref(query, query.page - 1),
    label: sentence('interface.previousPage'),
  };
  const next = { href: pageHref(query, query.page + 1), label: sentence('interface.nextPage') };
  return (
    <Pagination
      label={sentence('backtests.requestPages')}
      status={sentence('interface.pageNumber', { n: formatCount(query.page) })}
      {...(query.page > FIRST_PAGE ? { previous } : {})}
      {...(hasNextPage ? { next } : {})}
    />
  );
}

/**
 * The Backtest requests screen (IHM-26): the requests of the status shown, the requests to
 * do by default, newest first and paged by `display.listPageSize` (IHM-18), each with its
 * player, who opens it, its reference, trigger and deadline. An empty status says how a
 * request is born (IHM-56). `page` is what `readRequests` read.
 */
export function RequestsList({ page }: Readonly<{ page: RequestsPage }>): ReactNode {
  const { query, requests, zone, at } = page;
  const title = sentence('interface.backtestRequests');
  return (
    <>
      <PageHeader
        title={<GlossaryTerm term="backtestRequest" label={title} />}
        description={formatZoneStatement(zone)}
      />
      <PagedList
        label={title}
        filter={{
          path: paths.backtestRequests(),
          fields: [
            {
              kind: 'choice',
              label: sentence('players.status'),
              name: PARAMS.status,
              options: STATUSES.map((status) => ({
                value: status,
                label: label('BacktestRequestStatus', status),
              })),
              value: query.status,
            },
          ],
          applyLabel: sentence('backtests.showRequests'),
        }}
        items={requests.map((request) => ({
          key: String(request.id),
          content: <RequestItem request={request} zone={zone} at={at} />,
        }))}
        emptyState={<EmptyRequests query={query} />}
        pagination={(query.page > FIRST_PAGE || page.hasNextPage) && <RequestPages page={page} />}
      />
    </>
  );
}
