import { reviewFlags } from '@/lib/sensitivity';
import { eventsToReview, listByStatus } from '@/lib/taxonomy';

import type { Database, Transaction } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { ReviewFlagItem } from '@/lib/sensitivity';
import type { EventToReview, TypeRef } from '@/lib/taxonomy';
import type { EpochMs, IsoDate } from '@/lib/time';

type Reader = Database | Transaction;

/**
 * The object a to-do item of an event to requalify or to distribute opens: the review
 * screen of the event's type, by the type's identifier (TAX-25, TAX-29).
 */
export type TypeReviewRef = Readonly<{ kind: 'type_review'; id: string }>;

/** The object a to-do item of a flagged case opens: the case, by its identifier (SEN-16). */
export type CaseRef = Readonly<{ kind: 'case'; id: number }>;

/**
 * An event to requalify after a narrowing, or to distribute after a split, in the to-do
 * list: its type (the split type, for an event to distribute), its player, its reference
 * date and the sheet version it was qualified under (IHM-20, TAX-25, TAX-29).
 */
export type EventReviewTodoItem = Readonly<{
  ref: TypeReviewRef;
  mark: EventToReview['mark'];
  eventId: number;
  type: TypeRef;
  player: EventToReview['player'];
  referenceDateOn: IsoDate | null;
  referenceAt: EpochMs | null;
  version: EventToReview['version'];
}>;

/**
 * A case flagged for review and not yet acknowledged, in the to-do list: the flag, the
 * player and type of the case, the day of the game it was raised on and since when
 * (IHM-20, SEN-16).
 */
export type CaseReviewTodoItem = Readonly<{
  ref: CaseRef;
  flagId: number;
  flag: ReviewFlagItem['flag'];
  type: TypeRef;
  player: EventToReview['player'];
  gameDay: IsoDate;
  raisedAt: EpochMs;
}>;

/** An item of the events and cases to review section. */
export type ReviewTodoItem = EventReviewTodoItem | CaseReviewTodoItem;

/** A Lot 2 reaction of the to-do list: the items its module adds to the review section. */
type ReviewReaction = (db: Reader) => Promise<readonly ReviewTodoItem[]>;

const LOT_2: Lot = 2;

// The to-do reaction list of module map 1.10 (CL-DSN-16): one slot per Lot 2 module, which
// the task that module names fills with one import and one entry, with its test.
//
// The slot of `detection` (UI-todo-lot2) lists the detected events marked "dating to
// verify" and "possible duplicate of a historical event" (DET-32, SEN-45), from
// `detection.detectedEvents({ mark })`. A narrowing or a split marks the detected events
// of the type too, the dismissed ones included, since a dismissal can be undone, but the
// list and its count leave an event out while it is dismissed (coordinator decision of
// 2 December). Lot 1 has no detected event, so nothing here reads one.
const LOT_2_REACTIONS: readonly ReviewReaction[] = [];

// The types by identifier, whatever their state: the type of an event to distribute is a
// split type, which is withdrawn.
async function typesById(db: Reader): Promise<ReadonlyMap<string, TypeRef>> {
  const groups = await listByStatus(db);
  return new Map(
    groups
      .flatMap((group) => group.types)
      .map((type) => [type.id, { id: type.id, name: type.name }]),
  );
}

function typeOf(types: ReadonlyMap<string, TypeRef>, typeId: string): TypeRef {
  const type = types.get(typeId);
  if (type === undefined) {
    throw new Error(`The type ${typeId} of a review item does not exist.`);
  }
  return type;
}

function eventItem(event: EventToReview, types: ReadonlyMap<string, TypeRef>): EventReviewTodoItem {
  return {
    ref: { kind: 'type_review', id: event.typeId },
    mark: event.mark,
    eventId: event.eventId,
    type: typeOf(types, event.typeId),
    player: event.player,
    referenceDateOn: event.referenceDateOn,
    referenceAt: event.referenceAt,
    version: event.version,
  };
}

function caseItem(flag: ReviewFlagItem, types: ReadonlyMap<string, TypeRef>): CaseReviewTodoItem {
  return {
    ref: { kind: 'case', id: flag.caseId },
    flagId: flag.id,
    flag: flag.flag,
    type: typeOf(types, flag.eventTypeId),
    player: { id: flag.playerId, displayName: flag.playerName },
    gameDay: flag.gameDay,
    raisedAt: flag.raisedAt,
  };
}

/**
 * The events and cases to review: one item per event to requalify (TAX-25) or to
 * distribute (TAX-29), by type then in the order they were recorded, each referring to
 * the review screen of its type; then one item per review flag not yet acknowledged
 * (SEN-16), oldest first, each referring to its case; then the items of the Lot 2
 * reactions, which the list calls only while `lot` is 2 (IHM-20). An event that was
 * requalified, reassigned, distributed or erased, and a flag that was acknowledged,
 * leave the list.
 */
export async function reviewItems(
  db: Reader,
  lot: Lot,
  reactions: readonly ReviewReaction[] = LOT_2_REACTIONS,
): Promise<readonly ReviewTodoItem[]> {
  const [marked, flags, types] = await Promise.all([
    eventsToReview(db),
    reviewFlags(db),
    typesById(db),
  ]);
  const added = lot === LOT_2 ? await Promise.all(reactions.map(async (react) => react(db))) : [];
  return [
    ...marked.map((event) => eventItem(event, types)),
    ...flags.map((flag) => caseItem(flag, types)),
    ...added.flat(),
  ];
}
