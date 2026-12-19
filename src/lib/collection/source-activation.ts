// The activation of the press sources that the owner manages (COL-09, COL-10): deactivation
// periods, reactivation and the terminal withdrawal, each journaled in the transaction of the
// change (TRV-41).
import 'server-only';

import { and, eq, isNull, max } from 'drizzle-orm';

import { pressSourceDeactivations, pressSources, updateVersioned } from '@/lib/db';
import { record } from '@/lib/journal';
import { changedElsewhere, err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { lockedSource } from './sources';

import type { VersionRefusal } from './sources';
import type { PressSourceRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

// The shortest deactivation period, the precision of an instant: a reactivation at the
// instant of its deactivation, or after a clock that stepped back, closes the period this
// long after it opened, since `press_source_deactivations` ends a period after its start.
const SHORTEST_PERIOD_MS = 1;

/** A deactivation (`active: false`) or a reactivation of a source, with the version the screen showed. */
export type ActivationChange = Readonly<{ active: boolean; expectedVersion: number }>;

/** Why an activation change is not made: a refusal of the version, or a period already open. */
export type ActivationRefusal = VersionRefusal | Readonly<{ kind: 'deactivation_open' }>;

/** The open deactivation period of the source `sourceId`, locked for the change, if it has one. */
async function openPeriod(
  tx: Transaction,
  sourceId: number,
): Promise<Readonly<{ id: number; at: Date }> | undefined> {
  const [open] = await tx
    .select({ id: pressSourceDeactivations.id, at: pressSourceDeactivations.deactivatedAt })
    .from(pressSourceDeactivations)
    .where(
      and(
        eq(pressSourceDeactivations.pressSourceId, sourceId),
        isNull(pressSourceDeactivations.reactivatedAt),
      ),
    );
  return open;
}

/**
 * Closes the open deactivation period of the source `sourceId`, locked for the change, now,
 * or the shortest period after it opened when the clock reads no later instant (COL-09).
 */
async function closeOpenPeriod(tx: Transaction, sourceId: number): Promise<void> {
  const open = await openPeriod(tx, sourceId);
  if (open === undefined) {
    return;
  }
  const reactivatedAt = Math.max(now(), open.at.getTime() + SHORTEST_PERIOD_MS);
  await tx
    .update(pressSourceDeactivations)
    .set({ reactivatedAt: new Date(reactivatedAt) })
    .where(eq(pressSourceDeactivations.id, open.id));
}

/**
 * The instant at which a deactivation of the source `sourceId` opens its period: now, or the
 * end of its last period when the clock reads no later instant, so that no two periods of a
 * source overlap (COL-09).
 */
async function periodStart(tx: Transaction, sourceId: number): Promise<number> {
  const last = await tx
    .select({ at: max(pressSourceDeactivations.reactivatedAt) })
    .from(pressSourceDeactivations)
    .where(eq(pressSourceDeactivations.pressSourceId, sourceId));
  const ends = last.map((row) => row.at).filter((at) => at !== null);
  return Math.max(now(), ...ends.map((at) => at.getTime()));
}

/**
 * Closes the open deactivation period of the source `sourceId` when it is reactivated, or
 * opens one when it is deactivated, the source holding none: every period opens under the
 * source's row lock, after that check (COL-09).
 */
async function movePeriod(tx: Transaction, sourceId: number, isActive: boolean): Promise<void> {
  if (isActive) {
    await closeOpenPeriod(tx, sourceId);
    return;
  }
  const at = new Date(await periodStart(tx, sourceId));
  await tx.insert(pressSourceDeactivations).values({ pressSourceId: sourceId, deactivatedAt: at });
}

/**
 * Deactivates (`active: false`) or reactivates a source in the caller's transaction `tx`
 * (COL-09, variant B): a deactivation opens a deactivation period, at most one open per
 * source; a reactivation closes it. It judges, in this order, a source gone or withdrawn,
 * which is never reactivated (COL-10); then its state: a source already in the state asked
 * is returned as it is, and a deactivation of a source that holds an open period is
 * `deactivation_open`; then a version older than the stored one, `changed_elsewhere` with
 * the source as it stands (CL-IHM-18, CL-IHM-34). Journaled as `press_source_deactivated`
 * or `press_source_activated`.
 */
export async function setSourceActivation(
  tx: Transaction,
  sourceId: number,
  change: ActivationChange,
): Promise<Result<PressSourceRow, ActivationRefusal>> {
  const locked = await lockedSource(tx, sourceId);
  if (!locked.ok) {
    return locked;
  }
  const source = locked.value;
  if ((source.activationStatus === 'active') === change.active) {
    return ok(source);
  }
  if (!change.active && (await openPeriod(tx, sourceId)) !== undefined) {
    return err({ kind: 'deactivation_open' });
  }
  if (source.rowVersion !== change.expectedVersion) {
    return err(changedElsewhere(source));
  }
  await movePeriod(tx, sourceId, change.active);
  const saved = await updateVersioned(tx, pressSources, {
    where: eq(pressSources.id, sourceId),
    expectedVersion: change.expectedVersion,
    set: { activationStatus: change.active ? 'active' : 'deactivated' },
  });
  // Always a save, so no test tells this check or the version above from `true` and
  // `source.rowVersion`: the version was compared on the row locked for the change.
  if (saved.ok) {
    await record(tx, {
      messageKey: change.active ? 'press_source_activated' : 'press_source_deactivated',
      pressSourceId: sourceId,
    });
  }
  return saved;
}

/**
 * Withdraws a source for good in the caller's transaction `tx` (COL-10, variant B): it is
 * no longer read, can never be reactivated, and frees its address for a new source; its
 * articles, an attached one with its outlet and link included, are untouched and follow the
 * ordinary rules (CL-COL-15). A save sent with an older version is `changed_elsewhere`
 * (CL-IHM-18). Journaled as `press_source_withdrawn`.
 */
export async function withdrawSource(
  tx: Transaction,
  sourceId: number,
  change: Readonly<{ expectedVersion: number }>,
): Promise<Result<PressSourceRow, VersionRefusal>> {
  const locked = await lockedSource(tx, sourceId);
  if (!locked.ok) {
    return locked;
  }
  const saved = await updateVersioned(tx, pressSources, {
    where: eq(pressSources.id, sourceId),
    expectedVersion: change.expectedVersion,
    set: { activationStatus: 'withdrawn', withdrawnAt: new Date(now()) },
  });
  if (saved.ok) {
    await record(tx, { messageKey: 'press_source_withdrawn', pressSourceId: sourceId });
  }
  return saved;
}
