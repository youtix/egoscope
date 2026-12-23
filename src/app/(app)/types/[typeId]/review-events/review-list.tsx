import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { eventsToReview, getType, listByStatus, resolveTypeId } from '@/lib/taxonomy';
import { formatZoneStatement } from '@/lib/time';
import { DefinitionList, EmptyState, GlossaryTerm, LinkButton, Notice, TextLink } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { reviewEvent } from './actions';
import { namesOf, shownEvent } from './review-facts';
import { ReviewRow } from './review-row';

import type { Database } from '@/lib/db';
import type { EventToReview, StatusGroup } from '@/lib/taxonomy';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The types that the events of each mark may go to, each with its name. */
type Targets = Readonly<{
  requalify: readonly SelectOption[];
  distribute: readonly SelectOption[];
}>;

/**
 * The validated research types other than `typeId`, which an event to requalify may be
 * reassigned to: never a calendar-derived type (TAX-25, CL-TAX-20).
 */
function reassignmentTargets(groups: readonly StatusGroup[], typeId: string): SelectOption[] {
  return groups
    .filter((group) => group.status === 'validated')
    .flatMap((group) => group.types)
    .filter((type) => type.id !== typeId && type.calendarDerivation === null)
    .map((type) => ({ value: type.id, label: type.name }));
}

/**
 * The types that an event of the split type `typeId` may be distributed to: those of the
 * split, followed through the merges and splits made since (TAX-29, CL-TAX-22).
 */
async function distributionTargets(db: Database, typeId: string): Promise<SelectOption[]> {
  const resolution = await resolveTypeId(db, typeId);
  return resolution.kind === 'split'
    ? resolution.into.map((type) => ({ value: type.id, label: type.name }))
    : [];
}

/** The targets of each mark, those of a split read only when one of `rows` is to distribute. */
async function targetsOf(
  db: Database,
  {
    typeId,
    rows,
    groups,
  }: Readonly<{ typeId: string; rows: readonly EventToReview[]; groups: readonly StatusGroup[] }>,
): Promise<Targets> {
  const isDistributing = rows.some((row) => row.mark === 'to_distribute');
  return {
    requalify: reassignmentTargets(groups, typeId),
    distribute: isDistributing ? await distributionTargets(db, typeId) : [],
  };
}

/** What the list holds: why, by the marks of its events, and the zone of its instants (CL-IHM-04). */
function Introduction({
  typeId,
  name,
  rows,
  zone,
}: Readonly<{ typeId: string; name: string; rows: readonly EventToReview[]; zone: string }>) {
  const marks = new Set(rows.map((row) => row.mark));
  return (
    <div className="flex flex-col gap-2">
      <DefinitionList
        items={[
          {
            term: <GlossaryTerm term="eventType" />,
            key: 'type',
            details: <TextLink href={paths.typeSheet(typeId)} label={name} />,
          },
        ]}
      />
      {marks.has('to_requalify') && <p>{sentence('taxonomy.reviewIntroRequalify')}</p>}
      {marks.has('to_distribute') && <p>{sentence('taxonomy.reviewIntroDistribute')}</p>}
      {rows.some((row) => row.referenceAt !== null) && (
        <p className="text-ink-muted">{formatZoneStatement(zone)}</p>
      )}
    </div>
  );
}

/**
 * The events of a type left to review by a change of the type (TAX-25, TAX-29, CA-TAX-12):
 * the events to requalify after a narrowing or a merge that does not cover the union, the
 * events to distribute after a split, each with its player, reference date, sheet version
 * and description, and the choices of its mark, in the order they were recorded. An
 * unknown type is a missing page; a type with nothing to review says why and leads to its
 * sheet (IHM-56); a database that fails is told in words (IHM-16).
 */
export async function ReviewList({ typeId }: Readonly<{ typeId: string }>): Promise<ReactNode> {
  // The events are read at the time of the request, never in a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    logger.error('The events to review could not be read.', { cause: database.error.kind });
    return <Notice tone="danger" message={sentence('taxonomy.reviewListUnavailable')} />;
  }
  const { db } = database;
  const [type, rows, groups, zone] = await Promise.all([
    getType(db, typeId),
    eventsToReview(db, typeId),
    listByStatus(db),
    getParam(db, 'display.timeZone'),
  ]);
  if (type === null) {
    notFound();
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        title={sentence('taxonomy.reviewEmptyTitle')}
        reason={sentence('taxonomy.reviewEmptyReason')}
        action={
          <LinkButton
            href={paths.typeSheet(typeId)}
            label={sentence('taxonomy.reviewOpenTypeSheet')}
          />
        }
      />
    );
  }
  const names = namesOf(groups);
  const targets = await targetsOf(db, { typeId, rows, groups });
  return (
    <div className="flex flex-col gap-4">
      <Introduction typeId={typeId} name={type.sheet.name} rows={rows} zone={zone} />
      <ol className="flex flex-col gap-4">
        {rows.map((row, index) => (
          <li key={row.eventId}>
            <ReviewRow
              action={reviewEvent}
              typeId={typeId}
              event={shownEvent(row, zone, names)}
              targets={row.mark === 'to_requalify' ? targets.requalify : targets.distribute}
              isFirst={index === 0}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}
