import { paths } from '@/lib/navigation';
import { formatGameTime, formatInstant } from '@/lib/time';
import { Card, DefinitionList, GlossaryTerm, TextLink } from '@/lib/ui';
import { formatCount, formatGap, formatIndex, label, sentence, valueLabel } from '@/lib/wording';

import type { AlertSheetDetail, SheetEventBlock, SheetSection, SheetUpdate } from '@/lib/alerts';
import type { DefinitionItem } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

/** A section as the updates name it: its type, and its events. */
export type UpdateSection = Pick<SheetSection, 'eventTypeId' | 'eventTypeName'> &
  Readonly<{ events: readonly Pick<SheetEventBlock, 'eventId' | 'description'>[] }>;

/** The sheet as this block reads it: its number, its updates in the order recorded, and its sections. */
type UpdatedSheet = Pick<AlertSheetDetail, 'number' | 'updates'> &
  Readonly<{ sections: readonly UpdateSection[] }>;

type SheetUpdatesProps = Readonly<{ sheet: UpdatedSheet; zone: string }>;

/** What the detail of an entry of kind `Kind` holds, once it was read. */
type DetailOf<Kind extends SheetUpdate['kind']> = NonNullable<
  Extract<SheetUpdate, { kind: Kind }>['detail']
>;

type OutcomeChange = DetailOf<'outcome_value_changed'>;
type EarlierBaseline = Extract<OutcomeChange, { field: 'baseline' }>['previous'];

const CORRECTION_SENTENCES = {
  player: 'alerts.eventPlayerCorrected',
  type: 'alerts.eventTypeCorrected',
  merge: 'alerts.eventMerged',
} as const satisfies Record<DetailOf<'attachment_corrected'>['correction'], SentenceKey>;

const OUTCOME_TERMS = {
  gap: 'normalizedGap',
  baseline: 'seasonBaseline',
  category: 'caseCategory',
} as const satisfies Record<OutcomeChange['field'], string>;

