import 'server-only';

import { and, asc, eq, ne, sql } from 'drizzle-orm';

import { events, games } from '@/lib/db';

import type { CaseRow } from './types';
import type { Transaction } from '@/lib/db';
import type { CaseId } from '@/lib/stats-engine';

/** What the rebuild of a case will write (CL-SUI-17). */
export type RebuiltCase = Readonly<{
  /** The earliest-recorded event left, whose creation instant the case takes. */
  earliestEventId: number;
  origin: CaseRow['origin'];
}>;

/**
 * What the rebuild of the case `caseId` will write once the event `withoutEventId`, null for
 * none, is left out of it (CL-SUI-17): null when the case holds no other event, otherwise the
 * earliest-recorded event left, by `created_at` then by identifier, and the origin it gives
 * the case (SUI-05, SUI-07, CL-VUE-13): tracked for a detected event, and for a
 * calendar-derived one recorded before its game's scheduled start; historical otherwise.
 *
 * The answer holds no creation instant: the database's instants are finer than a JavaScript
 * date, so a caller copies and compares `created_at` in SQL, by the event's identifier.
 *
 * It takes no lock: the caller holds the row of the player, and has locked the event's row,
 * then the case's row, before it reads, so that two erasures in one case never each rebuild it
 * from the other's event. The game's row is not locked: a scheduled start that another
 * transaction changes between two reads can change the origin of a calendar-derived case.
 */
export async function rebuiltCaseOf(
  tx: Transaction,
  caseId: CaseId,
  withoutEventId: number | null,
): Promise<RebuiltCase | null> {
  const notLeftOut = withoutEventId === null ? undefined : ne(events.id, withoutEventId);
  const [earliest] = await tx
    .select({
      id: events.id,
      origin: events.origin,
      // Compared in the database, whose instants are finer than a JavaScript date.
      isBeforeDerivedGame: sql<boolean>`coalesce(${events.createdAt} < ${games.scheduledStartAt}, false)`,
    })
    .from(events)
    .leftJoin(games, eq(games.id, events.derivedGameId))
    .where(and(eq(events.caseId, caseId), notLeftOut))
    .orderBy(asc(events.createdAt), asc(events.id))
    .limit(1);
  if (earliest === undefined) {
    return null;
  }
  const isTracked =
    earliest.origin === 'detected' ||
    (earliest.origin === 'calendar' && earliest.isBeforeDerivedGame);
  return { earliestEventId: earliest.id, origin: isTracked ? 'tracked' : 'historical' };
}
