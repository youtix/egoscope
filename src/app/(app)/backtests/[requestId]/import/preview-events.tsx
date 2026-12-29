import { eventMessage } from '@/lib/ai-exchange';
import { Card, DefinitionList, Disclosure, GlossaryTerm, StatusPill } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { eventItems, EventPair, known, resultFacts } from './preview-duplicates';

import type { SavedEvent } from './preview-duplicates';
import type {
  AcceptedEvent,
  EventProblem,
  MessageContext,
  ResearchResult,
} from '@/lib/ai-exchange';
import type { EventToAdd, PreviewEvent } from '@/lib/imports';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** A block of the preview: the events that the check decided the same of (IMP-19, IMP-22). */
export type EventBlock =
  'refused' | 'awaiting_split_choice' | 'to_add' | 'duplicates' | 'not_recorded' | 'ignored';

type PreviewEventsProps = Readonly<{
  /** The events of the preview, in the order of the result. */
  events: readonly PreviewEvent[];
  /** The events as read, which the messages quote. */
  readEvents: ResearchResult['events'];
  /** The name of each type that an event has or may take. */
  typeNames: Readonly<Record<string, string>>;
  /** The saved events that events of the result resemble. */
  savedEvents: readonly SavedEvent[];
  context: MessageContext;
  timeZone: string;
  blockTitles: Readonly<Record<EventBlock, string>>;
  /** What the owner may choose for an event, under it. */
  renderChoices?: (event: PreviewEvent) => ReactNode;
  /** The owner's answer on a saved event that an event resembles, under their pair. */
  renderAnswer?: (event: PreviewEvent, playerEventId: number) => ReactNode;
}>;

/** An event whose checks accepted it, whatever was decided of it next. */
type Accepted = Extract<PreviewEvent, Readonly<{ event: AcceptedEvent }>>;
type Duplicate = Extract<PreviewEvent, Readonly<{ outcome: 'duplicate_not_added' }>>;

/** Whether an event holds the first label of the terms that the preview defines (CL-IHM-26). */
type FirstLabels = Readonly<{ hasFirstType: boolean; hasFirstPrecedence: boolean }>;

type ShownProps<E extends PreviewEvent> = Readonly<{ event: E; preview: PreviewEventsProps }>;

// The blocks in their order, and the one that each outcome stands in.
const BLOCKS: readonly EventBlock[] = [
  'refused',
  'awaiting_split_choice',
  'to_add',
  'duplicates',
  'not_recorded',
  'ignored',
];
const BLOCK_OF: Readonly<Record<PreviewEvent['outcome'], EventBlock>> = {
  refused: 'refused',
  ['awaiting_split_choice']: 'awaiting_split_choice',
  added: 'to_add',
  ['added_with_warning']: 'to_add',
  ['duplicate_not_added']: 'duplicates',
  ['not_recorded_sensitive_data']: 'not_recorded',
  ignored: 'ignored',
};

const isAccepted = (event: PreviewEvent): event is Accepted => 'event' in event;
const isToAdd = (event: PreviewEvent): event is EventToAdd => 'eventTypeId' in event;

/** The import's own message for each problem of an event, which quotes the event as read (IMP-20). */
function Messages({
  position,
  problems,
  preview: { readEvents, context },
}: Readonly<{
  position: number;
  problems: readonly EventProblem[];
  preview: PreviewEventsProps;
}>): ReactNode {
  const event = known(readEvents[position - 1], `event ${String(position)} as read`);
  return (
    <ul className="flex flex-col gap-1">
      {problems.map((problem) => (
        // A problem is found once: its values, which tell it from the others, key it.
        <li key={JSON.stringify(problem)}>
          {eventMessage(problem, { position, event }, context).text}
        </li>
      ))}
    </ul>
  );
}

/** The two context indications, and the detail that helps to check them, never kept (IMP-15, IMP-22). */
function contextItems({ context }: AcceptedEvent): readonly DefinitionItem[] {
  return [
    {
      term: sentence('sensitivity.returnFromInjury'),
      details: valueLabel('InjuryReturn', context.injuryReturn),
    },
    {
      term: sentence('sensitivity.gameStakes'),
      details: valueLabel('GameStakes', context.gameStakes),
    },
    ...(context.detail === undefined
      ? []
      : [{ term: sentence('imports.previewEventContextDetail'), details: context.detail }]),
  ];
}

/** What stands after the date, type, description and sources of an accepted event (IMP-15, IMP-18, IMP-22). */
function otherItems(
  shown: Accepted,
  preview: PreviewEventsProps,
  { hasFirstType, hasFirstPrecedence }: FirstLabels,
): readonly DefinitionItem[] {
  const { position, event } = shown;
  const warnings = 'warnings' in shown ? shown.warnings : [];
  const items: DefinitionItem[] = [
    ...contextItems(event),
    {
      // An event shows its confidence whenever it shows its type: both are first together.
      term: <GlossaryTerm term="researchConfidence" plain={!hasFirstType} />,
      key: 'research-confidence',
      details: valueLabel('ResearchConfidence', event.researchConfidence),
    },
  ];
  if (event.unverifiedNote !== undefined) {
    items.push({ term: sentence('imports.unverifiedNote'), details: event.unverifiedNote });
  }
  if (isToAdd(shown)) {
    items.push({
      term: <GlossaryTerm term="precedence" plain={!hasFirstPrecedence} />,
      key: 'precedence',
      details: valueLabel('Precedence', shown.precedence),
    });
  }
  if (warnings.length > 0) {
    items.push({
      term: sentence('imports.importWarnings'),
      details: <Messages position={position} problems={warnings} preview={preview} />,
    });
  }
  return items;
}

