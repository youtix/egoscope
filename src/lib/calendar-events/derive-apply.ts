// The writes of a player's calendar derivation (CL-TAX-19, data model events-and-cases
// section 2.3), in his transaction: the fingerprint check and the creations, the version
// in force, the drops with their reactions and their case, the journal entries and the
// recalculation jobs. events, sensitivity and journal write their own tables.
import 'server-only';

import { asc, inArray } from 'drizzle-orm';

import { events } from '@/lib/db';
import {
  createCalendarDerived,
  eraseEvent,
  matchesWithdrawalFingerprint,
  restampSheetVersion,
} from '@/lib/events';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { eraseEventData, requestRecalculation } from '@/lib/sensitivity';

import type { Creation, Drop } from './derive-plan';
import type { CalendarDerivationRequestRow, DerivationReactions } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { TextRefusal } from '@/lib/events';
import type { Result } from '@/lib/result';
import type { PlayersScope, RecalculationCause } from '@/lib/sensitivity';

type RequestCause = CalendarDerivationRequestRow['cause'];

/** What one type's plan writes for the player, with the type's sheet version in force (CL-TAX-19). */
export type TypeWrites = Readonly<{
  typeId: string;
  versionNumber: number;
  creations: readonly Creation[];
  drops: readonly Drop[];
  restamps: readonly number[];
}>;

/** A player's derivation to write: his request's cause and flag, its task run, and its types' writes. */
type PlayerWrites = Readonly<{
  playerId: string;
  cause: RequestCause;
  followsOwnerChange: boolean;
  taskRunId: number;
  types: readonly TypeWrites[];
}>;

/** A creation whose template text the wording rules refused, by its type (DSN-20, CL-DSN-03). */
export type RefusedCreation = Readonly<{ typeId: string; refusal: TextRefusal }>;

/** The recalculation causes of a request's creations and of its drops (CL-SEN-17). */
type Causes = Readonly<{ creations: RecalculationCause; drops: RecalculationCause }>;

// The recalculation cause of the events that a request's run creates, and of those it
// drops (CL-SEN-17): a regular run or a stored history adds new cases and removes derived
// events; a type validated, reactivated or changed changes the taxonomy; a corrected
// birthday or team history corrects or removes events, whether it creates or drops them;
// another statistics identity corrects his statistics.
const ADDS_CASES: Causes = { creations: 'new_cases', drops: 'event_corrected_or_removed' };
const CHANGES_TAXONOMY: Causes = { creations: 'taxonomy_changed', drops: 'taxonomy_changed' };
const CORRECTS_EVENTS: Causes = {
  creations: 'event_corrected_or_removed',
  drops: 'event_corrected_or_removed',
};
const CORRECTS_STATISTICS: Causes = { creations: 'stats_correction', drops: 'stats_correction' };
const ADDING_CAUSES: ReadonlySet<RequestCause> = new Set([
  'statistics_update',
  'collection_pass',
  'history_stored',
]);
const TAXONOMY_CAUSES: ReadonlySet<RequestCause> = new Set([
  'type_validated',
  'type_reactivated',
  'type_changed',
]);

/** The recalculation causes of the run of a request of `cause` (CL-SEN-17). */
function causesOf(cause: RequestCause): Causes {
  if (ADDING_CAUSES.has(cause)) {
    return ADDS_CASES;
  }
  if (TAXONOMY_CAUSES.has(cause)) {
    return CHANGES_TAXONOMY;
  }
  return cause === 'mapping_changed' ? CORRECTS_STATISTICS : CORRECTS_EVENTS;
}

/**
 * The creations of `of.typeId` for `of.playerId` that no live withdrawal fingerprint
 * blocks, in one check of the ledger (CL-DSN-06, CL-DSN-09): only a fingerprint on the
 * derived game's own day blocks one, so that another qualifying game within the window is
 * still derived.
 */
export async function unblocked(
  db: Database | Transaction,
  of: Readonly<{ playerId: string; typeId: string }>,
  creations: readonly Creation[],
): Promise<readonly Creation[]> {
  const subjects = creations.map(({ gameDayOn }) => ({
    playerId: of.playerId,
    eventTypeId: of.typeId,
    reference: gameDayOn,
  }));
  const matches = await matchesWithdrawalFingerprint(db, subjects);
  return creations.filter((_, index) => matches[index] !== 'exact');
}

/**
 * Creates the unblocked events of each type with its version in force, journaling each one
 * that this call created; gives the types it created events of, and the refusals.
 */
async function create(tx: Transaction, writes: PlayerWrites) {
  const created = new Set<string>();
  const refused: RefusedCreation[] = [];
  for (const { typeId, versionNumber, creations } of writes.types) {
    const kept = await unblocked(tx, { playerId: writes.playerId, typeId }, creations);
    for (const creation of kept) {
      const result = await createCalendarDerived(tx, {
        playerId: writes.playerId,
        eventTypeId: typeId,
        sheetVersionNumber: versionNumber,
        derivedGameId: creation.gameId,
        description: creation.description,
      });
      if (!result.ok) {
        refused.push({ typeId, refusal: result.error });
      } else if (result.value.created) {
        created.add(typeId);
        await record(tx, {
          messageKey: 'calendar_event_derived',
          playerEventId: result.value.playerEvent.playerEventId,
          taskRunId: writes.taskRunId,
        });
      }
    }
  }
  return { created, refused };
}

