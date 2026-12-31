// The owner's corrections of events (IMP-32, ADR 0015): the checks of historical-checks.ts,
// the writes through `events`, the recalculation through `sensitivity`, the link check of
// the corrected links, and the journal entry of each. Deletions are in historical-delete.ts.
import 'server-only';

import { applyCorrection, getEvent } from '@/lib/events';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { lockPlayerOfEvent } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';
import { now } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import { checkedCorrection } from './historical-checks';

import type { FailedChecks, HistoricalCorrection } from './historical-checks';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type {
  Corrected,
  CorrectedField,
  CorrectionRefusal,
  EventCorrection,
  PlayerEvent,
} from '@/lib/events';
import type { Result } from '@/lib/result';

/**
 * Why a correction is refused: by `events.applyCorrection`, by the import's checks, or for
 * a detected event, which `detection` corrects (Lot 2).
 */
export type HistoricalCorrectionRefusal =
  CorrectionRefusal | FailedChecks | Readonly<{ kind: 'detected_event' }>;

type Planned = Result<EventCorrection, HistoricalCorrectionRefusal>;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
const DETECTED_EVENT: HistoricalCorrectionRefusal = { kind: 'detected_event' };
const CAUSE = 'event_corrected_or_removed';
const LINK_CHECK_TASK = 'link-check';

// What a calendar-derived event keeps, its context alone being correctable (ADR 0015, CL-IHM-21).
const CALENDAR_FIXED = [
  ['playerId', 'player'],
  ['eventTypeId', 'event_type'],
  ['publicDate', 'reference_date'],
  ['description', 'description'],
  ['sources', 'sources'],
  ['addedSource', 'sources'],
  ['researchConfidence', 'research_confidence'],
  ['unverifiedNote', 'unverified_note'],
] as const satisfies readonly (readonly [keyof HistoricalCorrection, CorrectedField])[];

/**
 * The correction of a calendar-derived event: its two context indications alone, any
 * other field refused before its value is read (ADR 0015, CL-IHM-21, CL-DSN-20).
 */
function calendarCorrection(correction: HistoricalCorrection): Planned {
  const fields = CALENDAR_FIXED.filter(([key]) => correction[key] !== undefined).map(
    ([, field]) => field,
  );
  if (fields.length > 0) {
    return err({ kind: 'not_correctable', fields });
  }
  const { expectedVersion, injuryReturn, gameStakes } = correction;
  return ok({
    expectedVersion,
    ...(injuryReturn !== undefined && { injuryReturn }),
    ...(gameStakes !== undefined && { gameStakes }),
  });
}

/**
 * The correction that `events` applies to the historical or calendar-derived `event`, or
 * why it is refused: a detected event is refused before its version is judged.
 */
async function plannedCorrection(
  tx: Transaction,
  event: PlayerEvent,
  correction: HistoricalCorrection,
): Promise<Planned> {
  return event.origin === 'historical'
    ? checkedCorrection(tx, event, correction)
    : calendarCorrection(correction);
}

/** Requests the recalculation of the player's profiles of the types a change touched (SEN-34, CL-SEN-17). */
export async function recalculate(
  tx: Transaction,
  playerId: string,
  eventTypeIds: readonly string[],
): Promise<void> {
  const scope = { kind: 'event_or_case_change', playerIds: [playerId], eventTypeIds } as const;
  await requestRecalculation(tx, scope, CAUSE);
}

/**
 * What follows a saved correction of `before`: its journal entry, the wake of the link
 * check when its sources changed (CL-IMP-25), and the recalculation of its old and new
 * types, which classifies its precedence again before any calculation (CL-IMP-17). The
 * recalculation's wake at the same instant then writes nothing: one tick serves both.
 */
async function followCorrection(
  tx: Transaction,
  before: PlayerEvent,
  corrected: Corrected,
): Promise<void> {
  await record(tx, {
    messageKey: 'historical_event_corrected',
    playerEventId: before.playerEventId,
  });
  if (corrected.changed.includes('sources') && (await getParam(tx, 'imports.linkCheckEnabled'))) {
    await wakeAt(now(), LINK_CHECK_TASK);
  }
  const types = new Set([before.eventTypeId, corrected.event.eventTypeId]);
  await recalculate(tx, before.playerId, [...types]);
}

/**
 * Corrects event `eventId` in the caller's transaction `tx`, if its version is still the
 * one the screen showed (CL-IHM-18). It judges, in this order, an event gone (CL-IHM-19), a
 * detected event, a stale version, then the fields and the import's checks, so that a stale
 * correction is refused as changed elsewhere whatever it sends (CL-IHM-18), the fields that
 * a calendar-derived event may not change included. A historical event takes a validated
 * type, a public date and time, a description, sources (at least one), its context, its
 * research confidence and its unverified note. The import's checks of IMP-11 to IMP-14 run against
 * the player's NBA career up to the day of the correction, read causally by the
 * coordinator decision of 2 December on IMP-32: a correction that itself makes the import
 * refuse or ignore the event, or drop one of its sources, is refused with the import's
 * codes (IMP-32, CL-IMP-31), every problem of a value that it changes counting, while a
 * problem that the stored event already has on a value that it leaves as it is, such as a
 * type withdrawn since the import, does not; a field given with its stored value is no
 * change, and is not checked again as a new value would be. A typed time,
 * 00:00 included, is read in its zone, the owner's by default. A calendar-derived event
 * takes its two context indications alone (ADR 0015, CL-IHM-21); a detected event is
 * `detection`'s. `events.applyCorrection` writes the change, traced with its date and
 * fields and never an old value of a historical event, and clears the check of a
 * corrected link (CL-IMP-25). A change is journaled, recalculates the player's profiles of
 * its types, and wakes the link check when its sources changed and the check is on (IMP-17).
 * It locks the player's row before the event's, and judges the event that it then holds.
 */
export async function correctHistorical(
  tx: Transaction,
  eventId: number,
  correction: HistoricalCorrection,
): Promise<Result<Corrected, HistoricalCorrectionRefusal>> {
  await lockPlayerOfEvent(tx, eventId);
  const event = await getEvent(tx, eventId);
  if (event === null) {
    return err(NO_LONGER_EXISTS);
  }
  if (event.origin === 'detected') {
    return err(DETECTED_EVENT);
  }
  if (event.rowVersion !== correction.expectedVersion) {
    // `applyCorrection` refuses a stale version before it reads any change (CL-IHM-18).
    return applyCorrection(tx, eventId, { expectedVersion: correction.expectedVersion });
  }
  const planned = await plannedCorrection(tx, event, correction);
  if (!planned.ok) {
    return planned;
  }
  const corrected = await applyCorrection(tx, eventId, planned.value);
  if (corrected.ok && corrected.value.changed.length > 0) {
    await followCorrection(tx, event, corrected.value);
  }
  return corrected;
}
