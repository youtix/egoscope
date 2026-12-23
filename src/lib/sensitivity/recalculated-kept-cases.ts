// The stored cases that the next recalculation leaves as they are (Lot 2: CL-DET-15,
// CL-VUE-03): a case all of whose events are dismissed, the last before the start of its
// expected game, is kept, its events not rewritten and its stored row as it was until a
// reinstatement. Internal to the module: `recalculated-cases.ts` reads them.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { cases, events, games } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { present } from './case-rows';

import type { CaseStatusReason } from './calculation-values';
import type { CaseStatus } from './case-queries';
import type { Transaction } from '@/lib/db';
import type { CaseId, CaseOrigin, DismissedCase, GameId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A measured game and its scheduled start. */
export type MeasuredGameStart = Readonly<{ gameId: GameId; scheduledStartAt: EpochMs }>;

/** A stored case as it is: its id, origin, state, reference instant and measured game. */
type StoredKeptCase = Readonly<{
  caseId: CaseId;
  origin: CaseOrigin;
  status: CaseStatus;
  statusReason: CaseStatusReason | null;
  referenceInstantAt: EpochMs | null;
  measuredGame: MeasuredGameStart | null;
}>;

/** The stored case of a dismissed case's earliest-recorded event, null when that event has none. */
export type StoredCaseReader = (dismissed: DismissedCase) => StoredKeptCase | null;

/** The instant of a stored date, none for none. */
const instantOf = (at: Date | null): EpochMs | null =>
  at === null ? null : toEpochMs(at.getTime());

/**
 * Reads, in one statement of the caller's transaction `tx`, the stored case of each event
 * of the `dismissed` cases with its measured game, and gives for each of these cases the
 * stored case of its earliest-recorded event, by creation instant then id as the case
 * writer orders them, as it is, or null when that event has no case (CL-DET-15,
 * CL-VUE-03, SEN-48). Locks nothing.
 */
export async function storedCasesOf(
  tx: Transaction,
  dismissed: readonly DismissedCase[],
): Promise<StoredCaseReader> {
  const rows = await tx
    .select({
      eventId: events.id,
      stored: {
        caseId: cases.id,
        origin: cases.origin,
        status: cases.status,
        statusReason: cases.statusReason,
        referenceInstantAt: cases.referenceInstantAt,
      },
      game: { gameId: games.id, scheduledStartAt: games.scheduledStartAt },
    })
    .from(events)
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(
      inArray(
        events.id,
        dismissed.flatMap(({ eventIds }) => eventIds),
      ),
    )
    .orderBy(asc(events.createdAt), asc(events.id));
  return ({ eventIds }) => {
    const earliest = rows.find(({ eventId }) => eventIds.includes(eventId));
    const { stored, game } = present(earliest, `stored event among ${eventIds.join(', ')}`);
    return stored === null
      ? null
      : {
          ...stored,
          referenceInstantAt: instantOf(stored.referenceInstantAt),
          measuredGame:
            game === null
              ? null
              : {
                  gameId: game.gameId,
                  scheduledStartAt: toEpochMs(game.scheduledStartAt.getTime()),
                },
        };
  };
}