/**
 * Locks, in ascending id, every event row of `eventIds`, before any case lock
 * (`sensitivity.eraseEventData`), and gives each with its case as it stands.
 */
async function lockEvents(
  tx: Transaction,
  eventIds: readonly number[],
): Promise<readonly Readonly<{ id: number; caseId: number | null }>[]> {
  return eventIds.length === 0
    ? []
    : tx
        .select({ id: events.id, caseId: events.caseId })
        .from(events)
        .where(inArray(events.id, [...eventIds]))
        .orderBy(asc(events.id))
        .for('update');
}

/**
 * Drops one event of the plan, its row locked and `planned.caseId` its case as it stands: the
 * reactions first, then the event, with a tally exit only when its game had started, then
 * its case when no event is left in it, then the journal entry.
 */
async function dropOne<E>(
  tx: Transaction,
  job: Readonly<{ writes: PlayerWrites; reactions: DerivationReactions<E> }>,
  planned: Drop,
): Promise<Result<undefined, E>> {
  const { eventId, caseId, reason, hasStarted } = planned;
  const { followsOwnerChange, playerId, taskRunId } = job.writes;
  const reacted = await job.reactions(tx, { eventId, caseId, reason, followsOwnerChange });
  if (!reacted.ok) {
    return reacted;
  }
  const variant = hasStarted ? 'no_longer_derived' : 'upcoming_derivation_drop';
  const erased = await eraseEvent(tx, eventId, { kind: variant });
  if (!erased.ok) {
    throw new Error(`The calendar-derived event ${String(eventId)} vanished under its row lock.`);
  }
  await eraseEventData(tx, erased.value.caseId, 'derivation_drop');
  await record(tx, { messageKey: 'calendar_event_dropped', playerId, taskRunId });
  return ok(undefined);
}

/**
 * Gives the kept events their type's version in force, then drops each event of the plans
 * in ascending id, every row locked first. Gives the types it dropped events of, or the
 * reactions' error.
 */
async function drop<E>(
  tx: Transaction,
  writes: PlayerWrites,
  reactions: DerivationReactions<E>,
): Promise<Result<ReadonlySet<string>, E>> {
  const planned = new Map(
    writes.types.flatMap(({ typeId, drops }) =>
      drops.map((one) => [one.eventId, { ...one, typeId }] as const),
    ),
  );
  const restamps = writes.types.flatMap((type) => type.restamps);
  const locked = await lockEvents(tx, [...restamps, ...planned.keys()]);
  if (restamps.length > 0) {
    await restampSheetVersion(tx, restamps);
  }
  const dropped = new Set<string>();
  for (const { id, caseId } of locked) {
    const event = planned.get(id);
    if (event === undefined) {
      continue;
    }
    const done = await dropOne(tx, { writes, reactions }, { ...event, caseId });
    if (!done.ok) {
      return done;
    }
    dropped.add(event.typeId);
  }
  return ok(dropped);
}

/**
 * Writes a player's derivation in his transaction `tx` (CL-TAX-19, CL-SUI-14, CL-SEN-17,
 * CL-SEN-25, CL-DSN-06, CL-TEL-21): every event row it changes locked first, in ascending
 * id; the kept events moved to their type's version in force; the drops, each after the
 * derivation reactions, given the request's `follows_owner_change`; the creations; then
 * one recalculation job of his per cause, the drops' first, each naming the types it
 * concerns, one that both drops and creates under one cause named once. No fingerprint and
 * no counter: a drop is no withdrawal. Gives the refused creations, or the reactions'
 * error, which leaves `tx` for the caller to roll back.
 */
export async function writePlayer<E>(
  tx: Transaction,
  writes: PlayerWrites,
  reactions: DerivationReactions<E>,
): Promise<Result<readonly RefusedCreation[], E>> {
  const dropped = await drop(tx, writes, reactions);
  if (!dropped.ok) {
    return err(dropped.error);
  }
  const { created, refused } = await create(tx, writes);
  const causes = causesOf(writes.cause);
  const jobs = new Map<RecalculationCause, ReadonlySet<string>>();
  const touch = (cause: RecalculationCause, typeIds: ReadonlySet<string>) => {
    if (typeIds.size > 0) {
      jobs.set(cause, new Set([...(jobs.get(cause) ?? []), ...typeIds]));
    }
  };
  touch(causes.drops, dropped.value);
  touch(causes.creations, created);
  for (const [cause, typeIds] of jobs) {
    const scope: PlayersScope = {
      kind: 'event_or_case_change',
      playerIds: [writes.playerId],
      eventTypeIds: [...typeIds],
    };
    await requestRecalculation(tx, scope, cause);
  }
  return ok(refused);
}
