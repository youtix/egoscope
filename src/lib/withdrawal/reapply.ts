// The re-application of the withdrawal ledger to the data that a restore has just loaded
// (CL-TRV-06; operations.md section 2.5, steps 4 and 5): the players to delete again, the
// judgment of the other players' events against the fingerprints recorded since the backup,
// then the erasures, the counter and the full recalculation, in the restore's own transaction. The hashes of the
// ledger cannot be read back, so a fingerprint is found by asking for the days around an
// event, never by listing the fingerprints (ADR 0017).
import 'server-only';

import { asc, inArray, notInArray, or } from 'drizzle-orm';

import { events, followedPlayers } from '@/lib/db';
import {
  fingerprintSubjectOf,
  isDeletedPlayer,
  keepWithdrawnCountAtLeast,
  matchesWithdrawalFingerprint,
} from '@/lib/events';
import { getParams } from '@/lib/params';
import { requestFullRecalculation } from '@/lib/sensitivity';
import { addDays, userDay } from '@/lib/time';

import { erasePlayer } from './player-data';
import { reapplicationStart } from './reapply-since';
import { eraseEventWithScope } from './withdraw';

import type { ArchiveManifest, LedgerReapplied } from '@/lib/backups';
import type { Transaction } from '@/lib/db';
import type { FingerprintSubject } from '@/lib/events';
import type { EpochMs, IsoDate } from '@/lib/time';

// The variant of both erasures: no ledger entry, no growth of the counter, no journal
// entry, no job and no Telegram step (sensitive-data.md sections 2.1 and 2.2).
const REAPPLICATION = { kind: 'restore_reapplication' } as const;

/** A restored event as the ledger sees it, with its identifier. */
type RestoredEvent = Readonly<{ id: number; subject: FingerprintSubject }>;

/**
 * A day of the correspondence window of a restored event, its own day included, as the
 * fingerprint of that day would name it.
 */
type WindowDay = Readonly<{
  eventId: number;
  isOwnDay: boolean;
  subject: FingerprintSubject & Readonly<{ reference: IsoDate }>;
}>;

/** What the fingerprints decide: the events to withdraw again, and those to check, by ascending id. */
type Judgment = Readonly<{ toWithdraw: readonly number[]; toCheck: readonly number[] }>;

const ascending = (left: number, right: number): number => left - right;

/** The restored players that a deleted-player entry matches, whatever their status (CL-JOU-24). */
async function playersToDelete(tx: Transaction): Promise<readonly string[]> {
  const restored = await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .orderBy(asc(followedPlayers.id));
  const deleted: string[] = [];
  for (const { id } of restored) {
    if (await isDeletedPlayer(tx, id)) {
      deleted.push(id);
    }
  }
  return deleted;
}

/**
 * The restored events, of every origin and state, that have a fingerprint recorded after
 * `since` on their day or within their window, those of the players `except` left out.
 */
async function eventsNearFingerprints(
  tx: Transaction,
  except: readonly string[],
  since: EpochMs,
): Promise<readonly RestoredEvent[]> {
  const rows = await tx
    .select({
      id: events.id,
      playerId: events.playerId,
      eventTypeId: events.eventTypeId,
      referenceAt: events.referenceAt,
      referenceDateOn: events.referenceDateOn,
    })
    .from(events)
    .where(notInArray(events.playerId, [...except]));
  const restored = rows.map((row) => ({ id: row.id, subject: fingerprintSubjectOf(row) }));
  const matches = await matchesWithdrawalFingerprint(
    tx,
    restored.map(({ subject }) => subject),
    since,
  );
  return restored.filter((_, index) => matches[index] !== 'none');
}

/** Every day of the windows of `near`, by the zone and the window that the restore loaded. */
async function windowDaysOf(
  tx: Transaction,
  near: readonly RestoredEvent[],
): Promise<readonly WindowDay[]> {
  const params = await getParams(tx);
  const zone = params.get('display.timeZone');
  const gap = params.get('imports.duplicateMaxDateGapDays');
  const offsets = Array.from({ length: 2 * gap + 1 }, (_, index) => index - gap);
  return near.flatMap(({ id, subject }) => {
    const { reference } = subject;
    const ownDay = typeof reference === 'number' ? userDay(reference, zone) : reference;
    return offsets.map((offset) => ({
      eventId: id,
      isOwnDay: offset === 0,
      subject: { ...subject, reference: addDays(ownDay, offset) },
    }));
  });
}

/** One text for each fingerprint: its player, its type and its day. */
const fingerprintOf = ({ subject }: WindowDay): string =>
  `${subject.playerId}|${subject.eventTypeId}|${subject.reference}`;

