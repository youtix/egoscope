import 'server-only';

import { DELETION_REASONS, getDb } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { eventTrace } from '@/lib/imports';
import { getType } from '@/lib/taxonomy';
import { Card, DefinitionList } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { deleteHistoricalEvent } from './historical-block-actions';
import { HistoricalDeletion } from './historical-block-deletion';
import { historicalFacts } from './historical-block-facts';

import type { Database } from '@/lib/db';
import type { HistoricalEvent } from '@/lib/events';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

// An identifier of an `events` row: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no event.
const EVENT_ID = /^[1-9]\d{0,9}$/u;
const MAX_EVENT_ID = 2_147_483_647;

// The reasons of a deletion, in the order of the closed list of IMP-33.
const REASONS: readonly SelectOption[] = DELETION_REASONS.map((reason) => ({
  value: reason,
  label: valueLabel('HistoricalEventDeletionReason', reason),
}));

/** The event that `eventId`, the route's parameter, names, if it can name one. */
function eventIdOf(eventId: string): number | null {
  const id = EVENT_ID.test(eventId) ? Number(eventId) : null;
  return id !== null && id <= MAX_EVENT_ID ? id : null;
}

/** The event's own type, read only when a warning names it: the surviving type of a merge. */
async function namedType(db: Database, event: HistoricalEvent) {
  const isNamed = event.importWarnings.some(({ kind }) => kind === 'attached_to_surviving_type');
  return isNamed ? getType(db, event.eventTypeId) : null;
}

/**
 * The historical block of the event page, for an event that an import brought (IMP-19,
 * IMP-31, IMP-33): its research confidence, its unverified note, every warning of the
 * import with its label, its precedence, the import that brought it and those that added
 * sources, the sources that the link check did not find and their spot-check verdicts, and
 * its deletion for a reason of the closed list. A calendar-derived or detected event has no
 * such block, and an identifier that names no event shows none either: the event block gives
 * the one answer for it (CL-DSN-05). Correcting and withdrawing the event are links of the
 * event block, not of this one (IHM-67, DSN-26).
 */
export async function HistoricalBlock({
  eventId,
}: Readonly<{ eventId: string }>): Promise<ReactNode> {
  const id = eventIdOf(eventId);
  if (id === null) {
    return null;
  }
  const database = await getDb();
  if (!database.ok) {
    return null;
  }
  const { db } = database;
  const trace = await eventTrace(db, id);
  if (trace === null) {
    return null;
  }
  const event = await getEvent(db, id);
  if (event?.origin !== 'historical') {
    return null;
  }
  const facts = historicalFacts({ event, trace, type: await namedType(db, event) });
  return (
    <Card title={sentence('imports.importDetails')}>
      <DefinitionList items={facts} />
      <HistoricalDeletion
        action={deleteHistoricalEvent}
        eventId={id}
        version={event.rowVersion}
        reasons={REASONS}
      />
    </Card>
  );
}
