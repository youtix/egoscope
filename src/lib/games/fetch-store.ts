// The transaction of one fetch-queue unit that the source answered (module map §2.4,
// games; TRV-30): its rows, the derivations they call for, the hooks of their changes and
// the unit's deletion, all or nothing, so that no interruption loses a request
// (CL-SEN-16, CL-TAX-19). Internal to games, used by fetch-queue.ts.
import { and, eq, lte, TransactionRollbackError } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { consolidate, markUnavailable } from './completeness';
import { callHooks } from './fetch-changes';
import { ingestAnswer } from './fetch-ingest';
import { isMappedSince } from './fetch-read';
import { refreshIndicators } from './indicators';
import { recordRecovery } from './outage';

import type { StoreRefusal } from './fetch-ingest';
import type { FetchQueueContext, LeasedUnit } from './fetch-lease';
import type { UnitAnswer } from './fetch-read';
import type { CasesChange, FetchQueueHooks } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** Why a unit's answer was not stored: a refusal of its rows, or a hook's failure; either rolls it back. */
type StoreFailure<E> =
  | Readonly<{ kind: 'refused'; refusal: StoreRefusal }>
  | Readonly<{ kind: 'hook_failed'; error: E }>;

/** What became of the unit: deleted, or kept, due at once, for a need that came while it was read. */
export type Finished =
  Readonly<{ kind: 'done' }> | Readonly<{ kind: 'kept'; nextAttemptAt: EpochMs }>;

/** The unit's work, read at `readAt`, the instant its players were taken. */
type Finishing = Readonly<{ unit: LeasedUnit; readAt: EpochMs }>;

/**
 * Runs `work` in one transaction that a failure rolls back whole, the failure being the
 * answer (TRV-30).
 */
async function allOrNothing<T, F>(
  db: Database,
  work: (tx: Transaction) => Promise<Result<T, F>>,
): Promise<Result<T, F>> {
  let failure: Err<F> | undefined;
  try {
    return await db.transaction(async (tx) => {
      const done = await work(tx);
      if (!done.ok) {
        failure = done;
        tx.rollback();
      }
      return done;
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the failure is the answer.
    if (failure !== undefined && error instanceof TransactionRollbackError) {
      return failure;
    }
    throw error;
  }
}

/**
 * Deletes the unit, done (TRV-29), unless a need came while it was read: a request of the
 * same scope enqueued after `readAt`, or, for the resources read by player, a mapping
 * established since, whose player it did not ask for (games-and-statistics §1.9). Such a
 * unit is kept, due at once and its cursor cleared, so that the need is never lost.
 */
export async function finishUnit(tx: Transaction, { unit, readAt }: Finishing): Promise<Finished> {
  const isByPlayer = unit.kind === 'season_box_scores' || unit.kind === 'player_records';
  if (!isByPlayer || !(await isMappedSince(tx, readAt))) {
    const readAtDate = new Date(readAt);
    const deleted = await tx
      .delete(fetchQueueItems)
      .where(and(eq(fetchQueueItems.id, unit.id), lte(fetchQueueItems.requestedAt, readAtDate)))
      .returning({ id: fetchQueueItems.id });
    if (deleted.length > 0) {
      return { kind: 'done' };
    }
  }
  const nextAttemptAt = now();
  await tx
    .update(fetchQueueItems)
    .set({
      leaseExpiresAt: null,
      nextAttemptAt: new Date(nextAttemptAt),
      attempts: 0,
      waitReason: null,
      failingSince: null,
      cursor: null,
    })
    .where(eq(fetchQueueItems.id, unit.id));
  return { kind: 'kept', nextAttemptAt };
}

/**
 * The derivations that every stored answer calls for, games, lines, a directory or the
 * player file (STA-33, STA-35, STA-46, STA-47, CL-STA-12): the games past the correction
 * window consolidated, the sheets still missing marked unavailable, and every followed
 * player's indicators refreshed, his first NBA game and his stints included; gives the
 * cases they changed (CL-SEN-17).
 */
async function derive(tx: Transaction, ctx: FetchQueueContext): Promise<readonly CasesChange[]> {
  const params = await getParams(tx);
  const context = { now: now(), timeZone: params.get('display.timeZone') };
  const consolidated = await consolidate(tx, context);
  const unavailable = await markUnavailable(tx, context);
  await refreshIndicators(tx, {
    now: context.now,
    firstCoveredSeason: ctx.source.firstCoveredSeason(),
  });
  return [...(consolidated ?? []), ...(unavailable === null ? [] : [unavailable])];
}

/**
 * Stores what the unit read, in one transaction (module map §2.4; TRV-30): the source's
 * recovery, the unit's rows, the derivations they call for, the hooks their changes call
 * for, and the unit's deletion. A refusal of its rows or a hook's failure rolls it all
 * back, the unit leased as it was.
 */
export async function storeAnswer<E>(
  ctx: FetchQueueContext,
  { unit, answer }: Readonly<{ unit: LeasedUnit; answer: UnitAnswer }>,
  hooks: FetchQueueHooks<E>,
): Promise<Result<Finished, StoreFailure<E>>> {
  return allOrNothing(ctx.db, async (tx): Promise<Result<Finished, StoreFailure<E>>> => {
    await recordRecovery(tx, unit);
    const ingested = await ingestAnswer(tx, { ctx, unit, answer });
    if (!ingested.ok) {
      return err({ kind: 'refused', refusal: ingested.error });
    }
    const { isStored, ...changes } = ingested.value;
    const derived = isStored ? await derive(tx, ctx) : [];
    const called = await callHooks(
      tx,
      { ...changes, cases: [...changes.cases, ...derived] },
      hooks,
    );
    return called.ok
      ? ok(await finishUnit(tx, { unit, readAt: answer.readAt }))
      : err({ kind: 'hook_failed', error: called.error });
  });
}
