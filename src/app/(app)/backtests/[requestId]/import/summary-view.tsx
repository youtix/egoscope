'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { formatDate, formatInstant, toIsoDate, userDay } from '@/lib/time';
import {
  Card,
  DefinitionList,
  Form,
  GlossaryTerm,
  LinkButton,
  StatusPill,
  TextLink,
} from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { CorrectionMessage } from './preview-problems';

import type { AcceptanceState, AcceptanceTarget } from './summary-actions';
import type { ImportSummary } from './summary-queries';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type Supplement = NonNullable<ImportSummary['supplement']>;

type Refusal = ImportSummary['remainingRefusals'][number];

type AcceptProps = Readonly<{
  target: AcceptanceTarget;
  acceptAction: (target: AcceptanceTarget) => Promise<AcceptanceState>;
}>;

export type ImportSummaryViewProps = Readonly<{
  requestId: number;
  summary: ImportSummary;
  /** The owner's `display.timeZone` setting. */
  timeZone: string;
  acceptAction: (target: AcceptanceTarget) => Promise<AcceptanceState>;
  /** The correction message of the preview just saved; undefined once the tab no longer holds it. */
  correctionText?: string | undefined;
  /** The events not recorded as sensitive data; undefined when nobody knows it any more. */
  notRecordedCount?: number | undefined;
}>;

/** A line of the tally that shows only above zero. */
function aboveZero(term: string, count: number): readonly DefinitionItem[] {
  return count > 0 ? [{ term, details: formatCount(count) }] : [];
}

/** What the import did, counted (IMP-35), in the words of its preview; `added` holds the events added with a warning. */
function tallyItems(
  tally: ImportSummary['tally'],
  notRecordedCount: number,
): readonly DefinitionItem[] {
  return [
    {
      term: valueLabel('ImportOutcome', 'added'),
      details: sentence('imports.eventsWithWarning', {
        k: formatCount(tally.added),
        m: formatCount(tally.addedWithWarning),
      }),
    },
    {
      term: valueLabel('ImportOutcome', 'duplicate_not_added'),
      details: formatCount(tally.duplicatesNotAdded),
    },
    { term: sentence('imports.sourcesAttached'), details: formatCount(tally.sourcesAttached) },
    { term: valueLabel('ImportOutcome', 'ignored'), details: formatCount(tally.ignored) },
    { term: valueLabel('ImportOutcome', 'refused'), details: formatCount(tally.refused) },
    ...aboveZero(sentence('imports.eventsDeleted'), tally.deletedByReplacement),
    ...aboveZero(valueLabel('ImportOutcome', 'not_recorded_sensitive_data'), notRecordedCount),
  ];
}

/** Which import this is, whose, and its tally; a count of events not recorded that nobody knows shows nothing. */
function Tally({
  summary,
  notRecordedCount = 0,
}: Pick<ImportSummaryViewProps, 'summary' | 'notRecordedCount'>): ReactNode {
  const { sequenceNumber, player, tally } = summary;
  return (
    <Card title={sentence('imports.importSummaryTitle')}>
      <p>{sentence('imports.importNumber', { n: formatCount(sequenceNumber) })}</p>
      <DefinitionList
        items={[
          {
            term: <GlossaryTerm term="followedPlayer" />,
            key: 'player',
            details: <TextLink href={player.path} label={player.displayName} />,
          },
          ...tallyItems(tally, notRecordedCount),
        ]}
      />
    </Card>
  );
}

/** One refused event as read: its rank, type and date, and its reason (IMP-24). */
function refusalItem({ position, eventTypeAsRead, dateAsRead, reason }: Refusal): DefinitionItem {
  const missing = sentence('backtests.requestNotProvided');
  return {
    term: sentence('backtests.requestRefusedEvent', {
      n: String(position),
      type: eventTypeAsRead ?? missing,
      date: dateAsRead ?? missing,
    }),
    details: valueLabel('ImportRefusalReason', reason),
  };
}

/**
 * The refusals that remain (IMP-24, CL-IMP-24), with the correction message while the tab
 * holds it, or how to get it again, since it is never stored (IMP-35, CL-IMP-04).
 */
function RemainingRefusals({
  refusals,
  correctionText,
}: Readonly<{ refusals: readonly Refusal[]; correctionText: string | undefined }>): ReactNode {
  return (
    <Card title={<GlossaryTerm term="remainingRefusals" />}>
      <DefinitionList items={refusals.map((refusal) => refusalItem(refusal))} />
      {correctionText === undefined ? (
        <p>{sentence('imports.importSummaryMessageNotKept')}</p>
      ) : (
        <CorrectionMessage text={correctionText} />
      )}
    </Card>
  );
}

/** What this import alone covers of each requested type, never the player's whole coverage (IMP-35), each leading to its sheet (IHM-17). */
function Coverage({ types }: Pick<ImportSummary, 'types'>): ReactNode {
  return (
    <Card title={<GlossaryTerm term="coverage" />}>
      <DefinitionList
        items={types.map(({ eventTypeId, name, path, covered }) => ({
          term: <TextLink href={path} label={name} />,
          key: eventTypeId,
          details:
            covered === null
              ? sentence('imports.importSummaryNotCovered')
              : sentence('imports.importSummaryCovered', {
                  start: formatDate(toIsoDate(covered.startOn)),
                  end: formatDate(toIsoDate(covered.endOn)),
                }),
        }))}
      />
    </Card>
  );
}

