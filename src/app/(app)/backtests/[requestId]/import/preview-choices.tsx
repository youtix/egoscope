'use client';

import { sentence } from '@/lib/wording';

import {
  DeclineSensitive,
  DistinctEvents,
  DuplicateAnswer,
  SplitTypeChoice,
} from './preview-decisions';
import { EventPair, isDetected } from './preview-duplicates';
import { PreviewEvents } from './preview-events';
import { PREVIEW_FIELDS } from './preview-fields';
import { InconsistentSource, PreviewSpotCheck } from './preview-spot-check';

import type { SavedEvent } from './preview-duplicates';
import type { EventBlock } from './preview-events';
import type { MessageContext, ResearchResult } from '@/lib/ai-exchange';
import type { CheckDecisions, Preview, PreviewEvent } from '@/lib/imports';
import type { ReactNode } from 'react';

type PreviewChoicesProps = Readonly<{
  preview: Pick<Preview, 'events' | 'spotCheck'>;
  /** The events as read, which the messages quote. */
  readEvents: ResearchResult['events'];
  /** The name of each type that an event, a saved event or a split choice holds. */
  typeNames: Readonly<Record<string, string>>;
  /** The saved events that events of the result resemble, and those that `decisions` names. */
  savedEvents: readonly SavedEvent[];
  /** The decisions that the preview was computed with. */
  decisions: CheckDecisions;
  context: MessageContext;
  timeZone: string;
  blockTitles: Readonly<Record<EventBlock, string>>;
}>;

type EventProps = Readonly<{ event: PreviewEvent; choices: PreviewChoicesProps }>;
type PairProps = EventProps & Readonly<{ playerEventId: number }>;

/** The saved events that `PreviewEvents` draws beside an event, each with its answer (IMP-25, IMP-26). */
function drawnBeside(event: PreviewEvent): readonly number[] {
  if (event.outcome === 'duplicate_not_added') {
    return 'playerEventId' in event.of ? [event.of.playerEventId] : [];
  }
  return 'possibleDuplicates' in event
    ? event.possibleDuplicates.map(({ playerEventId }) => playerEventId)
    : [];
}

/**
 * The owner's answer on a saved event that an event resembles, or resembled when it was
 * given. One pair can hold two decisions, each in its own field: whether both report the same
 * fact, asked of a possible duplicate (IMP-25), and "Distinct events", offered to a duplicate
 * (IMP-26). A decision already given keeps its field whatever the pair has become (IHM-29);
 * a duplicate that "Same fact" made is undone by that question alone. A detected event is
 * never added a second time, so its pair never offers "Distinct events", even when that
 * answer was sent by hand (IMP-27).
 */
function PairAnswer({
  event,
  playerEventId,
  choices: { decisions, savedEvents },
}: PairProps): ReactNode {
  const { position } = event;
  const given = decisions.answers
    .filter((each) => each.position === position && each.playerEventId === playerEventId)
    .map(({ answer }) => answer);
  const fact = given.find((answer) => answer !== 'keep_as_distinct');
  const isKept = given.includes('keep_as_distinct');
  const isDrawn = drawnBeside(event).includes(playerEventId);
  const isDuplicate = isDrawn && event.outcome === 'duplicate_not_added';
  const isPossible = isDrawn && !isDuplicate;
  const saved = savedEvents.find((each) => each.playerEventId === playerEventId);
  const canBeKept = saved === undefined || !isDetected(saved);
  return (
    <>
      {(isPossible || fact !== undefined) && (
        <DuplicateAnswer name={PREVIEW_FIELDS.answer(position, playerEventId)} chosen={fact} />
      )}
      {canBeKept && (isKept || (isDuplicate && fact !== 'same_fact')) && (
        <DistinctEvents
          name={PREVIEW_FIELDS.keepAsDistinct(position, playerEventId)}
          isChosen={isKept}
        />
      )}
    </>
  );
}

/**
 * An answer under its two events: the saved one stands alone beside a refused or an ignored
 * event, which has no facts to show, and the answer alone once the saved one was deleted.
 */
function LeftPair({ event, playerEventId, choices }: PairProps): ReactNode {
  const saved = choices.savedEvents.find((each) => each.playerEventId === playerEventId);
  const answer = <PairAnswer event={event} playerEventId={playerEventId} choices={choices} />;
  if (saved === undefined) {
    return answer;
  }
  if ('event' in event) {
    return (
      <EventPair
        position={event.position}
        event={event.event}
        other={saved}
        typeNames={choices.typeNames}
        timeZone={choices.timeZone}
      >
        {answer}
      </EventPair>
    );
  }
  return (
    <>
      <h4 className="font-semibold">{sentence('imports.previewEventSaved')}</h4>
      <p className="wrap-anywhere">{saved.description}</p>
      {answer}
    </>
  );
}

