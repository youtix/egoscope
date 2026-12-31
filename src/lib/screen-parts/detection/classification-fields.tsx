'use client';

import { FormField, Notice, RadioGroup, Select } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import {
  classificationField,
  DISTINCT,
  eventValue,
  GIVE_UP,
  NEW_EVENT,
  NO_EVENT,
} from './classification-form-data';

import type { HistoricalAnswer } from './classification-form-data';
import type { DetectedState } from '@/lib/events';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type ClassificationTypeFieldProps = Readonly<{
  /** The key of the field names, which keeps the fields of two players of one form apart. */
  fieldKey: string;
  /** The player whom the classification concerns; null while none is chosen. */
  playerName: string | null;
  /** The validated types that the calendar does not derive: identifier and name. */
  types: readonly SelectOption[];
  /** Whether "No event" is a choice: the queue offers it, the rescue does not. */
  offersNoEvent: boolean;
  /** The value chosen at first, a type identifier or `no_event`; null for none. */
  defaultValue: string | null;
}>;

/**
 * The first step of an owner's classification of an article: the validated type that the
 * article reports, or no event, with nothing chosen at first (DET-13, DET-49). The form
 * around it reads it with `classificationChoiceOf`.
 */
export function ClassificationTypeField({
  fieldKey,
  playerName,
  types,
  offersNoEvent,
  defaultValue,
}: ClassificationTypeFieldProps): ReactNode {
  return (
    <FormField
      name={classificationField(fieldKey, 'type')}
      label={
        playerName === null
          ? sentence('detection.classifyType')
          : sentence('detection.classifyTypeFor', { player: playerName })
      }
      requiredMark={sentence('interface.requiredMark')}
    >
      <Select
        options={[
          { value: '', label: sentence('taxonomy.reviewChooseType') },
          ...types,
          ...(offersNoEvent
            ? [{ value: NO_EVENT, label: sentence('detection.classifyNoEvent') }]
            : []),
        ]}
        defaultValue={defaultValue ?? ''}
      />
    </FormField>
  );
}

/** A detected event that the article could join, its reference already written (DET-28). */
export type AttachableEvent = Readonly<{
  eventId: number;
  description: string;
  /** The reference date, written by the caller in the owner's zone. */
  reference: string;
  status: DetectedState['detectedStatus'];
  isAlreadyAttached: boolean;
}>;

/** The historical event that reports the same fact, its date already written (DET-58). */
export type SameFact = Readonly<{ eventId: number; description: string; reference: string }>;

/** What the owner is shown before the classification is saved (DET-28, DET-58, CL-DET-10). */
export type ClassificationProposal = Readonly<{
  /** The events that the article could join, in the order to show. */
  attachable: readonly AttachableEvent[];
  sameFact: SameFact | null;
  isPossibleDuplicate: boolean;
}>;

/** The answers chosen at first, such as those sent before; null for none. */
export type ClassificationDefaults = Readonly<{
  attachTo: number | typeof NEW_EVENT | null;
  historical: HistoricalAnswer | null;
}>;

export type ClassificationProposalFieldsProps = Readonly<{
  fieldKey: string;
  playerName: string;
  /** The name of the type chosen at the first step. */
  typeName: string;
  proposal: ClassificationProposal;
  defaults: ClassificationDefaults;
}>;

/** The words of an event to join: its description, date, status and attachment. */
function joinText({ description, reference, status, isAlreadyAttached }: AttachableEvent): string {
  const values = { description, reference, status: label('DetectedEventStatus', status) };
  return isAlreadyAttached
    ? sentence('detection.classifyJoinAttached', values)
    : sentence('detection.classifyJoin', values);
}

