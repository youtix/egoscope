import { io } from 'next/cache';

import { getDb } from '@/lib/db';
import { teams } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { incidentName } from '@/lib/screen-parts';
import { formatDate, formatInstant, now } from '@/lib/time';
import { todoList } from '@/lib/todo';
import { Card, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { hideIncident } from './todo-list-actions';
import { RequestItem, SupplementItem } from './todo-list-backtests';
import { HideForm } from './todo-list-forms';
import { ItemLink } from './todo-list-item';
import { PlayersItem } from './todo-list-players';

import type { ItemContext, ItemProps } from './todo-list-item';
import type { Database } from '@/lib/db';
import type {
  CaseReviewTodoItem,
  EventReviewTodoItem,
  IncidentTodoItem,
  TodoItem,
  TodoList,
  TodoSection,
  TypeProposalTodoItem,
} from '@/lib/todo';
import type { ReactNode } from 'react';

/** An open incident (IHM-20, CL-IHM-20): its name, its start, its consequence, and "Hide". */
function IncidentItem({ item, context }: ItemProps<IncidentTodoItem>): ReactNode {
  return (
    <>
      <ItemLink
        href={paths.status()}
        text={incidentName({ kind: item.incidentKind, serviceRole: item.serviceRole })}
      />
      <p>
        {sentence('interface.todoIncidentSince', {
          date: formatInstant(item.startedAt, context.zone, 'short'),
        })}
      </p>
      <p>{item.consequence}</p>
      <HideForm action={hideIncident.bind(null, item.ref.id)} />
    </>
  );
}

/** A proposed type, to validate or reject on its sheet (IHM-20, document 02). */
function TypeProposalItem({ item, context }: ItemProps<TypeProposalTodoItem>): ReactNode {
  return (
    <>
      <ItemLink href={paths.typeSheet(item.ref.id)} text={item.name} />
      <p>{valueLabel('EventTypeOrigin', item.origin)}</p>
      <p>
        {sentence('interface.typeProposedOn', {
          date: formatInstant(item.proposedAt, context.zone, 'short'),
        })}
      </p>
    </>
  );
}

/** The reference date of an event to review: its day, or its instant in the owner's zone. */
function referenceDateOf(item: EventReviewTodoItem, zone: string): string | null {
  if (item.referenceDateOn !== null) {
    return formatDate(item.referenceDateOn, 'short');
  }
  return item.referenceAt === null ? null : formatInstant(item.referenceAt, zone, 'short');
}

/** An event to requalify or to distribute (TAX-25, TAX-29), on the review screen of its type. */
function EventReviewItem({ item, context }: ItemProps<EventReviewTodoItem>): ReactNode {
  const date = referenceDateOf(item, context.zone);
  return (
    <>
      <ItemLink
        href={paths.eventsToReview(item.ref.id)}
        text={sentence('interface.eventToReview', {
          mark: valueLabel('EventTypeLinkMark', item.mark),
          player: item.player.displayName,
          type: item.type.name,
        })}
      />
      {date !== null && (
        <DefinitionList items={[{ term: sentence('sensitivity.referenceDate'), details: date }]} />
      )}
    </>
  );
}

/** A case flagged for review (SEN-16), on its case sheet. */
function CaseReviewItem({ item }: ItemProps<CaseReviewTodoItem>): ReactNode {
  return (
    <>
      <ItemLink
        href={paths.case(item.ref.id)}
        text={sentence('interface.caseToReview', {
          flag: valueLabel('ReviewFlag', item.flag),
          player: item.player.displayName,
          type: item.type.name,
        })}
      />
      <p>{sentence('interface.caseGameDay', { date: formatDate(item.gameDay, 'short') })}</p>
    </>
  );
}

/**
 * The first request of the list with an attached event, the one that opens the definition of
 * the measured game (CL-IHM-26); none while no request has one, as in Lot 1.
 */
function firstWithEvents(list: TodoList): TodoItem | undefined {
  return list.sections
    .flatMap((section) => section.items)
    .find((item) => 'requestKind' in item && item.attachedEvents.length > 0);
}

/** One item, by the section that holds it and the fields that tell it apart. */
function Item({
  item,
  context,
  isFirstWithEvents,
}: ItemProps<TodoItem> & Readonly<{ isFirstWithEvents: boolean }>): ReactNode {
  if ('requestKind' in item) {
    return <RequestItem item={item} context={context} isFirstWithEvents={isFirstWithEvents} />;
  }
  if ('proposal' in item) {
    return <SupplementItem item={item} context={context} />;
  }
  if ('incidentKind' in item) {
    return <IncidentItem item={item} context={context} />;
  }
  if ('origin' in item) {
    return <TypeProposalItem item={item} context={context} />;
  }
  if ('mark' in item) {
    return <EventReviewItem item={item} context={context} />;
  }
  if ('flag' in item) {
    return <CaseReviewItem item={item} context={context} />;
  }
  return <PlayersItem item={item} context={context} />;
}

/** A key that no other item of the list shares. */
function keyOf(item: TodoItem): string {
  if ('eventId' in item) {
    return `event-${String(item.eventId)}`;
  }
  if ('flagId' in item) {
    return `flag-${String(item.flagId)}`;
  }
  if ('proposal' in item) {
    const of = item.proposal === 'type' ? item.eventType.id : String(item.importId);
    return `supplement-${item.player.id}-${of}`;
  }
  return 'id' in item.ref ? `${item.ref.kind}-${String(item.ref.id)}` : item.ref.kind;
}

/** A section with its heading, its items and, for the incidents, the count of hidden ones (CL-IHM-20). */
function Section({
  section,
  context,
  first,
}: Readonly<{
  section: TodoSection;
  context: ItemContext;
  first: TodoItem | undefined;
}>): ReactNode {
  const headingId = `todo-${section.section}`;
  const title = valueLabel('TodoSection', section.section);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-base leading-snug font-semibold">
        {/* "Players", the plural of a followed player's label, is Home's first label of the
            term (IHM-15, CL-IHM-26); the other headings are phrases and stay plain. */}
        {section.section === 'players' ? (
          <GlossaryTerm term="followedPlayer" label={title} />
        ) : (
          title
        )}
      </h3>
      {section.items.length > 0 && (
        <ul className="flex flex-col gap-4">
          {section.items.map((item) => (
            <li key={keyOf(item)} className="flex flex-col gap-2">
              <Item item={item} context={context} isFirstWithEvents={item === first} />
            </li>
          ))}
        </ul>
      )}
      {section.hiddenCount > 0 && (
        <p className="text-ink-muted">
          {sentence('interface.hiddenIncidents', { n: formatCount(section.hiddenCount) })}
        </p>
      )}
    </section>
  );
}

