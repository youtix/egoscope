import { requestsToDo } from '@/lib/backtests';
import { dailyUpdateState, fetchProgress } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { requestDeadlineText } from '@/lib/screen-parts';
import { formatDate, toEpochMs, userDay } from '@/lib/time';
import { Card, DefinitionList, EmptyState, GlossaryTerm, TextLink } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { dailyUpdateLine } from './daily-update-line';
import { statusContext } from './queries';

import type { StatusContext } from './queries';
import type { RequestSummary } from '@/lib/backtests';
import type { FetchProgress } from '@/lib/games';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The facts of a request to do: its reference, its deadline and, before its game, the time remaining. */
function requestFacts(
  { reference, deadline }: RequestSummary,
  { at, zone }: StatusContext,
): readonly DefinitionItem[] {
  const shown =
    deadline.kind === 'game'
      ? {
          kind: deadline.kind,
          scheduledStartAt: toEpochMs(deadline.scheduledStartAt),
          isStartTimeTbd: deadline.isStartTimeTbd,
        }
      : deadline;
  const text = requestDeadlineText(shown, at, zone);
  return [
    { term: sentence('backtests.requestReference'), details: reference },
    { term: sentence('backtests.requestDeadline'), details: text.deadline },
    ...(text.timeRemaining === null
      ? []
      : [{ term: sentence('backtests.requestTimeRemaining'), details: text.timeRemaining }]),
  ];
}

type RequestsProps = Readonly<{ requests: readonly RequestSummary[]; context: StatusContext }>;

/** The number of the requests to do, then each one, or why there is none (TRV-46, IHM-56). */
function RequestsToDo({ requests, context }: RequestsProps): ReactNode {
  if (requests.length === 0) {
    return (
      <EmptyState
        title={sentence('backtests.noRequestToDo')}
        reason={sentence('backtests.noRequestToDoReason')}
        headingLevel="h4"
      />
    );
  }
  return (
    <>
      <p>{sentence('crossCutting.statusPendingRequests', { n: formatCount(requests.length) })}</p>
      <ul className="flex flex-col gap-6">
        {requests.map((request) => (
          <li key={request.id} className="flex flex-col gap-3">
            <TextLink href={paths.request(request.id)} label={request.player.displayName} />
            <DefinitionList items={requestFacts(request, context)} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** The progress of the installation's statistics: the seasons read and, once a quota gives one, the estimated end (STA-41). */
function progressItems(progress: FetchProgress, zone: string): readonly DefinitionItem[] {
  const { seasonsRead, seasonsTotal, estimatedEndAt } = progress;
  return [
    {
      term: sentence('crossCutting.statusPendingFetch'),
      details: sentence('statistics.seasonsRead', {
        read: formatCount(seasonsRead),
        total: formatCount(seasonsTotal),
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

type FetchProps = Readonly<{
  progress: Awaited<ReturnType<typeof fetchProgress>>;
  zone: string;
}>;

/** The statistics fetch while it lasts, or that its source is not set up, without a value of the configuration (STA-41, TRV-64). */
function StatisticsFetch({ progress, zone }: FetchProps): ReactNode {
  if (!progress.ok) {
    return <p>{sentence('crossCutting.statusPendingNoSource')}</p>;
  }
  return progress.value.isFinished ? null : (
    <DefinitionList items={progressItems(progress.value, zone)} />
  );
}

/**
 * The pending work on the status screen (TRV-46): the backtest requests to do, the progress
 * of the installation's statistics while they are being read (STA-41), and the line of the
 * daily update while it waits for its source or after a late day (CL-TRV-23). It only reads.
 */
export async function PendingSection(): Promise<ReactNode> {
  const context = await statusContext();
  const { db, zone, params, at } = context;
  const [requests, progress, update] = await Promise.all([
    requestsToDo(db, at),
    fetchProgress(db),
    dailyUpdateState(db, { at, timeZone: zone }),
  ]);
  const startTime = params.get('scheduler.statsUpdateTime');
  return (
    <Card title={sentence('crossCutting.statusPendingWork')}>
      <h3 className="font-semibold">
        <GlossaryTerm term="backtestRequest" label={valueLabel('TodoSection', 'requests_to_do')} />
      </h3>
      <RequestsToDo requests={requests} context={context} />
      <StatisticsFetch progress={progress} zone={zone} />
      {update !== null && <p>{dailyUpdateLine(update, { at, zone, startTime })}</p>}
    </Card>
  );
}
