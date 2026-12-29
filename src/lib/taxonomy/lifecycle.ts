import 'server-only';

import { eq } from 'drizzle-orm';

import { checkText } from '@/lib/ai-exchange';
import {
  eventTypes,
  eventTypeStatusChanges,
  typeIllustrationSources,
  updateVersioned,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { err } from '@/lib/result';
import { now } from '@/lib/time';

import type { TypeRejectionReason } from './queries';
import type { EventTypeRow } from './types';
import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** The owner's rejection of a proposal as its screen sends it (TAX-13, CL-IHM-18). */
export type Rejection = Readonly<{
  /** The reason, from the closed list of TAX-13. */
  reason: TypeRejectionReason;
  /** The optional comment: blank or absent means none (CL-TAX-11). */
  comment?: string;
  /** The `row_version` that the screen showed. */
  expectedVersion: number;
}>;

/** The owner's reopening of a rejected type as its screen sends it (TAX-14, CL-IHM-18). */
export type Reopening = Readonly<{
  /** The `row_version` that the screen showed. */
  expectedVersion: number;
}>;

/** Why a rejection is refused (TAX-10, TAX-13, CL-IHM-18). */
export type RejectionRefusal =
  | NoLongerExists
  | Readonly<{ kind: 'not_proposed'; status: EventTypeRow['status'] }>
  | ChangedElsewhere<EventTypeRow>
  | Readonly<{ kind: 'invalid_comment'; breaches: readonly TextRuleBreach[] }>;

/** Why a reopening is refused (TAX-10, TAX-14, CL-IHM-18). */
export type ReopeningRefusal =
  | NoLongerExists
  | Readonly<{ kind: 'not_rejected'; status: EventTypeRow['status'] }>
  | ChangedElsewhere<EventTypeRow>;

/** A change of a type that the save makes only at the version the screen showed. */
type Change = Readonly<{
  typeId: string;
  expectedVersion: number;
  set: Partial<typeof eventTypes.$inferInsert>;
}>;

/** The refusal of a type that no longer exists (CL-IHM-19). */
export const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };

/** The row of the type `typeId`, if it still exists (TAX-10). */
export async function readType(tx: Transaction, typeId: string): Promise<EventTypeRow | undefined> {
  const [type] = await tx.select().from(eventTypes).where(eq(eventTypes.id, typeId));
  return type;
}

/** `text` trimmed, as it is stored: null when nothing is left, which is no text (CL-TAX-11). */
export function trimmed(text = ''): string | null {
  const kept = text.trim();
  return kept === '' ? null : kept;
}

/** What the wording rules find wrong with `text`, under the bound of DSN-20 (DSN-10, DSN-21). */
export async function breachesOf(
  tx: Transaction,
  text: string,
): Promise<readonly TextRuleBreach[]> {
  return checkText(text, await getParam(tx, 'events.maxDescriptionLength'));
}

/**
 * Saves `change` only if the version of the type is still the one the screen showed: a
 * version that moved before the read is refused as one that moves before the write, with
 * the type as it now stands (CL-IHM-18).
 */
export async function saveVersioned(
  tx: Transaction,
  { typeId, expectedVersion, set }: Change,
): Promise<Result<EventTypeRow, ChangedElsewhere<EventTypeRow> | NoLongerExists>> {
  return updateVersioned(tx, eventTypes, {
    where: eq(eventTypes.id, typeId),
    expectedVersion,
    set,
  });
}

/** Writes the dated transition of `typeId`, which the row check of the table limits (TAX-10). */
export async function recordTransition(
  tx: Transaction,
  typeId: string,
  transition: Pick<typeof eventTypeStatusChanges.$inferInsert, 'fromStatus' | 'toStatus'>,
): Promise<void> {
  await tx
    .insert(eventTypeStatusChanges)
    .values({ eventTypeId: typeId, changedAt: new Date(now()), ...transition });
}