/** The names of the teams of the candidates, read only when a mapping to establish lists one. */
async function teamNamesFor(db: Database, list: TodoList): Promise<ReadonlyMap<number, string>> {
  const hasCandidates = list.sections.some((section) =>
    section.items.some((item) => 'candidates' in item && item.candidates.length > 0),
  );
  if (!hasCandidates) {
    return new Map();
  }
  const current = await teams(db);
  return new Map(current.map((team) => [team.teamId, sentence('interface.teamName', team)]));
}

/**
 * The to-do list of Home (IHM-20): the sections of `todo.todoList` in their fixed order,
 * an empty one left out, "Nothing to do right now" when no item is left, the count of the
 * hidden incidents shown even then (CL-IHM-20); each item a link to its
 * screen, its dates in the short form under the zone that Home states (CL-IHM-04), "Hide" on an
 * incident with the count of the hidden ones (CL-IHM-20) and "Not now" on a pause
 * suggestion (JOU-22). Read at the time of the request; a server without a database is a
 * deployment fault, which the error screen shows.
 */
export async function TodoListBlock(): Promise<ReactNode> {
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the to-do list: ${database.error.kind}.`);
  }
  const { db } = database;
  const at = now();
  const [list, zone] = await Promise.all([todoList(db), getParam(db, 'display.timeZone')]);
  const context = { at, zone, teamNames: await teamNamesFor(db, list) };
  const first = firstWithEvents(list);
  return (
    <Card title={<GlossaryTerm term="toDoList" />}>
      {list.count === 0 && <p>{sentence('interface.nothingToDo')}</p>}
      {list.sections.map((section) => (
        <Section key={section.section} section={section} context={context} first={first} />
      ))}
    </Card>
  );
}
