// The one selection of the Telegram messages that concern a withdrawn event or a deleted
// player, which the discard, the count shown before the confirmation and the eraser share
// (TEL-38, CL-TEL-09, notifications domain model §1.8).

import { eq, inArray, or } from 'drizzle-orm';

import {
  events,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';

import type { Database, Transaction } from '@/lib/db';
import type { PlayerEventId, PlayerId } from '@/lib/stats-engine';

/** What is erased: an event, or a player with every event of theirs, by identifier. */
export type ConcernedTarget = Readonly<
  { kind: 'event'; eventId: PlayerEventId } | { kind: 'player'; playerId: PlayerId }
>;

/** The alert sheets and the update-journal entries that the target's erasure deletes. */
export type ErasedWithTarget = Readonly<{
  sheetIds: readonly number[];
  updateIds: readonly number[];
}>;

const facts = notificationMessageFacts;
const messages = notificationMessages;
const eventRows = notificationMessageEvents;

// A concerned message, with the digest or catch-up that it was grouped into.
const REACHED = { id: messages.id, into: messages.groupedIntoMessageId } as const;
type Reached = Readonly<{ id: number; into: number | null }>;

/**
 * The messages that the target concerns by themselves: by an event row, by a fact about a
 * case of its events or about an erased sheet or entry, and, for a player, by naming them.
 */
async function directly(
  db: Database | Transaction,
  target: ConcernedTarget,
  { sheetIds, updateIds }: ErasedWithTarget,
): Promise<Reached[]> {
  const ofTarget =
    target.kind === 'event' ? eq(events.id, target.eventId) : eq(events.playerId, target.playerId);
  const namingAnEvent = db
    .select({ id: eventRows.messageId })
    .from(eventRows)
    .innerJoin(events, eq(events.id, eventRows.playerEventId))
    .where(ofTarget);
  // An event without a case gives a null here, which no fact matches.
  const casesOfEvents = db.select({ id: events.caseId }).from(events).where(ofTarget);
  const withAFact = db
    .select({ id: facts.messageId })
    .from(facts)
    .where(
      or(
        inArray(facts.caseId, casesOfEvents),
        inArray(facts.alertSheetId, [...sheetIds]),
        inArray(facts.alertSheetUpdateId, [...updateIds]),
      ),
    );
  const namingThePlayer =
    target.kind === 'player' ? eq(messages.playerId, target.playerId) : undefined;
  return db
    .select(REACHED)
    .from(messages)
    .where(
      or(inArray(messages.id, namingAnEvent), inArray(messages.id, withAFact), namingThePlayer),
    );
}

/**
 * The ids of the Telegram messages that concern the event or the player `target`, each once,
 * in ascending order, whatever their status and their chat (TEL-38, CL-TEL-09, CL-TEL-31):
 * those that name one of its events, those about the case of one of them, those about a
 * sheet or an update entry of `erased`, those that name the player, and every digest or
 * catch-up that grouped one of these, however many groupings away. `erased.updateIds` names
 * every entry that goes, those of an erased sheet included, since a message about an update
 * names its entry and not its sheet (CL-ALE-16). It reads what is committed when it runs: a
 * caller that locks these messages calls it again once it holds them, and goes on only when
 * the answer names no other message. It writes and locks nothing.
 */
export async function concernedMessages(
  db: Database | Transaction,
  target: ConcernedTarget,
  erased: ErasedWithTarget,
): Promise<readonly number[]> {
  let reached: readonly Reached[] = await directly(db, target, erased);
  const ids = new Set(reached.map(({ id }) => id));
  // Upward only, to an id not yet seen, so that the walk ends even on rows that loop.
  for (;;) {
    const above = reached
      .map(({ into }) => into)
      .filter((into): into is number => into !== null && !ids.has(into));
    if (above.length === 0) {
      return [...ids].toSorted((first, second) => first - second);
    }
    for (const id of above) {
      ids.add(id);
    }
    reached = await db.select(REACHED).from(messages).where(inArray(messages.id, above));
  }
}
