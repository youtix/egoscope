// What a decision of the owner on a detected event changes for its case (SUI-17): the case as
// the next recalculation writes it and the game it points to, read once before the change and
// once after, and the comparison of the two readings, which says what the tracking records.
// Internal to the module: the dismissal, the reinstatement, their preview and the corrections
// of an event call it.
import 'server-only';

import { eq } from 'drizzle-orm';

import { events } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { ok } from '@/lib/result';
import { recalculatedCasesOf } from '@/lib/sensitivity';
import { toEpochMs } from '@/lib/time';

import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  RecalculatedCase,
  RecalculatedCasesQuery,
  RecalculatedCasesRefusal,
} from '@/lib/sensitivity';
import type { EpochMs } from '@/lib/time';

/** One event of a player, and the dismissals and reinstatements to assume before the read. */
type CaseReadingQuery = Omit<RecalculatedCasesQuery, 'eventIds'> & Readonly<{ eventId: number }>;

/** A game that a case points to, with its scheduled start. */
type PointedGame = NonNullable<RecalculatedCase['measuredGame']>;

/**
 * The case of an event at one moment of a decision: what the next recalculation writes for
 * it, null when the event has no case, and the game that it points to, its measured game or
 * else its expected game, null when it points to none (CL-SUI-19).
 */
export type CaseReading = Readonly<{
  recalculated: RecalculatedCase | null;
  pointedGame: PointedGame | null;
}>;

/**
 * The effect of a decision on a case (SUI-17, CL-SUI-10), as a `DecisionInput` of `tracking`
 * takes it: the case leaves the counts, enters them, or changes its measured game, with the
 * scheduled start of the game replaced, null when the case pointed to none (CL-SUI-19).
 */
export type DecisionEffect =
  | Readonly<{ effect: 'exit' | 'entry' }>
  | Readonly<{ effect: 'measured_game_change'; replacedGameStartAt: EpochMs | null }>;

/** The reference instant that the event `eventId` stores, null for an event dated to the day. */
async function storedReferenceInstantOf(tx: Transaction, eventId: number): Promise<EpochMs | null> {
  const [event] = await tx
    .select({ referenceAt: events.referenceAt })
    .from(events)
    .where(eq(events.id, eventId));
  const referenceAt = event?.referenceAt ?? null;
  return referenceAt === null ? null : toEpochMs(referenceAt.getTime());
}

/**
 * The game that the case of the event `eventId` points to: its measured game, or else the
 * expected game after its reference instant, the one that the event stores when the case has
 * none, as for a type known in advance (CL-SUI-12, CL-SUI-19).
 */
async function pointedGameOf(
  tx: Transaction,
  { playerId, eventId }: CaseReadingQuery,
  { measuredGame, referenceInstantAt }: RecalculatedCase,
): Promise<PointedGame | null> {
  if (measuredGame !== null) {
    return measuredGame;
  }
  const after = referenceInstantAt ?? (await storedReferenceInstantOf(tx, eventId));
  const expected = after === null ? null : await expectedGame(tx, playerId, after);
  return expected === null
    ? null
    : { gameId: expected.game.id, scheduledStartAt: toEpochMs(expected.game.scheduledStartAt) };
}

/**
 * Reads, in the caller's transaction `tx`, the case of the event `query.eventId` of the player
 * `query.playerId` as the next recalculation writes it, with the dismissals and
 * reinstatements of `query.assumedDismissals` in place of the stored ones, and the game that
 * the case points to (SUI-17, CL-SUI-12, CL-SUI-19, CL-DET-09). Both are null when the event
 * has no case, such as another player's event. Refused, as `recalculatedCasesOf` refuses, when
 * the player is not followed or the statistics source is not configured.
 *
 * A caller compares two readings with `decisionEffectOf`, one before its write and one after,
 * or one of the stored data and one of an assumption. It never compares a reading with the
 * stored case, which a pending recalculation can leave stale.
 *
 * It writes nothing and locks nothing. A caller that will write has already taken the
 * player's row with `lockPlayer(tx, playerId, 'no key update')` of `@/lib/players`, before any
 * other lock and before its first reading: without it, two dismissals of the last two events
 * of one case, made at once, would each see the other event not dismissed.
 */