/** Several values of one fact, side by side, wrapping. */
function Values({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return <span className="flex flex-wrap items-baseline gap-x-2">{children}</span>;
}

/** Why the expected game changed, why it was unknown until then, or the earlier start of the same game (ALE-23, CL-ALE-20). */
function gameChangeFacts(
  change: DetailOf<'expected_game_changed'>,
  zone: string,
): readonly DefinitionItem[] {
  if ('previous' in change) {
    return [
      {
        term: sentence('alerts.startBeforeChange'),
        details: formatGameTime(change.previous, zone, 'full'),
      },
    ];
  }
  const { unknownReason, reason } = change;
  return [
    ...(unknownReason === undefined
      ? []
      : [
          {
            term: sentence('alerts.whyGameUnknown'),
            details: valueLabel('ExpectedGameUnknownReason', unknownReason),
          },
        ]),
    ...(reason === undefined
      ? []
      : [
          {
            term: sentence('alerts.whyGameChanged'),
            details: valueLabel('ExpectedGameChangeReason', reason),
          },
        ]),
  ];
}

/** What was corrected, with the link to the other sheet: none when the entry names no sheet, or this one (ALE-31). */
function AttachmentCorrection({
  detail,
  sheetNumber,
}: Readonly<{ detail: DetailOf<'attachment_corrected'>; sheetNumber: number }>): ReactNode {
  const { correction, newSheetId } = detail;
  return (
    <>
      <p>{sentence(CORRECTION_SENTENCES[correction])}</p>
      {newSheetId !== undefined && newSheetId !== sheetNumber && (
        <p>
          <TextLink
            href={paths.alertSheet(newSheetId)}
            label={sentence('tracking.sheetNumber', { n: formatCount(newSheetId) })}
          />
        </p>
      )}
    </>
  );
}

/** The two statuses of the change, with the reason of a cancellation (ALE-22, ALE-26). */
function StatusChange({ detail }: Readonly<{ detail: DetailOf<'status_changed'> }>): ReactNode {
  const { from, to, cancellationReason } = detail;
  return (
    <>
      <p>
        {sentence('alerts.sheetStatusChange', {
          from: label('AlertSheetStatus', from),
          to: label('AlertSheetStatus', to),
        })}
      </p>
      {cancellationReason !== undefined && (
        <DefinitionList
          items={[
            {
              term: sentence('alerts.cancellationReason'),
              details: valueLabel('AlertSheetCancellationReason', cancellationReason),
            },
          ]}
        />
      )}
    </>
  );
}

/** The earlier mean, standard deviation and status of a baseline, each said to be none when it was, never 0 (CL-ALE-12). */
function baselineBefore({ mean, deviation, status }: EarlierBaseline): ReactNode {
  const none = sentence('alerts.noValueBefore');
  if (mean === null && deviation === null && status === null) {
    return none;
  }
  return (
    <Values>
      <span>
        {sentence('sensitivity.seasonMean')} {mean === null ? none : formatIndex(mean)}
      </span>
      <span>
        {sentence('sensitivity.seasonStandardDeviation')}{' '}
        {deviation === null ? none : formatIndex(deviation)}
      </span>
      <span>
        {status === null
          ? sentence('alerts.noStatusBefore')
          : label('SeasonBaselineStatus', status)}
      </span>
    </Values>
  );
}

/** The value that a change of the outcome replaced, a category with the reminder that one case proves nothing (ALE-27, SUI-22, CL-ALE-12). */
function valueBefore(change: OutcomeChange): ReactNode {
  if (change.field === 'baseline') {
    return baselineBefore(change.previous);
  }
  if (change.previous === null) {
    return sentence('alerts.noValueBefore');
  }
  return change.field === 'gap' ? (
    <Values>
      <span className="tabular-nums">{formatGap(change.previous.value)}</span>
      <span>{label('GapStatus', change.previous.status)}</span>
    </Values>
  ) : (
    <Values>
      <span>{valueLabel('CaseCategory', change.previous)}</span>
      <span>{sentence('notifications.oneCaseAlone')}</span>
    </Values>
  );
}

/** A later change of the outcome: the field, and the value that it replaces (ALE-27, CL-ALE-12). */
function OutcomeValueChange({
  detail,
  isTermPlain,
}: Readonly<{ detail: OutcomeChange; isTermPlain: boolean }>): ReactNode {
  const term = OUTCOME_TERMS[detail.field];
  return (
    <>
      <p>{sentence('alerts.valueBeforeChange')}</p>
      <DefinitionList
        items={[
          {
            key: term,
            term: <GlossaryTerm term={term} plain={isTermPlain} />,
            details: valueBefore(detail),
          },
        ]}
      />
    </>
  );
}

/** The type of a dropped calendar-derived event, when a section of the sheet still has it, and why the event no longer applies (CL-ALE-13). */
function DroppedEvent({
  detail,
  sections,
}: Readonly<{
  detail: DetailOf<'event_no_longer_applies'>;
  sections: readonly UpdateSection[];
}>): ReactNode {
  const section = sections.find(({ eventTypeId }) => eventTypeId === detail.eventTypeId);
  return (
    <>
      {section !== undefined && <p>{section.eventTypeName}</p>}
      <p>
        {sentence('notifications.eventNoLongerApplies', {
          reason: valueLabel('DerivationDropReason', detail.reason),
        })}
      </p>
    </>
  );
}

type UpdateProps = Readonly<{
  update: SheetUpdate;
  sheet: UpdatedSheet;
  zone: string;
  isTermPlain: boolean;
}>;

/** What the detail of an entry says: nothing for a kind without one, for one that could not be read, and for a source, which the event names. */
function UpdateDetails({ update, sheet, zone, isTermPlain }: UpdateProps): ReactNode {
  if (update.detail === null) {
    return null;
  }
  switch (update.kind) {
    case 'source_added': {
      return null;
    }
    case 'expected_game_changed': {
      return <DefinitionList items={gameChangeFacts(update.detail, zone)} />;
    }
    case 'late_mark_changed': {
      return (
        <p>
          {valueLabel(
            'AlertSheetTiming',
            update.detail.isLate ? 'late' : 'produced_before_tip_off',
          )}
        </p>
      );
    }
    case 'attachment_corrected': {
      return <AttachmentCorrection detail={update.detail} sheetNumber={sheet.number} />;
    }
    case 'status_changed': {
      return <StatusChange detail={update.detail} />;
    }
    case 'outcome_value_changed': {
      return <OutcomeValueChange detail={update.detail} isTermPlain={isTermPlain} />;
    }
    case 'event_no_longer_applies': {
      return <DroppedEvent detail={update.detail} sections={sheet.sections} />;
    }
  }
}

/** The link to the event of an entry: its description while the sheet holds it, "Open the event" once a correction moved it to another. */
function EventLink({
  eventId,
  sections,
}: Readonly<{ eventId: number; sections: readonly UpdateSection[] }>): ReactNode {
  const event = sections.flatMap(({ events }) => events).find((held) => held.eventId === eventId);
  return (
    <p>
      <TextLink
        href={paths.event(eventId)}
        label={event?.description ?? sentence('sensitivity.openTheEvent')}
      />
    </p>
  );
}

/** One entry: its instant in the owner's zone, the label of its kind, its event, and what its detail says (ALE-28). */
function UpdateItem({ update, sheet, zone, isTermPlain }: UpdateProps): ReactNode {
  return (
    <li className="flex flex-col gap-1">
      <p className="text-sm text-ink-muted">{formatInstant(update.occurredAt, zone, 'full')}</p>
      <p className="font-semibold">{valueLabel('AlertSheetUpdateKind', update.kind)}</p>
      {update.playerEventId !== null && (
        <EventLink eventId={update.playerEventId} sections={sheet.sections} />
      )}
      <UpdateDetails update={update} sheet={sheet} zone={zone} isTermPlain={isTermPlain} />
    </li>
  );
}

/** The field of the outcome that an entry changed, null for any other entry. */
const outcomeFieldOf = (update: SheetUpdate): OutcomeChange['field'] | null =>
  update.kind === 'outcome_value_changed' ? (update.detail?.field ?? null) : null;

/**
 * The updates block of an alert sheet: every dated entry of its update journal, in the
 * order recorded, with the label of its kind, the event it names and what its detail says,
 * a later change of the outcome with the value it replaces (ALE-20 to ALE-23, ALE-25,
 * ALE-27, ALE-28, ALE-31, CL-ALE-12, CL-ALE-20). The first label of an outcome's field in
 * the block opens its definition (IHM-15, CL-IHM-26). None while the sheet has no update.
 */
export function SheetUpdates({ sheet, zone }: SheetUpdatesProps): ReactNode {
  const { updates } = sheet;
  const fields = updates.map((update) => outcomeFieldOf(update));
  return updates.length === 0 ? null : (
    <Card title={sentence('alerts.updates')}>
      <ol aria-label={sentence('alerts.updates')} className="flex flex-col gap-4">
        {updates.map((update, index) => (
          <UpdateItem
            key={update.id}
            update={update}
            sheet={sheet}
            zone={zone}
            isTermPlain={fields.indexOf(outcomeFieldOf(update)) < index}
          />
        ))}
      </ol>
    </Card>
  );
}
