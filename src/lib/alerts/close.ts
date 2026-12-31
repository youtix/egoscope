// The closure of an alert sheet (ALE-26, ALE-27, CL-ALE-04, CL-ALE-06, CL-ALE-12): once
// every non-dismissed event's case has left awaiting its game, each such event gets its
// outcome, which stores the values it shows of its event's current case only as the base
// of the next comparison (outcome-changes.ts), the outcome the sheet shows for a case
// keeps the profile after that case, frozen, and the late mark is judged against the
// measured game. No row here names a case: an outcome follows its sheet event and reads
// the case live.
import 'server-only';

import { eq } from 'drizzle-orm';

import {
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  cases,
  events,
  games,
  trackedCases,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { getProfile } from '@/lib/sensitivity';
import { sheetState } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { recomputeLateMark } from './late-mark';
import { LIVE_VALUES, shownValuesOf } from './outcome-changes';
import { oncePerCase } from './sheet-values';

import type { Closure } from './late-mark';
import type { Writer } from './outcome-changes';
import type { AlertSheetRow, NewAlertSheetUpdateRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { ProfileDetail } from '@/lib/sensitivity';

/** One event of a sheet as its closure reads it. */
type ClosingEvent = Readonly<{
  sheetEventId: number;
  sectionKind: (typeof alertSheetSections.$inferSelect)['kind'];
  outcomeId: number | null;
  eventId: number;
  caseId: number | null;
  playerId: string;
  eventTypeId: string;
  detectedStatus: (typeof events.$inferSelect)['detectedStatus'];
  caseStatus: (typeof cases.$inferSelect)['status'] | null;
  measuredGameStartAt: Date | null;
  isDismissed: boolean;
}> &
  ReturnType<typeof shownValuesOf>;

/**
 * The events of a sheet as its closure reads them (ALE-26, ALE-27): each sheet event with
 * the kind of its section, its event, whether it is dismissed, its current case's status
 * and the scheduled start of that case's measured game, the live values its outcome would
 * show, and the outcome it already has, null without one.
 */
export async function closingEventsOf(
  tx: Transaction,
  sheetId: number,
): Promise<readonly ClosingEvent[]> {
  const rows = await tx
    .select({
      sheetEventId: alertSheetEvents.id,
      sectionKind: alertSheetSections.kind,
      outcomeId: alertSheetOutcomes.id,
      eventId: events.id,
      caseId: events.caseId,
      playerId: events.playerId,
      eventTypeId: events.eventTypeId,
      detectedStatus: events.detectedStatus,
      caseStatus: cases.status,
      measuredGameStartAt: games.scheduledStartAt,
      ...LIVE_VALUES,
    })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(alertSheetOutcomes, eq(alertSheetOutcomes.alertSheetEventId, alertSheetEvents.id))
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(trackedCases, eq(trackedCases.caseId, events.caseId))
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(eq(alertSheetSections.alertSheetId, sheetId));
  return rows.map((row) => ({ ...row, isDismissed: row.detectedStatus === 'dismissed' }));
}

/** The profile after the case, copied as the profiles give it in their default view (ALE-27, CL-ALE-12). */
function profileSnapshotOf(outcomeId: number, profile: ProfileDetail) {
  const { values } = profile;
  return {
    alertSheetOutcomeId: outcomeId,
    kind: 'profile',
    meanGap: values.gaps.meanGap,
    rangeLow: values.gaps.rangeLow,
    rangeHigh: values.gaps.rangeHigh,
    validCount: values.tally.validCount,
    historicalCount: values.tally.historicalValidCount,
    trackedCount: values.tally.trackedValidCount,
    excludedCount: values.tally.excludedCount,
    verdictLevel: values.verdict.level,
    verdictDirection: values.verdict.direction,
    profileConfidence: values.profileConfidence,
    fragile: values.isFragile,
    validCaseThreshold: values.validCaseThreshold,
    computedAt: new Date(values.computedAt),
    detail: {
      confidenceStepDownReasons: values.confidenceStepDownReasons,
      earlierVersionCaseCount: profile.earlierVersionCaseCount,
      notices: profile.notices,
      warnings: profile.warnings,
      excludedReasons: values.reasons.excluded,
    },
  } as const;
}

/**
 * Records the outcome of each non-dismissed event that has none yet (ALE-27, CL-ALE-12):
 * the values it shows of its current case, then, for the outcome the sheet shows for each
 * case, the profile after that case and the entry that records it, naming its event. An
 * outcome recorded at an earlier closure, which a sheet canceled then reopened keeps
 * (CL-ALE-06, CL-ALE-14), stays as it is, its profile after the case frozen: it gets no
 * second row, snapshot or entry.
 */
async function recordOutcomes(
  { tx, sheet, at }: Closure,
  live: readonly ClosingEvent[],
): Promise<readonly NewAlertSheetUpdateRow[]> {
  const outcomeOf = (row: ClosingEvent) => ({
    alertSheetEventId: row.sheetEventId,
    recordedAt: at,
    ...shownValuesOf(row),
  });
  const missing = live.filter((row) => row.outcomeId === null);
  const shown = oncePerCase(live).filter((row) => missing.includes(row));
  const others = missing.filter((row) => !shown.includes(row));
  if (others.length > 0) {
    await tx.insert(alertSheetOutcomes).values(others.map((row) => outcomeOf(row)));
  }
  const entries: NewAlertSheetUpdateRow[] = [];
  for (const row of shown) {
    const written = await tx
      .insert(alertSheetOutcomes)
      .values(outcomeOf(row))
      .returning({ id: alertSheetOutcomes.id });
    const profile = await getProfile(tx, { playerId: row.playerId, eventTypeId: row.eventTypeId });
    if (profile !== null) {
      await tx
        .insert(alertSheetSnapshots)
        .values(written.map(({ id }) => profileSnapshotOf(id, profile)));
    }
    entries.push({
      alertSheetId: sheet.id,
      occurredAt: at,
      kind: 'outcome_recorded',
      playerEventId: row.eventId,
    });
  }
  return entries;
}

/** Writes the closure of the sheet with the outcomes of its non-dismissed events, then its entries. */
async function writeClosure(closure: Closure, live: readonly ClosingEvent[]): Promise<void> {
  const { tx, sheet, at } = closure;
  const recorded = await recordOutcomes(closure, live);
  const lateMark = await recomputeLateMark(closure, live);
  await tx
    .update(alertSheets)
    .set({ status: 'closed', isLate: lateMark.isLate })
    .where(eq(alertSheets.id, sheet.id));
  await tx.insert(alertSheetUpdates).values([
    ...recorded,
    {
      alertSheetId: sheet.id,
      occurredAt: at,
      kind: 'status_changed',
      detail: { from: 'open', to: 'closed' },
    },
    ...lateMark.entries,
  ]);
}

/**
 * Closes the open sheet `sheetId` once every non-dismissed event's case is measured,
 * excluded or not measurable (ALE-26, ALE-27, CL-ALE-04, CL-ALE-12), in one transaction:
 * the outcome of each non-dismissed event that has none yet, storing the gap, the baseline
 * and the category its event's current case shows; for the outcome the sheet shows for
 * each case, that of the earliest-recorded of the events sharing it, the profile after the
 * case in its default view, frozen, and the `outcome_recorded` entry naming its event; the
 * `status_changed` entry; and the late mark recomputed against the measured game, with
 * the `late_sheet` caveat that follows it, unless the initial section has no event that is
 * not dismissed, where the mark keeps its value and the closure writes no entry and no
 * caveat for it (ALE-24, CL-ALE-04, CL-ALE-07). An outcome recorded at an earlier closure
 * of a sheet canceled then reopened stays as it is. The profile after the case (ALE-27,
 * "after the case is integrated") is the profile as stored at the call, never recalculated here:
 * a caller closes a sheet only after the recalculation that counted the case. A sheet
 * with a case still awaiting its game, an event without a case included, stays open, and
 * a closed or canceled sheet is left as it is (CL-ALE-06), so a second call changes
 * nothing. The sheet's row is locked first, so that a concurrent closure or another writer
 * of the sheet waits for this one, then finds it closed. Emits no outbox fact. Gives the
 * sheet's status after the call.
 */
export async function close(
  db: Writer,
  sheetId: number,
): Promise<Result<AlertSheetRow['status'], 'sheet_not_found'>> {
  return db.transaction(async (tx) => {
    const [sheet] = await tx
      .select()
      .from(alertSheets)
      .where(eq(alertSheets.id, sheetId))
      .for('update');
    if (sheet === undefined) {
      return err('sheet_not_found');
    }
    if (sheet.status !== 'open') {
      return ok(sheet.status);
    }
    const sheetEvents = await closingEventsOf(tx, sheetId);
    const state = sheetState({
      events: sheetEvents.map((row) => ({
        isDismissed: row.isDismissed,
        caseStatus: row.caseStatus ?? 'awaiting_game',
      })),
      previous: { status: 'open' },
      change: null,
    });
    if (state.status !== 'closed') {
      return ok(sheet.status);
    }
    const live = sheetEvents.filter((row) => !row.isDismissed);
    await writeClosure({ tx, sheet, at: new Date(now()) }, live);
    return ok(state.status);
  });
}
