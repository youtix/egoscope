// What a recalculation job covers and where it stands (SEN-34, CL-SEN-16; sensitivity-and-profiles.md
// section 1.4): its players one by one, then the trends of its types one by one, each in
// ascending identifier, with the cursor that its row keeps between chunks, so that a job
// resumes where its last chunk ended whatever the invocation. Internal to the module: the
// runner of full-recalculation.ts reads it.
import 'server-only';

import { asc, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { cases, events, eventTypes, followedPlayers, sensitivityProfiles } from '@/lib/db';

import type { RecalculationJobRow } from './types';
import type { Transaction } from '@/lib/db';

/**
 * Where a running job stands (TRV-30): in the phase of its players or of its trends, after
 * the last player or type done, null before the first; the types whose trends it
 * recalculates, null for every type; and the profiles it wrote or erased so far.
 */
export type JobCursor = Readonly<{
  phase: 'players' | 'trends';
  after: string | null;
  trendTypes: readonly string[] | null;
  profileCount: number;
}>;

const JOB_CURSOR = z.object({
  phase: z.enum(['players', 'trends']),
  after: z.string().nullable(),
  trendTypes: z.array(z.string()).nullable(),
  profileCount: z.number().int().nonnegative(),
});

/** The cursor that a running job's row holds (TRV-30); a running job without one is a bug, thrown. */
export function readCursor(text: string | null): JobCursor {
  return JOB_CURSOR.parse(JSON.parse(text ?? 'null'));
}

/** The first of `ids` after `after`, in code-unit order, which no locale changes; null when none is. */
function firstAfter(ids: readonly string[], after: string | null): string | null {
  let first: string | null = null;
  for (const id of ids) {
    if ((after === null || id > after) && (first === null || id < first)) {
      first = id;
    }
  }
  return first;
}

/**
 * The types whose trends a job recalculates once its players are done (SEN-34 item c,
 * SEN-36): every type for a full job; else the types it names and every type of its
 * players' profiles, cases and events when it starts, since each of their cases is written
 * again: a type that one of their cases leaves, by a requalification or a deletion, and a
 * type whose case changes with an event of another, as two cases on one game are set aside
 * together (SEN-06), have their trends recalculated too.
 */
async function trendTypesOf(
  tx: Transaction,
  job: RecalculationJobRow,
): Promise<readonly string[] | null> {
  if (job.playerIds === null) {
    return null;
  }
  const players = job.playerIds;
  const typed = await tx
    .select({ eventTypeId: sensitivityProfiles.eventTypeId })
    .from(sensitivityProfiles)
    .where(inArray(sensitivityProfiles.playerId, players))
    .union(
      tx
        .select({ eventTypeId: cases.eventTypeId })
        .from(cases)
        .where(inArray(cases.playerId, players)),
    )
    .union(
      tx
        .select({ eventTypeId: events.eventTypeId })
        .from(events)
        .where(inArray(events.playerId, players)),
    );
  const named = job.eventTypeIds ?? [];
  return [...new Set([...named, ...typed.map(({ eventTypeId }) => eventTypeId)])];
}

/** The cursor of a job that starts (SEN-34, TRV-30): before its first player, with the types of its trends. */
export async function startCursor(tx: Transaction, job: RecalculationJobRow): Promise<JobCursor> {
  return {
    phase: 'players',
    after: null,
    trendTypes: await trendTypesOf(tx, job),
    profileCount: 0,
  };
}

/**
 * The job's next player after `after` (SEN-34): of a full job, the next followed player,
 * whatever his status, since a withdrawn player's cases keep counting (H-JOU-07); of a
 * scoped job, the next it names, a player that a deletion took out of it meanwhile left
 * aside (CL-JOU-06). Null once none is left.
 */
export async function nextPlayer(
  tx: Transaction,
  job: RecalculationJobRow,
  after: string | null,
): Promise<string | null> {
  if (job.playerIds !== null) {
    return firstAfter(job.playerIds, after);
  }
  const [next] = await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(after === null ? undefined : gt(followedPlayers.id, after))
    .orderBy(asc(followedPlayers.id))
    .limit(1);
  return next?.id ?? null;
}

/** The next type after the cursor's whose trend the job recalculates, null once none is left (SEN-28, SEN-34). */
export async function nextTrendType(tx: Transaction, cursor: JobCursor): Promise<string | null> {
  if (cursor.trendTypes !== null) {
    return firstAfter(cursor.trendTypes, cursor.after);
  }
  const [next] = await tx
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(cursor.after === null ? undefined : gt(eventTypes.id, cursor.after))
    .orderBy(asc(eventTypes.id))
    .limit(1);
  return next?.id ?? null;
}
