import { paths } from '@/lib/navigation';
import { attachedEventText, requestDeadlineText } from '@/lib/screen-parts';
import { formatDate, formatGameTime, toIsoDate } from '@/lib/time';
import { Badge, DefinitionList, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import { ItemLink } from './todo-list-item';

import type { ItemContext, ItemProps } from './todo-list-item';
import type { AttachedEvent } from '@/lib/backtests';
import type { RequestTodoItem, SupplementTodoItem } from '@/lib/todo';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/**
 * The facts of a request to do: its reference, trigger, kind, deadline and time remaining
 * (BKT-16). The game of the deadline is written in the short form, under the zone that Home
 * states (CL-IHM-04).
 */
function requestFacts(item: RequestTodoItem, { at, zone }: ItemContext): DefinitionItem[] {
  const { deadline: fullText, timeRemaining } = requestDeadlineText(item.deadline, at, zone);
  const deadline =
    item.deadline.kind === 'game' ? formatGameTime(item.deadline, zone, 'short') : fullText;
  return [
    { term: sentence('backtests.requestReference'), details: item.reference },
    {
      term: sentence('backtests.requestTrigger'),
      details: valueLabel('BacktestRequestTrigger', item.trigger),
    },
    {
      term: sentence('backtests.requestKind'),
      details: valueLabel('BacktestRequestKind', item.requestKind),
    },
    { term: sentence('backtests.requestDeadline'), details: deadline },
    ...(timeRemaining === null
      ? []
      : [{ term: sentence('backtests.requestTimeRemaining'), details: timeRemaining }]),
  ];
}

/**
 * A detected event attached to a request (BKT-18, CL-BKT-23): the link to its page, its status
 * when the owner dismissed it, its measured game, upcoming with the time remaining, played
 * with the mention that the backtest comes after it, or why none is known. The label of the
 * measured game opens its definition when `opensDefinition` says so (CL-IHM-26).
 */
function AttachedEventLine({
  event,
  context,
  opensDefinition,
}: Readonly<{ event: AttachedEvent; context: ItemContext; opensDefinition: boolean }>): ReactNode {
  const text = attachedEventText(event, context.at, context.zone);
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <TextLink href={paths.event(event.id)} label={text.link} />
        {event.isDismissed && <StatusPill label={label('DetectedEventStatus', 'dismissed')} />}
      </p>
      <DefinitionList
        items={[
          {
            term: <GlossaryTerm term="measuredGame" plain={!opensDefinition} />,
            key: 'game',
            details: (
              <div className="flex flex-col items-start gap-1">
                {text.timing !== null && <StatusPill label={text.timing} />}
                <span>{text.game}</span>
              </div>
            ),
          },
          ...(text.timeRemaining === null
            ? []
            : [{ term: sentence('backtests.requestTimeRemaining'), details: text.timeRemaining }]),
        ]}
      />
      {text.mention !== null && <p className="first-letter:uppercase">{text.mention}</p>}
    </>
  );
}

/**
 * A request to do (IHM-20, BKT-17): its player, trigger and kind, its deadline in the
 * owner's zone, in the short form, with the time remaining, the detected events attached to
 * it in the order of the read (BKT-18), and the marks "Deadline soon", "Prompt copied" and
 * that of a prompt that used an earlier sheet version (TAX-23). The first event opens the
 * definition of the measured game when the request is the list's first with an event, which
 * `isFirstWithEvents` says (CL-IHM-26).
 */
export function RequestItem({
  item,
  context,
  isFirstWithEvents,
}: ItemProps<RequestTodoItem> & Readonly<{ isFirstWithEvents: boolean }>): ReactNode {
  return (
    <>
      <ItemLink href={paths.request(item.id)} text={item.player.displayName} />
      <DefinitionList items={requestFacts(item, context)} />
      {item.attachedEvents.length > 0 && (
        <ul
          aria-label={sentence('interface.detectedEvents')}
          className="flex flex-col gap-3 border-l border-line pl-4"
        >
          {item.attachedEvents.map((event, index) => (
            <li key={event.id} className="flex flex-col gap-2">
              <AttachedEventLine
                event={event}
                context={context}
                opensDefinition={isFirstWithEvents && index === 0}
              />
            </li>
          ))}
        </ul>
      )}
      <span className="flex flex-wrap gap-2">
        {item.isDeadlineSoon && <Badge label={sentence('interface.deadlineSoon')} />}
        {item.lastCopiedAt !== null && <Badge label={sentence('backtests.promptCopied')} />}
        {item.outdatedTypes.length > 0 && (
          <Badge label={sentence('backtests.requestOutdatedSheet')} />
        )}
      </span>
    </>
  );
}

/**
 * A proposed supplement (CL-IHM-36): the player, the type his backtest lacks or the types
 * that an import left uncovered with each one's first uncovered day, and what accepting it
 * does; never the trigger of a type proposal nor a period.
 */
export function SupplementItem({ item }: ItemProps<SupplementTodoItem>): ReactNode {
  return (
    <>
      <ItemLink href={paths.player(item.player.id)} text={item.player.displayName} />
      {item.proposal === 'type' ? (
        <p>{sentence('interface.supplementForType', { type: item.eventType.name })}</p>
      ) : (
        <>
          <p>{sentence('interface.supplementForImport')}</p>
          <ul className="list-disc pl-6">
            {item.types.map(({ eventType, firstUncoveredOn }) => (
              <li key={eventType.id}>
                {firstUncoveredOn === null
                  ? eventType.name
                  : sentence('interface.uncoveredFrom', {
                      type: eventType.name,
                      date: formatDate(toIsoDate(firstUncoveredOn), 'short'),
                    })}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="text-ink-muted">
        {item.offer.action === 'create'
          ? sentence('interface.acceptCreatesSupplement')
          : sentence('interface.acceptUpdatesRequest', { reference: item.offer.request.reference })}
      </p>
    </>
  );
}