/**
 * Judges the events of every player but `except` against the live fingerprints recorded
 * after `since` (CL-TRV-06, CL-DSN-06), in a number of statements that does not grow with
 * them: the one event on the day of a fingerprint is to withdraw again, and leaves the
 * others of its window alone; several on that day, or none but some within the window, are
 * to check. An event to withdraw under one fingerprint is not to check for another.
 */
async function judgeEvents(
  tx: Transaction,
  except: readonly string[],
  since: EpochMs,
): Promise<Judgment> {
  const days = await windowDaysOf(tx, await eventsNearFingerprints(tx, except, since));
  const matches = await matchesWithdrawalFingerprint(
    tx,
    days.map(({ subject }) => subject),
    since,
  );
  const withdrawnDays = days.filter((_, index) => matches[index] === 'exact');
  const toWithdraw = new Set<number>();
  const toCheck = new Set<number>();
  const byFingerprint = Map.groupBy(withdrawnDays, (day) => fingerprintOf(day));
  for (const reached of byFingerprint.values()) {
    const onItsDay = reached.filter(({ isOwnDay }) => isOwnDay);
    const concerned = onItsDay.length === 0 ? reached : onItsDay;
    const decided = onItsDay.length === 1 ? toWithdraw : toCheck;
    for (const { eventId } of concerned) {
      decided.add(eventId);
    }
  }
  return {
    toWithdraw: [...toWithdraw].toSorted(ascending),
    toCheck: [...toCheck].filter((id) => !toWithdraw.has(id)).toSorted(ascending),
  };
}

/**
 * Locks in one statement, in ascending id, every event row that the step erases, those of
 * the players `playerIds` and `eventIds`, before the first case lock, as
 * `eraseEventWithScope` asks of a caller that erases several events (sensitive-data.md
 * section 2.1, lock order).
 */
async function lockEventsToErase(
  tx: Transaction,
  playerIds: readonly string[],
  eventIds: readonly number[],
): Promise<void> {
  await tx
    .select({ id: events.id })
    .from(events)
    .where(or(inArray(events.playerId, playerIds), inArray(events.id, eventIds)))
    .orderBy(asc(events.id))
    .for('update');
}

/** Erases the players, then the events, with nothing recorded: a refusal is a bug, thrown. */
async function eraseAgain(
  tx: Transaction,
  playerIds: readonly string[],
  eventIds: readonly number[],
): Promise<void> {
  for (const playerId of playerIds) {
    const erased = await erasePlayer(tx, playerId, REAPPLICATION);
    if (!erased.ok) {
      throw new Error(`A restored player to delete again was refused: ${erased.error.kind}.`);
    }
  }
  for (const eventId of eventIds) {
    const erased = await eraseEventWithScope(tx, eventId, REAPPLICATION);
    if (!erased.ok) {
      throw new Error(`A restored event to withdraw again was refused: ${erased.error.kind}.`);
    }
  }
}

/**
 * Re-applies the withdrawal ledger to the data that a restore has loaded, in the restore's
 * transaction `tx` (TRV-53, CL-TRV-06, CL-DSN-04, CL-DSN-08, CL-SEN-18; operations.md
 * section 2.5, steps 4 and 5): deletes again, with the scope of JOU-24, each restored
 * player that a deleted-player entry matches, whatever their status and the entry's
 * instant; withdraws again, with the scope of DSN-27, the one restored event of a
 * fingerprint's player and type on its day, by the fingerprints recorded since the backup
 * alone (`reapplicationStart`), and gives the events to check when several are on that day, or none is but some are
 * within the correspondence window; keeps the larger of the counter and the one that
 * `backup` held; and records one full recalculation, whatever it re-applied, which it does
 * not run. It judges every event before it erases any, and locks all the event rows that it
 * erases first. It writes no ledger entry and no journal entry, asks Telegram nothing, and
 * throws on a refused erasure, so that the restore keeps nothing. The events of a player
 * deleted again count in neither number of events.
 */
export async function reapplyLedger(
  tx: Transaction,
  backup: ArchiveManifest,
): Promise<LedgerReapplied> {
  const playerIds = await playersToDelete(tx);
  const { toWithdraw, toCheck } = await judgeEvents(tx, playerIds, reapplicationStart(backup));
  await lockEventsToErase(tx, playerIds, toWithdraw);
  await eraseAgain(tx, playerIds, toWithdraw);
  await keepWithdrawnCountAtLeast(tx, backup.withdrawnEventCount);
  await requestFullRecalculation(tx, 'recalculation');
  return {
    playersDeletedAgain: playerIds.length,
    eventsWithdrawnAgain: toWithdraw.length,
    eventsToCheck: toCheck,
  };
}