/**
 * Writes what every rejection of the proposal `typeId` leaves beside its row, saved by the
 * caller in `tx` (TAX-10, TAX-13, CL-TAX-16): the dated transition from proposed to
 * rejected, the erasure of its illustration sources and the journal entry.
 */
export async function recordRejection(tx: Transaction, typeId: string): Promise<void> {
  await recordTransition(tx, typeId, { fromStatus: 'proposed', toStatus: 'rejected' });
  await tx.delete(typeIllustrationSources).where(eq(typeIllustrationSources.eventTypeId, typeId));
  await record(tx, { messageKey: 'type_rejected', eventTypeId: typeId });
}

/** Why the proposal `type` is not rejected with `rejection`, if it is not (TAX-13, CL-IHM-18). */
async function rejectionRefusal(
  tx: Transaction,
  type: EventTypeRow,
  rejection: Rejection,
): Promise<RejectionRefusal | undefined> {
  if (type.status !== 'proposed') {
    return { kind: 'not_proposed', status: type.status };
  }
  const comment = trimmed(rejection.comment);
  // A stale version is left to the save, so that no reason is drawn from a sheet the screen did not show.
  if (comment === null || type.rowVersion !== rejection.expectedVersion) {
    return undefined;
  }
  const breaches = await breachesOf(tx, comment);
  return breaches.length > 0 ? { kind: 'invalid_comment', breaches } : undefined;
}

/**
 * Rejects the proposal `typeId` in the caller's transaction `tx`, only if its version is
 * still `rejection.expectedVersion` (TAX-10, TAX-13, CL-TAX-11, CL-TAX-16, CL-IHM-18).
 * Refused with no write, in this order: when the type is gone; when it is not proposed;
 * when its version moved on, with the type as it now stands; and when the comment, trimmed,
 * breaks the wording rules under `events.maxDescriptionLength` (DSN-10). A rejection moves
 * the type to rejected with its closed-list reason and comment, a dated transition and a
 * journal entry, erases its illustration sources and so puts it in the do-not-repropose
 * list. It records no recalculation, since the table of CL-SEN-17 does not name it.
 */
export async function reject(
  tx: Transaction,
  typeId: string,
  rejection: Rejection,
): Promise<Result<EventTypeRow, RejectionRefusal>> {
  const before = await readType(tx, typeId);
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  const refusal = await rejectionRefusal(tx, before, rejection);
  if (refusal !== undefined) {
    return err(refusal);
  }
  const saved = await saveVersioned(tx, {
    typeId,
    expectedVersion: rejection.expectedVersion,
    set: {
      status: 'rejected',
      rejectionReason: rejection.reason,
      rejectionComment: trimmed(rejection.comment),
    },
  });
  if (saved.ok) {
    await recordRejection(tx, typeId);
  }
  return saved;
}

/**
 * Brings the rejected type `typeId` back to proposed in the caller's transaction `tx`, only
 * if its version is still `reopening.expectedVersion` (TAX-10, TAX-14, CL-TAX-16, CL-IHM-18).
 * Refused with no write, in this order: when the type is gone; when it is not rejected; when
 * its version moved on, with the type as it now stands. The type comes back with the sheet
 * it had, its rejection reason and comment cleared, a dated transition and a journal entry;
 * it has no illustration source until a new exploration brings some. It records no
 * recalculation (CL-SEN-17).
 */
export async function reopen(
  tx: Transaction,
  typeId: string,
  reopening: Reopening,
): Promise<Result<EventTypeRow, ReopeningRefusal>> {
  const before = await readType(tx, typeId);
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (before.status !== 'rejected') {
    return err({ kind: 'not_rejected', status: before.status });
  }
  const saved = await saveVersioned(tx, {
    typeId,
    expectedVersion: reopening.expectedVersion,
    set: { status: 'proposed', rejectionReason: null, rejectionComment: null },
  });
  if (saved.ok) {
    await recordTransition(tx, typeId, { fromStatus: 'rejected', toStatus: 'proposed' });
    await record(tx, { messageKey: 'type_reopened', eventTypeId: typeId });
  }
  return saved;
}
