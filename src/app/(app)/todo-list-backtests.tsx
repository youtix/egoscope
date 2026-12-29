import { paths } from '@/lib/navigation';
import { requestDeadlineText } from '@/lib/screen-parts';
import { formatDate, formatGameTime, toIsoDate } from '@/lib/time';
import { Badge, DefinitionList } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { ItemLink } from './todo-list-item';

import type { ItemContext, ItemProps } from './todo-list-item';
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
 * A request to do (IHM-20, BKT-17): its player, trigger and kind, its deadline in the
 * owner's zone, in the short form, with the time remaining, and the marks "Deadline soon",
 * "Prompt copied" and that of a prompt that used an earlier sheet version (TAX-23).
 */
export function RequestItem({ item, context }: ItemProps<RequestTodoItem>): ReactNode {
  return (
    <>
      <ItemLink href={paths.request(item.id)} text={item.player.displayName} />
      <DefinitionList items={requestFacts(item, context)} />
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
