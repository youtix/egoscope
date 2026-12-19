import { io } from 'next/cache';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { get, reductionOptions } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { history, remainingRefusals } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { NotKeptOffline } from '@/lib/offline';
import { getParam } from '@/lib/params';
import { getType } from '@/lib/taxonomy';
import {
  formatDate,
  formatGameTime,
  formatInstant,
  formatTimeRemaining,
  formatZoneStatement,
  now,
  toEpochMs,
  toIsoDate,
} from '@/lib/time';
import {
  Badge,
  Card,
  DefinitionList,
  GlossaryTerm,
  LinkButton,
  StatusPill,
  TextLink,
} from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import { cancelRequest, reduceRequest, updateRequest } from './request-block-actions';
import { RequestActions } from './request-block-forms';
import { periodText } from './request-period';

import type { RequestDeadline, RequestDetail, RequestType } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { RemainingRefusal } from '@/lib/imports';
import type { NoNextGameReason } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { DefinitionItem, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The database of the request and the owner's zone, read once for the header and the block (IHM-14, CL-IHM-04). */
const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The request page cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

/** The statement at the top of the request page of the zone its times are written in, "Times in Paris time" (CL-IHM-04). */
export async function requestZoneStatement(): Promise<string> {
  const { zone } = await screenContext();
  return formatZoneStatement(zone);
}

/** The label of the reason why no game is scheduled (STA-26, CL-STA-20). */
function noGameReason(reason: NoNextGameReason): string {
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
 * What the deadline says when it names no game: "No game scheduled" with its reason
 * (STA-26), or why the schedule could not tell, which is no claim that no game is
 * scheduled (CL-STA-28).
 */
function noGameText(deadline: Exclude<RequestDeadline, Readonly<{ kind: 'game' }>>): string {
  switch (deadline.kind) {
    case 'no_game_scheduled': {
      return `${sentence('statistics.noGameScheduled')}: ${noGameReason(deadline.reason)}`;
    }
    case 'schedule_not_read': {
      return sentence('backtests.requestScheduleNotRead');
    }
    case 'player_not_found': {
      return sentence('backtests.requestPlayerNotFound');
    }
  }
}

/**
 * The deadline of a request to do and its time remaining (BKT-16, CL-BKT-24): the next
 * game in full in the owner's zone, "time TBD" and whole days for a time to be determined,
 * no time remaining once it started; or, without a game, what `noGameText` says.
 */
function deadlineFacts(deadline: RequestDeadline, at: EpochMs, zone: string): DefinitionItem[] {
  const term = sentence('backtests.requestDeadline');
  if (deadline.kind !== 'game') {
    return [{ term, details: noGameText(deadline) }];
  }
  const game = {
    scheduledStartAt: toEpochMs(deadline.scheduledStartAt),
    isStartTimeTbd: deadline.isStartTimeTbd,
  };
  const remaining = formatTimeRemaining(game, at, zone);
  return [
    { term, details: formatGameTime(game, zone, 'full') },
    ...(remaining === null
      ? []
      : [{ term: sentence('backtests.requestTimeRemaining'), details: remaining }]),
  ];
}

/** When and why a canceled request was canceled: the owner's words, the closed reason, or none (BKT-14). */
function cancellationFacts(request: RequestDetail, zone: string): DefinitionItem[] {
  const { cancellation } = request;
  if (cancellation === null) {
    return [];
  }
  const closedReason =
    cancellation.reasonCode === null
      ? sentence('backtests.requestNoReason')
      : valueLabel('RequestCancellationReason', cancellation.reasonCode);
  return [
    {
      term: sentence('backtests.requestCanceledOn'),
      details: formatInstant(cancellation.at, zone, 'full'),
    },
    { term: sentence('backtests.requestReason'), details: cancellation.reasonText ?? closedReason },
  ];
}

/**
 * The trigger of a request with what it names (IHM-27): the type whose validation,
 * reactivation or broadening created it, or the request whose incomplete import did.
 */
async function triggerOf(db: Database, request: RequestDetail): Promise<ReactNode> {
  const trigger = valueLabel('BacktestRequestTrigger', request.trigger);
  if (request.triggerEventTypeId !== null) {
    const type = await getType(db, request.triggerEventTypeId);
    const name = type?.sheet.name ?? request.triggerEventTypeId;
    return (
      <span className="flex flex-wrap gap-x-2">
        <span>{trigger}</span>
        <TextLink href={paths.typeSheet(request.triggerEventTypeId)} label={name} />
      </span>
    );
  }
  if (request.triggerImportId !== null) {
    const imports = await history(db, request.player.id);
    const origin = imports.find((entry) => entry.importId === request.triggerImportId);
    if (origin !== undefined) {
      return (
        <span className="flex flex-wrap gap-x-2">
          <span>{trigger}</span>
          <TextLink
            href={paths.request(origin.backtestRequestId)}
            label={origin.requestReference}
          />
        </span>
      );
    }
  }
  return trigger;
}

/** What the request is: its player, reference, trigger, kind, status, deadline or cancellation (IHM-27). */
async function factsOf(
  db: Database,
  request: RequestDetail,
  { at, zone }: Readonly<{ at: EpochMs; zone: string }>,
): Promise<readonly DefinitionItem[]> {
  return [
    {
      term: <GlossaryTerm term="followedPlayer" />,
      key: 'player',
      details: (
        <TextLink href={paths.player(request.player.id)} label={request.player.displayName} />
      ),
    },
    { term: sentence('backtests.requestReference'), details: request.reference },
    { term: sentence('backtests.requestTrigger'), details: await triggerOf(db, request) },
    {
      term: sentence('backtests.requestKind'),
      details: valueLabel('BacktestRequestKind', request.kind),
    },
    {
      term: sentence('backtests.requestStatus'),
      details: <StatusPill label={label('BacktestRequestStatus', request.status)} />,
    },
    ...(request.status === 'to_do' ? deadlineFacts(request.deadline, at, zone) : []),
    ...cancellationFacts(request, zone),
  ];
}

/** The requested types with their periods, flagged when the prompt used an earlier sheet version (IHM-27, TAX-23). */
function RequestedTypes({ types }: Readonly<{ types: readonly RequestType[] }>): ReactNode {
  return (
    <Card title={sentence('backtests.requestedTypes')}>
      <ul className="flex flex-col gap-3">
        {types.map((type) => (
          <li key={type.eventTypeId} className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{type.name}</span>
              {type.isSheetOutdated && <Badge label={sentence('backtests.requestOutdatedSheet')} />}
            </span>
            <span>{periodText(type.periodStartOn, type.periodEndOn)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The four steps of the research, from the copy of the prompt to the paste of its result (IHM-27). */
function HowTo(): ReactNode {
  const steps = [
    sentence('backtests.requestHowToCopy'),
    sentence('backtests.requestHowToResearch'),
    sentence('backtests.requestHowToCopyAnswer'),
    sentence('backtests.requestHowToPaste'),
  ];
  return (
    <Card title={sentence('backtests.requestHowTo')}>
      <ol className="flex list-decimal flex-col gap-2 pl-6">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </Card>
  );
}

/** One refused event of the last import as read: its rank, type and date, and its reason (IMP-24). */
function refusalItem(refusal: RemainingRefusal): DefinitionItem {
  const missing = sentence('backtests.requestNotProvided');
  return {
    term: sentence('backtests.requestRefusedEvent', {
      n: String(refusal.position),
      type: refusal.eventTypeAsRead ?? missing,
      date: refusal.dateAsRead ?? missing,
    }),
    details: valueLabel('ImportRefusalReason', refusal.reason),
  };
}

/** The events refused at the request's last import, which the backtest lacks until corrected (IMP-24). */
function RemainingRefusals({
  refusals,
}: Readonly<{ refusals: readonly RemainingRefusal[] }>): ReactNode {
  if (refusals.length === 0) {
    return null;
  }
  return (
    <Card>
      <h2 className="text-lg leading-snug font-semibold">
        <GlossaryTerm term="remainingRefusals" />
      </h2>
      <DefinitionList items={refusals.map((refusal) => refusalItem(refusal))} />
    </Card>
  );
}

/** The seasons that a reduction offers, each with the US date of its last game (CL-BKT-09). */
async function seasonChoices(db: Database, requestId: number): Promise<readonly SelectOption[]> {
  const options = await reductionOptions(db, requestId);
  return options.map((option) => ({
    value: option.season,
    label: sentence('backtests.requestSeasonEnd', {
      season: option.season,
      date: formatDate(toIsoDate(option.endOn)),
    }),
  }));
}

/** The actions of a request to do; a request no longer to do keeps no copy on the device (IHM-27, CL-IHM-15). */
async function actionsOf(db: Database, request: RequestDetail): Promise<ReactNode> {
  if (request.status !== 'to_do') {
    return <NotKeptOffline />;
  }
  const requested = request.types.filter((type) => type.isRequested);
  return (
    <RequestActions
      requestId={request.id}
      version={request.rowVersion}
      isOutdated={requested.some((type) => type.isSheetOutdated)}
      types={requested.map((type) => ({ id: type.eventTypeId, name: type.name }))}
      seasons={await seasonChoices(db, request.id)}
      update={updateRequest}
      reduce={reduceRequest}
      cancel={cancelRequest}
    />
  );
}

/**
 * The request block of a request's page (IHM-27, BKT-13 to BKT-16, TAX-23, IMP-24): the
 * player, the reference, the trigger with the type or the request it names, the kind, the
 * status, the deadline in the owner's zone with its time remaining, or the date and reason
 * of a cancellation; the requested types with their periods, flagged when the prompt used
 * an earlier sheet version; the four steps of the research; the remaining refusals of the
 * last import; "Paste result" whatever the status (IMP-08); and for a request to do, Update,
 * Reduce and Cancel request. An address that names no request shows "This item no longer
 * exists" (CL-IHM-19).
 */
export async function RequestBlock({
  requestId,
}: Readonly<{ requestId: number }>): Promise<ReactNode> {
  // The deadline and its time remaining are read at the time of the request.
  await io();
  const { db, zone } = await screenContext();
  const at = now();
  const request = await get(db, requestId, at);
  if (request === null) {
    notFound();
  }
  const [facts, refusals, actions] = await Promise.all([
    factsOf(db, request, { at, zone }),
    remainingRefusals(db, requestId),
    actionsOf(db, request),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <DefinitionList items={facts} />
      </Card>
      <RequestedTypes types={request.types.filter((type) => type.isRequested)} />
      <HowTo />
      <RemainingRefusals refusals={refusals} />
      <LinkButton href={paths.importResult(requestId)} label={sentence('backtests.pasteResult')} />
      {actions}
    </div>
  );
}