/** The event that another one resembles: a saved one, or an earlier one of the result. */
function resembledEvent(of: Duplicate['of'], { events, savedEvents }: PreviewEventsProps) {
  return 'playerEventId' in of
    ? known(
        savedEvents.find(({ playerEventId }) => playerEventId === of.playerEventId),
        `the saved event ${String(of.playerEventId)}`,
      )
    : known(
        events.filter(isAccepted).find(({ position }) => position === of.position),
        `event ${String(of.position)}, which another one repeats`,
      );
}

/**
 * An event beside the one it resembles, with the owner's answer under them when that one is
 * saved: an earlier event of the result takes none (IMP-25, IMP-26, CL-IMP-38).
 */
function ResemblancePair({
  event,
  preview,
  of,
  hasFirstType,
}: ShownProps<Accepted> & Readonly<{ of: Duplicate['of']; hasFirstType: boolean }>): ReactNode {
  return (
    <EventPair
      position={event.position}
      event={event.event}
      other={resembledEvent(of, preview)}
      typeNames={preview.typeNames}
      timeZone={preview.timeZone}
      hasFirstType={hasFirstType}
    >
      {'playerEventId' in of && preview.renderAnswer?.(event, of.playerEventId)}
    </EventPair>
  );
}

/** The possible duplicates of an event to add, each beside it, in their order (IMP-25). */
function PossibleDuplicates({ event, preview }: ShownProps<EventToAdd>): ReactNode {
  return (
    <ul className="flex flex-col gap-4">
      {event.possibleDuplicates.map((possible) => (
        <li key={possible.playerEventId}>
          <ResemblancePair event={event} preview={preview} of={possible} hasFirstType={false} />
        </li>
      ))}
    </ul>
  );
}

/**
 * An accepted event: its facts, which the pair of a duplicate gives, its flag, which says
 * nothing more (CL-IMP-28), and the possible duplicates of an event to add.
 */
function AcceptedBody({
  event,
  preview,
  first,
}: ShownProps<Accepted> & Readonly<{ first: FirstLabels }>): ReactNode {
  const others = otherItems(event, preview, first);
  if (event.outcome === 'duplicate_not_added') {
    return (
      <>
        <ResemblancePair
          event={event}
          preview={preview}
          of={event.of}
          hasFirstType={first.hasFirstType}
        />
        <DefinitionList items={others} />
      </>
    );
  }
  const facts = eventItems(resultFacts(event.event, preview), first.hasFirstType);
  return (
    <>
      {isToAdd(event) && event.flagged && (
        <p>
          <StatusPill tone="warning" label={sentence('imports.previewEventFlagged')} />
        </p>
      )}
      <DefinitionList items={[...facts, ...others]} />
      {isToAdd(event) && event.possibleDuplicates.length > 0 && (
        <PossibleDuplicates event={event} preview={preview} />
      )}
    </>
  );
}

/** What an event shows: its messages alone when it is refused or ignored (IMP-20), and its facts otherwise. */
function EventBody({
  event,
  preview,
  first,
}: ShownProps<PreviewEvent> & Readonly<{ first: FirstLabels }>): ReactNode {
  if (isAccepted(event)) {
    return <AcceptedBody event={event} preview={preview} first={first} />;
  }
  const problems =
    event.outcome === 'refused' ? [...event.refusals, ...event.warnings] : [event.reason];
  return <Messages position={event.position} problems={problems} preview={preview} />;
}

/** What only reading can check, and what the checks do not show, once above the blocks (DSN-24, IMP-14, IMP-17). */
function Reminders(): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <p>
        {sentence('imports.previewEventReadingRules')} {sentence('imports.previewEventReadingFix')}
      </p>
      <p>{sentence('imports.previewEventPressOnly')}</p>
      <p>{sentence('imports.previewEventChecksLimit')}</p>
    </div>
  );
}

/**
 * The events of an import preview (IMP-19, IMP-20, IMP-22, IHM-29), read-only: under the
 * reminders of what only reading can check (DSN-24), one folded block for each outcome that
 * has events, in the order of the result, each event with its facts or the import's own
 * messages, and beside the event it duplicates or may duplicate (IMP-25, IMP-26). The
 * owner's choices come from outside, through the two render props. A result without any
 * event shows nothing here.
 */
export function PreviewEvents(props: PreviewEventsProps): ReactNode {
  const { events, blockTitles, renderChoices } = props;
  if (events.length === 0) {
    return null;
  }
  const blocks = BLOCKS.map((block) => ({
    block,
    held: events.filter(({ outcome }) => BLOCK_OF[outcome] === block),
  })).filter(({ held }) => held.length > 0);
  // The events in the order of the page, whose first labels open the definitions.
  const inOrder = blocks.flatMap(({ held }) => held);
  const firstAccepted = inOrder.find(isAccepted);
  const firstToAdd = inOrder.find(isToAdd);
  return (
    <Card title={sentence('imports.previewEventsTitle')}>
      <Reminders />
      {blocks.map(({ block, held }) => (
        <Disclosure
          key={block}
          summary={sentence('imports.previewEventBlock', {
            title: blockTitles[block],
            n: formatCount(held.length),
          })}
        >
          <ul className="flex flex-col gap-6">
            {held.map((event) => (
              <li key={event.position} className="flex flex-col gap-3 border-t border-line pt-4">
                <h3 className="font-semibold">
                  {sentence('imports.previewEventNumber', { n: formatCount(event.position) })}
                </h3>
                <EventBody
                  event={event}
                  preview={props}
                  first={{
                    hasFirstType: event.position === firstAccepted?.position,
                    hasFirstPrecedence: event.position === firstToAdd?.position,
                  }}
                />
                {renderChoices?.(event)}
              </li>
            ))}
          </ul>
        </Disclosure>
      ))}
    </Card>
  );
}
