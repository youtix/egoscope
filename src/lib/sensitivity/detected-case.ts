// The case of a new detected event (Lot 2: DET-37, SUI-01; detection.md section 8, request
// 7; events-and-cases.md section 2.4): written in the routing's transaction, before
// `tracking.createTrackedCase` takes its id; the recalculation job that the routing records
// then attaches it to its game as it does any case.
import 'server-only';

import { eq, sql } from 'drizzle-orm';

import { cases, events } from '@/lib/db';
import { recordCaseLinks } from '@/lib/events';
import { now } from '@/lib/time';

import { present } from './case-rows';

import type { Transaction } from '@/lib/db';
import type { CaseId } from '@/lib/stats-engine';

/** A column of the event `eventId`, read by the database, which keeps instants finer than a JavaScript date. */
const columnOf = (column: typeof events.createdAt | typeof events.referenceAt, eventId: number) =>
  sql<Date>`(select ${column} from ${events} where ${events.id} = ${eventId})`;

/**
 * Writes, in the caller's transaction `tx`, the case of the detected event `eventId` and
 * gives its id (DET-37, SUI-01, CL-SEN-02): a case of origin tracked, awaiting its game with
 * the reason "game not played yet", created at the event's creation instant, its reference
 * instant the one the event records (DET-30), and no measured game; the event is linked to
 * it through `events.recordCaseLinks`. It writes no history entry and records no
 * recalculation job: the routing records the job, which attaches the case to its game, the
 * regrouping rules applying unchanged (CL-VUE-03). An unknown event, one that is not
 * detected, or one that already has a case is a bug of the caller, thrown.
 */
export async function createCaseOfDetectedEvent(tx: Transaction, eventId: number): Promise<CaseId> {
  const [event] = await tx
    .select({
      playerId: events.playerId,
      eventTypeId: events.eventTypeId,
      origin: events.origin,
      caseId: events.caseId,
    })
    .from(events)
    .where(eq(events.id, eventId));
  if (event?.origin !== 'detected' || event.caseId !== null) {
    throw new Error(`Event ${String(eventId)} is not a detected event without a case`);
  }
  const [written] = await tx
    .insert(cases)
    .values({
      playerId: event.playerId,
      eventTypeId: event.eventTypeId,
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      referenceInstantAt: columnOf(events.referenceAt, eventId),
      referenceInstantOrigin: 'known_instant',
      createdAt: columnOf(events.createdAt, eventId),
      computedAt: new Date(now()),
    })
    .returning({ id: cases.id });
  const { id } = present(written, 'case written');
  await recordCaseLinks(tx, [{ eventId, caseId: id }]);
  return id;
}
