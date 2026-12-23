// The leases of the fetch queue's units (module map §2.4, games; TRV-30): which due unit an
// invocation reads next, in STA-40 order, how long it holds it, and how a unit whose answer
// is not stored waits or is released. Internal to games, used by fetch-queue.ts, which
// also passes the context of the run its parts share.
import { and, asc, desc, eq, inArray, isNull, lte, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { fetchQueueItems } from '@/lib/db';
import { FUNCTION_LIMIT_MS } from '@/lib/quotas';
import { seasonOfDate } from '@/lib/stats-engine';
import { gameDay } from '@/lib/time';

import { seasonSpans } from './stored-schedule';

import type { FetchQueueItemRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Season, StatsSource } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** The task whose wake the due instants of the fetch queue set (module map §1.9). */
export const FETCH_TASK = 'statistics-fetch';

/**
 * How long an invocation holds the unit it reads: the host's function limit, 300 s on
 * Hobby (module map §1.6, hosting sheet), past which the invocation that leased it is over,
 * so that no other one reads the unit meanwhile (TRV-30).
 */
const LEASE_MS = FUNCTION_LIMIT_MS;

/** The kinds that the queue reads; the publication probe is the daily update's own (`publicationProbe`). */
export const READ_KINDS = [
  'season_games',
  'season_box_scores',
  'season_players',
  'player_records',
] as const;

/** A unit that the queue reads, leased by this invocation. */
export type LeasedUnit = FetchQueueItemRow & Readonly<{ kind: (typeof READ_KINDS)[number] }>;

/**
 * What a run of the fetch queue works with (module map §4): the database, outside any
 * transaction, since every call goes through the quota guard; the statistics source; the
 * deadline and signal of the run's calls; and the task run that its journal entries name.
 */
export type FetchQueueContext = Readonly<{
  db: Database;
  source: StatsSource;
  deadline: EpochMs;
  signal: AbortSignal;
  taskRunId: number;
}>;

// The other units of the queue, which the player file's turn looks at.
const otherUnit = alias(fetchQueueItems, 'other_unit');

/**
 * The season of the US date of `at` (CL-STA-21, CL-STA-28, CL-STA-30), the coming one
 * between seasons; while no stored span tells it, the season that starts in its year,
 * whose files the source answers or does not publish yet.
 */
export async function currentSeason(db: Database | Transaction, at: EpochMs): Promise<Season> {
  const found = seasonOfDate(gameDay(at), await seasonSpans(db));
  return found.ok ? found.season : found.error.candidates[1];
}

const isReadKind = (kind: FetchQueueItemRow['kind']): kind is LeasedUnit['kind'] =>
  kind !== 'publication_probe';

/**
 * Leases the next unit due at `at`, in STA-40 order (H-STA-15): by its level, then the
 * newest season first, a unit with no season after the season units of its level, a
 * season's games before its other files, whose teams come with them, then the unit
 * enqueued first. A unit whose lease has expired is free again and taken over (TRV-30). The
 * current season's player file waits while that season's box scores are due, so that a
 * team change both give is dated by his first game with the new team (JOU-13).
 */
export async function leaseNext(
  db: Database,
  at: EpochMs,
  season: Season,
): Promise<LeasedUnit | undefined> {
  const atDate = new Date(at);
  const dueBoxScores = db
    .select({ id: otherUnit.id })
    .from(otherUnit)
    .where(
      and(
        eq(otherUnit.kind, 'season_box_scores'),
        eq(otherUnit.season, season),
        lte(otherUnit.nextAttemptAt, atDate),
      ),
    );
  const whenFree = or(
    isNull(fetchQueueItems.leaseExpiresAt),
    lte(fetchQueueItems.leaseExpiresAt, atDate),
  );
  const whenItsTurn = or(ne(fetchQueueItems.kind, 'player_records'), notExists(dueBoxScores));
  const next = db
    .select({ id: fetchQueueItems.id })
    .from(fetchQueueItems)
    .where(
      and(
        inArray(fetchQueueItems.kind, READ_KINDS),
        lte(fetchQueueItems.nextAttemptAt, atDate),
        whenFree,
        whenItsTurn,
      ),
    )
    .orderBy(
      asc(fetchQueueItems.priority),
      sql`${fetchQueueItems.season} DESC NULLS LAST`,
      desc(eq(fetchQueueItems.kind, 'season_games')),
      asc(fetchQueueItems.id),
    )
    .limit(1)
    .for('update', { skipLocked: true });
  const [row] = await db
    .update(fetchQueueItems)
    .set({ leaseExpiresAt: new Date(at + LEASE_MS) })
    .where(inArray(fetchQueueItems.id, next))
    .returning();
  return row !== undefined && isReadKind(row.kind) ? { ...row, kind: row.kind } : undefined;
}

/** Releases the unit, due again at `nextAttemptAt`, with what it waits for left as it was. */
export async function putBack(
  executor: Database | Transaction,
  unit: LeasedUnit,
  nextAttemptAt: EpochMs,
): Promise<void> {
  await executor
    .update(fetchQueueItems)
    .set({ leaseExpiresAt: null, nextAttemptAt: new Date(nextAttemptAt) })
    .where(eq(fetchQueueItems.id, unit.id));
}

/** Deletes a unit that is done (TRV-29). */
export async function deleteUnit(tx: Transaction, unit: LeasedUnit): Promise<void> {
  await tx.delete(fetchQueueItems).where(eq(fetchQueueItems.id, unit.id));
}
