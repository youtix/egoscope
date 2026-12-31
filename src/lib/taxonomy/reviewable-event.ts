// The event that the owner's review of a changed type settles, locked after its player and
// judged before the choice (TAX-25, TAX-29, CL-IHM-18). Internal to the module: the choices
// themselves are in review-events.ts.
import 'server-only';

import { eq } from 'drizzle-orm';

import { events } from '@/lib/db';
import { lockPlayerOfEvent } from '@/lib/players';
import { changedElsewhere, err, ok } from '@/lib/result';

import type { NoLongerExists, Transaction } from '@/lib/db';
import type { EventRow } from '@/lib/events';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** Why an event cannot be settled, whatever the choice: gone, changed meanwhile, or not marked for it. */
export type ReviewableRefusal =
  NoLongerExists | ChangedElsewhere<EventRow> | Readonly<{ kind: 'not_marked' }>;

type LinkMark = NonNullable<EventRow['typeLinkMark']>;

const NO_LONGER_EXISTS: ReviewableRefusal = { kind: 'no_longer_exists' };
const NOT_MARKED: ReviewableRefusal = { kind: 'not_marked' };

/**
 * The event `eventId`, locked for the choice in the caller's transaction `tx`, its player's
 * row before its own, if it still holds `mark` at `expectedVersion`. It judges, in this
 * order, an event gone, a stale version, then the mark (TAX-25, TAX-29, CL-IHM-18).
 */
export async function reviewable(
  tx: Transaction,
  eventId: number,
  { expectedVersion, mark }: Readonly<{ expectedVersion: number; mark: LinkMark }>,
): Promise<Result<EventRow, ReviewableRefusal>> {
  await lockPlayerOfEvent(tx, eventId);
  const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
  if (event === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (event.rowVersion !== expectedVersion) {
    return err(changedElsewhere(event));
  }
  return event.typeLinkMark === mark ? ok(event) : err(NOT_MARKED);
}