export async function caseReadingOf(
  tx: Transaction,
  query: CaseReadingQuery,
): Promise<Result<CaseReading, RecalculatedCasesRefusal>> {
  const { eventId, ...ofPlayer } = query;
  const answers = await recalculatedCasesOf(tx, { ...ofPlayer, eventIds: [eventId] });
  if (!answers.ok) {
    return answers;
  }
  const recalculated = answers.value.get(eventId) ?? null;
  const pointedGame = recalculated === null ? null : await pointedGameOf(tx, query, recalculated);
  return ok({ recalculated, pointedGame });
}

/** The case of a reading when it is in the counts, null when it is out of them or absent. */
function countedCaseOf({ recalculated }: CaseReading): RecalculatedCase | null {
  return recalculated?.counting === 'counted' ? recalculated : null;
}

/**
 * The effect of a decision that leaves a case in the counts on the same game: an exit or an
 * entry when it stops or starts being measured (CL-DET-09), and an entry when the lifted
 * dating mark releases a case that still awaits its game (SEN-45).
 */
function statusEffectOf(before: RecalculatedCase, after: RecalculatedCase): DecisionEffect | null {
  const isMeasured = after.status === 'measured';
  if ((before.status === 'measured') !== isMeasured) {
    return { effect: isMeasured ? 'entry' : 'exit' };
  }
  const isReleased =
    before.statusReason === 'dating_to_verify' &&
    after.status === 'awaiting_game' &&
    after.statusReason !== 'dating_to_verify';
  return isReleased ? { effect: 'entry' } : null;
}

/**
 * The effect of a decision on a case, from its reading `before` the change and its reading
 * `after` it, null when there is nothing to record (SUI-17, CL-DET-09, CL-SUI-10, CL-SUI-19).
 * A case is in the counts when it is `counted`: a kept case, a case measured apart and an
 * absent one are out. In this order:
 *
 * 1. A case that leaves the counts is an `exit`, one that enters them an `entry`, whatever its
 *    status, and one that is out of them on both sides changes nothing.
 * 2. A case that stays in them and points to another game, or to a game on one side alone, is
 *    a `measured_game_change` with the start of the game of `before`, even when its status
 *    changes too: an exit or an entry is judged against the new game alone, so the start of
 *    the replaced game would be lost. The same game with another start is no change.
 * 3. On the same game, a case that stops being measured is an `exit`; one that becomes
 *    measured, or that a lifted dating mark releases while it still awaits its game, is an
 *    `entry`. A mark lifted onto a case that is at once excluded or not measurable gives null:
 *    such a case never enters the figures.
 *
 * Limit: a case that awaits its statistics before and after gives null even when the change
 * will decide whether it is excluded, since CL-DET-09 judges the status alone.
 *
 * The effect does not depend on the clock: it is the same before tip-off as after it, since
 * the position of a decision is derived on each read (CL-DET-15) and `recordDecision` of
 * `tracking` records the effect whatever its position. The case that the decision goes to is
 * the caller's to take, `before.recalculated.caseId`; nothing is recorded when it is null.
 */
export function decisionEffectOf(before: CaseReading, after: CaseReading): DecisionEffect | null {
  const countedBefore = countedCaseOf(before);
  const countedAfter = countedCaseOf(after);
  if (countedBefore === null) {
    return countedAfter === null ? null : { effect: 'entry' };
  }
  if (countedAfter === null) {
    return { effect: 'exit' };
  }
  const replaced = before.pointedGame;
  if (replaced?.gameId !== after.pointedGame?.gameId) {
    return {
      effect: 'measured_game_change',
      replacedGameStartAt: replaced?.scheduledStartAt ?? null,
    };
  }
  return statusEffectOf(countedBefore, countedAfter);
}