/** The pairs that the owner answered on and that `PreviewEvents` no longer draws, each once (IHM-29). */
function LeftPairs({ event, choices }: EventProps): ReactNode {
  const drawn = drawnBeside(event);
  const answered = choices.decisions.answers
    .filter(({ position }) => position === event.position)
    .map(({ playerEventId }) => playerEventId);
  const left = [...new Set(answered)].filter((playerEventId) => !drawn.includes(playerEventId));
  return (
    left.length > 0 && (
      <ul className="flex flex-col gap-4">
        {left.map((playerEventId) => (
          <li key={playerEventId} className="flex flex-col gap-3">
            <LeftPair event={event} playerEventId={playerEventId} choices={choices} />
          </li>
        ))}
      </ul>
    )
  );
}

/**
 * The type of an event of a split type (IMP-11, TAX-30): the whole question while the event
 * awaits its type, and otherwise the choice made, whatever the event has become. A chosen
 * type that the split no longer offers keeps no field: the check does not read it, and its
 * event awaits its type again.
 */
function SplitType({ event, choices: { typeNames, decisions } }: EventProps): ReactNode {
  const { position } = event;
  const name = PREVIEW_FIELDS.splitChoice(position);
  const named = (typeId: string) => ({ typeId, name: typeNames[typeId] ?? typeId });
  if ('event' in event && event.event.type.kind === 'split_choice') {
    const types = event.event.type.resultingTypeIds.map((typeId) => named(typeId));
    return <SplitTypeChoice name={name} types={types} chosen={undefined} />;
  }
  const chosen = decisions.splitChoices.find((each) => each.position === position)?.choice;
  if (chosen === undefined) {
    return null;
  }
  const types = chosen === 'ignore' ? [] : [named(chosen.typeId)];
  return <SplitTypeChoice name={name} types={types} chosen={chosen} />;
}

/**
 * What stands under an event: the mark of an inconsistent source (IMP-23), then its choices.
 * Only an event to add offers "Don't record — sensitive data" (IMP-37, CL-IMP-28); one that
 * the owner declined keeps the box, whatever it has become.
 */
function EventChoices({ event, choices }: EventProps): ReactNode {
  const { position } = event;
  const { preview, decisions } = choices;
  const isDeclined = decisions.declined.includes(position);
  return (
    <>
      {preview.spotCheck.inconsistentPositions.includes(position) && <InconsistentSource />}
      <SplitType event={event} choices={choices} />
      <LeftPairs event={event} choices={choices} />
      {('eventTypeId' in event || isDeclined) && (
        <DeclineSensitive name={PREVIEW_FIELDS.declined(position)} isChosen={isDeclined} />
      )}
    </>
  );
}

/**
 * The events of an import preview with every choice under the event or the pair that it is
 * about, then the spot check of the drawn sources (IMP-11, IMP-22, IMP-23, IMP-25, IMP-26,
 * IMP-37, IHM-29). It fills a form, which it neither draws nor sends: each field is named by
 * `PREVIEW_FIELDS` and starts at the decision that the preview was computed with. Every such
 * decision keeps a field that shows it, whatever its event has become, so that the form sent
 * untouched gives back the same decisions, but the four that no check follows: the mode, which
 * the form places; a verdict on a source no longer drawn; a chosen type that the split no
 * longer offers; and "Distinct events" on a detected event (IMP-27). It holds no state: the
 * form gives a new `key` for a new preview.
 */
export function PreviewChoices(props: PreviewChoicesProps): ReactNode {
  const { preview, readEvents, typeNames, savedEvents, context, timeZone, blockTitles } = props;
  return (
    <>
      <PreviewEvents
        events={preview.events}
        readEvents={readEvents}
        typeNames={typeNames}
        savedEvents={savedEvents}
        context={context}
        timeZone={timeZone}
        blockTitles={blockTitles}
        renderChoices={(event) => <EventChoices event={event} choices={props} />}
        renderAnswer={(event, playerEventId) => (
          <PairAnswer event={event} playerEventId={playerEventId} choices={props} />
        )}
      />
      <PreviewSpotCheck
        spotCheck={preview.spotCheck}
        events={preview.events}
        timeZone={timeZone}
        verdictName={({ position, sourcePosition }) =>
          PREVIEW_FIELDS.verdict(position, sourcePosition)
        }
      />
    </>
  );
}
