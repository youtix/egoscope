import { restoreSummary } from '@/lib/backups';
import { refetchChoices } from '@/lib/games';
import { nameKey, referenceNames } from '@/lib/journal';
import { paths } from '@/lib/navigation';
import { formatInstant } from '@/lib/time';
import { Card, DefinitionList, EmptyState, GlossaryTerm, Notice, TextLink } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { PastInstant } from './instants';
import { statusContext } from './queries';

import type { StatusContext } from './queries';
import type { RestoreSummary } from '@/lib/backups';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** An event to check, by the name that the journal gives it. */
type NamedEvent = Readonly<{ id: number; name: string }>;

/**
 * The events to check, in the order of the summary, each by its name. One withdrawn since
 * the summary was read has no name left, and leaves the list as its row does (CL-TRV-06).
 */
async function eventsToCheck(
  summary: RestoreSummary,
  { db, zone }: StatusContext,
): Promise<readonly NamedEvent[]> {
  const refs = summary.eventsToCheck.map((id) => ({ kind: 'event', id }) as const);
  const names = await referenceNames(db, refs, zone);
  return refs.flatMap((ref) => {
    const named = names.get(nameKey(ref));
    return named === undefined ? [] : { id: ref.id, name: named.name };
  });
}

/**
 * Whether the refetch form, higher on the screen, labels the followed players first: its list
 * of players shows only when the app has one to offer (IHM-15, CL-IHM-26).
 */
async function isPlayerLabeledAbove({ db, at }: StatusContext): Promise<boolean> {
  const { players } = await refetchChoices(db, at);
  return players.length > 0;
}

/** The counts of what the restore loaded, each under the label of its term (IHM-15, CA-TRV-16). */
function countItems({ counts }: RestoreSummary, isPlayerPlain: boolean): readonly DefinitionItem[] {
  return [
    {
      key: 'players',
      term: (
        <GlossaryTerm
          term="followedPlayer"
          label={sentence('interface.players')}
          plain={isPlayerPlain}
        />
      ),
      details: formatCount(counts.players),
    },
    {
      key: 'events',
      term: <GlossaryTerm term="event" label={sentence('crossCutting.statusRestoredEvents')} />,
      details: formatCount(counts.events),
    },
    {
      key: 'cases',
      term: <GlossaryTerm term="case" label={sentence('crossCutting.statusRestoredCases')} />,
      details: formatCount(counts.cases),
    },
    {
      key: 'researchResults',
      term: (
        <GlossaryTerm
          term="researchResult"
          label={sentence('crossCutting.statusRestoredResults')}
        />
      ),
      details: formatCount(counts.researchResults),
    },
  ];
}

/** The facts of the restore; what it deleted and withdrew again are numbers and nothing more (DSN-29). */
function RestoreFacts({
  summary,
  fileDate,
  isPlayerPlain,
  context,
}: Readonly<{
  summary: RestoreSummary;
  fileDate: string;
  isPlayerPlain: boolean;
  context: StatusContext;
}>): ReactNode {
  return (
    <DefinitionList
      items={[
        {
          term: sentence('crossCutting.statusRestoredAt'),
          details: <PastInstant instant={summary.restoredAt} moment={context} />,
        },
        {
          term: sentence('crossCutting.statusRestoredFile'),
          details: sentence('crossCutting.statusRestoredFileOf', {
            kind: valueLabel('RestoreSourceKind', summary.sourceKind),
            date: fileDate,
          }),
        },
        ...countItems(summary, isPlayerPlain),
        {
          term: sentence('crossCutting.statusPlayersDeletedAgain'),
          details: formatCount(summary.playersDeletedAgain),
        },
        {
          term: sentence('crossCutting.statusEventsWithdrawnAgain'),
          details: formatCount(summary.eventsWithdrawnAgain),
        },
        {
          term: sentence('crossCutting.statusConsistencyCheck'),
          details: summary.consistencyCheckPassed ? (
            sentence('crossCutting.statusConsistencyPassed')
          ) : (
            <Notice tone="warning" message={sentence('crossCutting.statusConsistencyFailed')} />
          ),
        },
      ]}
    />
  );
}

/** The warnings that the restore calls for, whole; the one of the events to check stands with their list (CL-TRV-06). */
function warningsOf(summary: RestoreSummary, fileDate: string, zone: string): readonly string[] {
  return [
    sentence('crossCutting.statusRestoreChangesLost', { date: fileDate }),
    ...(summary.ledgerCarriedOver
      ? []
      : [sentence('crossCutting.statusRestoreLedgerLost', { date: fileDate })]),
    ...(summary.olderThanHorizon
      ? [
          sentence('crossCutting.statusRestoreBeyondHorizon', {
            date: fileDate,
            start: formatInstant(summary.horizonStart, zone, 'short'),
          }),
        ]
      : []),
  ];
}

/** The events to check, each a link to its page, under the warning that says why (CL-TRV-06). */
function EventsToCheck({ events }: Readonly<{ events: readonly NamedEvent[] }>): ReactNode {
  return (
    <>
      <Notice tone="warning" message={sentence('crossCutting.statusRestoreEventsToCheck')} />
      <ul className="flex flex-col gap-2">
        {events.map(({ id, name }) => (
          <li key={id}>
            <TextLink href={paths.event(id)} label={name} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** The last restore on record: its facts, its warnings and the events to check. */
function RestoreOnRecord({
  summary,
  events,
  isPlayerPlain,
  context,
}: Readonly<{
  summary: RestoreSummary;
  events: readonly NamedEvent[];
  isPlayerPlain: boolean;
  context: StatusContext;
}>): ReactNode {
  const { zone } = context;
  const fileDate = formatInstant(summary.backupCreatedAt, zone, 'short');
  return (
    <>
      <RestoreFacts
        summary={summary}
        fileDate={fileDate}
        isPlayerPlain={isPlayerPlain}
        context={context}
      />
      {warningsOf(summary, fileDate, zone).map((warning) => (
        <Notice key={warning} tone="warning" message={warning} />
      ))}
      {events.length > 0 && <EventsToCheck events={events} />}
    </>
  );
}

/**
 * The last restore on the status screen (TRV-53, CA-TRV-16, CL-TRV-06): its instant, the
 * file restored, the counts of what it loaded, the numbers of deletions and withdrawals
 * applied again, its consistency check, its warnings and the events that the owner must
 * check. Without a report, it says that none is on record, since the purge erases a report
 * after the journal's retention.
 */
export async function RestoreSection(): Promise<ReactNode> {
  const context = await statusContext();
  const summary = await restoreSummary(context.db);
  return (
    <Card title={sentence('crossCutting.statusLastRestore')}>
      {summary === null ? (
        <EmptyState
          headingLevel="h3"
          title={sentence('crossCutting.statusNoRestore')}
          reason={sentence('crossCutting.statusNoRestoreReason')}
        />
      ) : (
        <RestoreOnRecord
          summary={summary}
          events={await eventsToCheck(summary, context)}
          isPlayerPlain={await isPlayerLabeledAbove(context)}
          context={context}
        />
      )}
    </Card>
  );
}
