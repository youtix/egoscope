// The owner's decisions on a tracked case (module map, section 2.5): each decision that makes a
// tracked case leave the counts, enter them or change its measured game, recorded with its
// effect whatever its position, which is derived on read (SUI-17, CL-SUI-10, CL-DET-15).
import { and, eq, isNotNull, sql } from 'drizzle-orm';

import { events, trackedCaseDecisions, trackedCases } from '@/lib/db';
import { err, ok } from '@/lib/result';

import type { TrackedCaseDecisionRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** The glossary's `PostTipOffDecisionKind` (SUI-17). */
export type PostTipOffDecisionKind = TrackedCaseDecisionRow['kind'];

/** The decisions on a whole case, which name no event (SEN-17). */
type CaseDecisionKind = 'case_excluded' | 'case_reinstated';

/**
 * An owner decision on a tracked case (SUI-17, CL-SUI-10, CL-SUI-19): its kind, with the
 * event it names, which a decision on the whole case does not; its effect, with, for a
 * measured-game change, the last known scheduled start of the game it replaces, the measured
 * game or else the expected game, read before the change moves it, null when the case pointed
 * to no game; and its instant.
 */
export type DecisionInput = Readonly<{ decidedAt: EpochMs }> &
  (
    | Readonly<{ kind: CaseDecisionKind; eventId: null }>
    | Readonly<{ kind: Exclude<PostTipOffDecisionKind, CaseDecisionKind>; eventId: number }>
  ) &
  (
    | Readonly<{ effect: 'exit' | 'entry' }>
    | Readonly<{ effect: 'measured_game_change'; replacedGameStartAt: EpochMs | null }>
  );

/** Why a decision is not recorded: the case has no tracked case, or it is calendar-derived and cannot take it (CL-SUI-14). */
export type DecisionRecordRefusal =
  Readonly<{ kind: 'not_tracked' }> | Readonly<{ kind: 'calendar_derived_case' }>;

// The decisions that a calendar-derived case cannot take: it is not dismissed, and its
// player, type and date are not corrected (CL-SUI-14, ADR 0015).
const NOT_FOR_CALENDAR_CASES: ReadonlySet<PostTipOffDecisionKind> = new Set([
  'event_dismissed',
  'reference_date_corrected',
  'player_corrected',
  'type_corrected',
]);

/** Whether case `caseId` holds a calendar-derived event, which makes it a calendar-derived case (CL-SUI-14). */
async function isCalendarDerived(tx: Transaction, caseId: number): Promise<boolean> {
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, caseId), isNotNull(events.derivedGameId)));
  return rows.length > 0;
}

/** Whether the same decision, same kind, effect, event and instant, is stored on the tracked case (coordinator decision A-4). */
async function isRecorded(
  tx: Transaction,
  trackedCaseId: number,
  decision: DecisionInput,
): Promise<boolean> {
  const decided = trackedCaseDecisions;
  const sameEvent = sql`${decided.playerEventId} IS NOT DISTINCT FROM ${decision.eventId}`;
  const decidedAt = new Date(decision.decidedAt);
  const rows = await tx
    .select({ id: decided.id })
    .from(decided)
    .where(
      and(
        eq(decided.trackedCaseId, trackedCaseId),
        eq(decided.kind, decision.kind),
        eq(decided.effect, decision.effect),
        sameEvent,
        eq(decided.decidedAt, decidedAt),
      ),
    );
  return rows.length > 0;
}

/**
 * The start a decision keeps of the game it replaced: a measured-game change's, none for the
 * other effects, even when the object carries one.
 */
function replacedGameStart(decision: DecisionInput): Date | null {
  const start = decision.effect === 'measured_game_change' ? decision.replacedGameStartAt : null;
  return start === null ? null : new Date(start);
}

/**
 * Records, in the caller's transaction, an owner decision on case `caseId` that made its
 * tracked case leave the counts, enter them or change its measured game (SUI-17, H-SUI-07,
 * CL-SUI-10, CL-SUI-19): a dismissal or reinstatement of an event, a manual exclusion or
 * reinstatement of the case, a context, reference-date, player or type correction, or the
 * lift of the dating mark, with its effect, whatever its position, since the post-tip-off
 * position is derived on read (CL-DET-15). Its event may be a historical event of the case
 * (a context correction). The same decision recorded twice is stored once. A calendar-derived
 * case refuses a dismissal and a player, type or date correction (CL-SUI-14); a change of a
 * calculation parameter is no decision and has no kind here (CL-SUI-04).
 */
export async function recordDecision(
  tx: Transaction,
  caseId: number,
  decision: DecisionInput,
): Promise<Result<undefined, DecisionRecordRefusal>> {
  const [tracked] = await tx
    .select({ id: trackedCases.id })
    .from(trackedCases)
    .where(eq(trackedCases.caseId, caseId));
  if (tracked === undefined) {
    return err({ kind: 'not_tracked' });
  }
  if (NOT_FOR_CALENDAR_CASES.has(decision.kind) && (await isCalendarDerived(tx, caseId))) {
    return err({ kind: 'calendar_derived_case' });
  }
  if (!(await isRecorded(tx, tracked.id, decision))) {
    await tx.insert(trackedCaseDecisions).values({
      trackedCaseId: tracked.id,
      kind: decision.kind,
      effect: decision.effect,
      playerEventId: decision.eventId,
      decidedAt: new Date(decision.decidedAt),
      replacedGameStartAt: replacedGameStart(decision),
    });
  }
  return ok(undefined);
}