/** A type of the supplement, from its first uncovered day, or his first NBA game while unknown, to `day` (BKT-06). */
function uncoveredText(
  { eventType, firstUncoveredOn }: Supplement['types'][number],
  day: ImportSummary['day'],
): string {
  const end = formatDate(toIsoDate(day));
  return firstUncoveredOn === null
    ? sentence('backtests.uncoveredFromFirstGame', { type: eventType.name, end })
    : sentence('backtests.uncoveredSince', {
        type: eventType.name,
        start: formatDate(toIsoDate(firstUncoveredOn)),
        end,
      });
}

/** The acceptance of the supplement, which nothing creates without it (BKT-06), unavailable offline (IHM-58). */
function AcceptForm({ target, acceptAction }: AcceptProps): ReactNode {
  const [state, dispatch] = useActionState<AcceptanceState>(async () => acceptAction(target), {
    status: 'idle',
  });
  return (
    <Form
      action={dispatch}
      message={state.status === 'refused' ? state.message : undefined}
      errorSummaryTitle={sentence('backtests.supplementNotAccepted')}
    >
      <OnlineOnlySubmit label={sentence('backtests.acceptSupplement')} />
    </Form>
  );
}

/** What the offer allows: to accept the supplement, or to update or wait for the request to do (BKT-07, CL-BKT-26). */
function OfferAction({
  offer,
  ...accept
}: AcceptProps & Readonly<{ offer: Supplement['offer'] }>): ReactNode {
  if (offer.action === 'create') {
    return <AcceptForm {...accept} />;
  }
  const { action, path, reference } = offer;
  return (
    <>
      <p>
        {action === 'update'
          ? sentence('imports.importSummaryUpdateRequest')
          : sentence('backtests.supplementWaits')}
      </p>
      <p>
        <TextLink href={path} label={sentence('imports.openRequest', { reference })} />
      </p>
    </>
  );
}

/**
 * The supplement that would cover what this import left out, each line leading to the sheet
 * of its type, and what can be done with it (IMP-35, BKT-06, IHM-17).
 */
function ProposedSupplement({
  supplement,
  day,
  ...accept
}: AcceptProps & Readonly<{ supplement: Supplement; day: ImportSummary['day'] }>): ReactNode {
  return (
    <Card title={sentence('backtests.proposedSupplements')}>
      <ul className="flex flex-col gap-2">
        {supplement.types.map((type) => (
          <li key={type.eventType.id}>
            <TextLink href={type.path} label={uncoveredText(type, day)} />
          </li>
        ))}
      </ul>
      <OfferAction {...accept} offer={supplement.offer} />
    </Card>
  );
}

/** The seasons read of the career, "9 of 14 seasons" (STA-41). */
function seasonsItem(read: number, total: number): DefinitionItem {
  return {
    term: sentence('statistics.careerFetch'),
    details: sentence('statistics.seasonsRead', {
      read: formatCount(read),
      total: formatCount(total),
    }),
  };
}

/** How far the career fetch is, when it should end and, under a quota, when it resumes; or why nothing is fetched. */
function CareerFetch({
  statistics,
  timeZone,
}: Readonly<{ statistics: ImportSummary['statistics']; timeZone: string }>): ReactNode {
  if (statistics.kind === 'not_configured') {
    return <p>{sentence('imports.importSummaryNoStatsSource')}</p>;
  }
  if (statistics.kind === 'no_season_known') {
    return <p>{sentence('imports.importSummaryNoSeasonKnown')}</p>;
  }
  if (statistics.kind === 'finished') {
    const { seasonsTotal } = statistics;
    return <DefinitionList items={[seasonsItem(seasonsTotal, seasonsTotal)]} />;
  }
  const { seasonsRead, seasonsTotal, estimatedEndAt, resumesAt } = statistics;
  const end =
    estimatedEndAt === null
      ? []
      : [
          {
            term: sentence('statistics.estimatedEnd'),
            details: formatDate(userDay(estimatedEndAt, timeZone)),
          },
        ];
  return (
    <>
      <DefinitionList items={[seasonsItem(seasonsRead, seasonsTotal), ...end]} />
      {resumesAt !== null && (
        <p>
          {sentence('imports.importSummaryResumption', {
            at: formatInstant(resumesAt, timeZone, 'full'),
          })}
        </p>
      )}
    </>
  );
}

/**
 * The summary of a saved import (IMP-35, IHM-30): its tally, the refusals that remain, what
 * it covers, the supplement that would fill the gaps, how far the statistics and the
 * calculation are (STA-41), and the way to the player's page. Each part shows only when it
 * applies, as it was when the page was read: no timer reads it again.
 */
export function ImportSummaryView({
  requestId,
  summary,
  timeZone,
  acceptAction,
  correctionText,
  notRecordedCount,
}: ImportSummaryViewProps): ReactNode {
  const { player, types, supplement, remainingRefusals, statistics, isRecalculating } = summary;
  return (
    <section
      aria-label={sentence('imports.importSummaryTitle')}
      className="flex min-w-0 flex-col gap-6"
    >
      <Tally summary={summary} notRecordedCount={notRecordedCount} />
      {remainingRefusals.length > 0 && (
        <RemainingRefusals refusals={remainingRefusals} correctionText={correctionText} />
      )}
      {types.length > 0 && <Coverage types={types} />}
      {supplement !== null && (
        <ProposedSupplement
          supplement={supplement}
          day={summary.day}
          target={{ requestId, playerId: player.id }}
          acceptAction={acceptAction}
        />
      )}
      <Card title={sentence('statistics.gamesBlockTitle')}>
        {isRecalculating && (
          <p>
            <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
          </p>
        )}
        <CareerFetch statistics={statistics} timeZone={timeZone} />
      </Card>
      <p>
        <LinkButton href={player.path} label={sentence('players.openPlayerPage')} />
      </p>
      {/* Slot "lot-2 alert sheet": the link to the alert sheet of a pending event (ALE-05). */}
    </section>
  );
}