/** The events that the article could join, or a new one, with none chosen at first (DET-28). */
function AttachmentChoice({
  fieldKey,
  playerName,
  typeName,
  attachable,
  chosen,
}: Readonly<{
  fieldKey: string;
  playerName: string;
  typeName: string;
  attachable: readonly AttachableEvent[];
  chosen: ClassificationDefaults['attachTo'];
}>): ReactNode {
  const options = [
    ...attachable.map((event) => ({ value: eventValue(event.eventId), label: joinText(event) })),
    { value: NEW_EVENT, label: sentence('detection.classifyNewEvent') },
  ];
  return (
    <RadioGroup
      name={classificationField(fieldKey, 'attachment')}
      legend={sentence('detection.classifyAttachment', { type: typeName, player: playerName })}
      requiredMark={sentence('interface.requiredMark')}
      options={options}
      {...(chosen !== null && {
        defaultValue: chosen === NEW_EVENT ? NEW_EVENT : eventValue(chosen),
      })}
    />
  );
}

/**
 * The historical event that reports the same fact, to state distinct or to give up
 * (DET-58). With events to join, it is answered only for a new event, since an attachment
 * creates none, so it is not marked required and says so.
 */
function HistoricalChoice({
  fieldKey,
  playerName,
  sameFact,
  isOnlyForNewEvent,
  chosen,
}: Readonly<{
  fieldKey: string;
  playerName: string;
  sameFact: SameFact;
  isOnlyForNewEvent: boolean;
  chosen: HistoricalAnswer | null;
}>): ReactNode {
  const { description, reference } = sameFact;
  const fact = sentence('detection.classifySameFact', { description, reference });
  return (
    <RadioGroup
      name={classificationField(fieldKey, 'historical')}
      legend={sentence('detection.classifyHistorical', { player: playerName })}
      hint={isOnlyForNewEvent ? `${sentence('detection.classifyOnlyForNewEvent')} ${fact}` : fact}
      {...(!isOnlyForNewEvent && { requiredMark: sentence('interface.requiredMark') })}
      options={[
        { value: DISTINCT, label: sentence('detection.classifyDistinct') },
        { value: GIVE_UP, label: sentence('detection.classifyGiveUp') },
      ]}
      {...(chosen !== null && { defaultValue: chosen })}
    />
  );
}

/**
 * The second step of an owner's classification, for the type chosen: the events that the
 * article could join or a new one, asked only when there is an event to join (DET-28); the
 * answer to a historical event that reports the same fact, asked only when there is one
 * (DET-58); and, for a possible duplicate, the mark that a new event carries, with nothing
 * to answer (CL-DET-10). The form around it reads it with `classificationProposalOf`.
 */
export function ClassificationProposalFields({
  fieldKey,
  playerName,
  typeName,
  proposal: { attachable, sameFact, isPossibleDuplicate },
  defaults,
}: ClassificationProposalFieldsProps): ReactNode {
  const hasEvents = attachable.length > 0;
  return (
    <div className="flex flex-col gap-4">
      {hasEvents ? (
        // A new list of events is a new question: the choice made for another never stays.
        <AttachmentChoice
          key={`attachment ${attachable.map(({ eventId }) => eventId).join(' ')}`}
          fieldKey={fieldKey}
          playerName={playerName}
          typeName={typeName}
          attachable={attachable}
          chosen={defaults.attachTo}
        />
      ) : (
        <p>
          {sentence(
            sameFact === null
              ? 'detection.classifyNoneToJoin'
              : 'detection.classifyNoneToJoinIfDistinct',
            { type: typeName, player: playerName },
          )}
        </p>
      )}
      {sameFact !== null && (
        <HistoricalChoice
          key={`historical ${String(sameFact.eventId)}`}
          fieldKey={fieldKey}
          playerName={playerName}
          sameFact={sameFact}
          isOnlyForNewEvent={hasEvents}
          chosen={defaults.historical}
        />
      )}
      <Notice
        tone="warning"
        message={
          isPossibleDuplicate
            ? sentence('detection.classifyPossibleDuplicate', {
                mark: valueLabel('EventMark', 'possible_historical_duplicate'),
              })
            : undefined
        }
      />
    </div>
  );
}
