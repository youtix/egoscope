// The alert sheets of a detection pass (ALE-02, ALE-03, CL-ALE-09): each event that the pass
// recorded goes through the one-event placement of produce.ts, under the trigger of the
// pass, inside the transaction that records it, so that its sheet is there when the pass
// ends. This file decides the order of the placements and their trigger; every other rule
// is the placement's. No message is sent from here: the joinings are returned for the
// notifications to name them.
import 'server-only';

import { inArray } from 'drizzle-orm';

import { events } from '@/lib/db';
import { lockPlayers } from '@/lib/players';

import { placeSheetEvent } from './produce';

import type { Writer } from './outcome-changes';
import type { SheetJoining } from './produce-sheet';
import type { Transaction } from '@/lib/db';

/**
 * Locks the rows of the players of the events `eventIds` until `tx` ends, in one statement
 * in ascending identifier, before any placement: two transactions that place events of
 * several players then cannot deadlock on those rows. The events are read before the lock
 * to name their players, and nothing is judged from that read.
 */
async function lockPlayersOfEvents(tx: Transaction, eventIds: readonly number[]): Promise<void> {
  const rows = await tx
    .select({ playerId: events.playerId })
    .from(events)
    .where(inArray(events.id, eventIds));
  await lockPlayers(
    tx,
    rows.map((row) => row.playerId),
    'no key update',
  );
}

/**
 * Places each of the events `eventIds` that the detection pass `passId` recorded on an alert
 * sheet (ALE-02, CA-ALE-01), in one transaction of `db` or inside the caller's, without any
 * action of the owner. Each gets a new sheet, joins the sheet of its game or, when it is
 * already on one or may have none, changes nothing (ALE-03, CL-ALE-09, CL-ALE-14). The
 * facts carry `passId` (CL-ALE-28). The events are placed in ascending identifier, whatever
 * the order given, so that the initial section of a new sheet is that of the earliest one.
 * Gives the joinings, the sheet and the event, in the order of the placements: the caller
 * hands each to the notifications in the same transaction.
 */
export async function produceForPass(
  db: Writer,
  passId: string,
  eventIds: readonly number[],
): Promise<readonly SheetJoining[]> {
  const ascending = eventIds.toSorted((first, second) => first - second);
  return db.transaction(async (tx) => {
    await lockPlayersOfEvents(tx, ascending);
    const joinings: SheetJoining[] = [];
    for (const eventId of ascending) {
      const placement = await placeSheetEvent(tx, eventId, { kind: 'pass', passId });
      if (placement.kind === 'joined') {
        joinings.push(placement.joining);
      }
    }
    return joinings;
  });
}
