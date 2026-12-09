// The later changes of the outcomes of the alert sheets (ALE-27, CL-ALE-12): at the end of
// each game-tracking run, every outcome is compared with its event's current case, each
// changed field logged with the value it showed before, then stored anew. The stored
// values are only the base of that comparison: the sheet always shows the live ones. They
// sit apart from close.ts, which records the first stored values, to keep each file within
// the size limits.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import {
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheetSections,
  alertSheetUpdates,
  cases,
  events,
  trackedCases,
} from '@/lib/db';
import { now } from '@/lib/time';

import { oncePerCase } from './sheet-values';

import type { AlertSheetOutcomeRow, NewAlertSheetUpdateRow } from './types';
import type { Database, Transaction } from '@/lib/db';

/** A connection or the caller's transaction, to write through. */
export type Writer = Database | Transaction;

/** The values an outcome shows of its event's current case, as its row stores them (CL-ALE-12). */
type ShownValues = Pick<
  AlertSheetOutcomeRow,
  | 'shownGap'
  | 'shownGapStatus'
  | 'shownBaselineMean'
  | 'shownBaselineDeviation'
  | 'shownBaselineStatus'
  | 'shownCategory'
>;

/**
 * The live values of an event's current case, to select under the names of the stored
 * ones (CL-ALE-12): its gap and baseline, and its tracked case's category, each null
 * without them.
 */
export const LIVE_VALUES = {
  shownGap: cases.normalizedGap,
  shownGapStatus: cases.gapStatus,
  shownBaselineMean: cases.baselineMean,
  shownBaselineDeviation: cases.baselineStandardDeviation,
  shownBaselineStatus: cases.baselineStatus,
  shownCategory: trackedCases.category,
} as const;

/** The values a row read with `LIVE_VALUES`, or a stored outcome, shows (CL-ALE-12). */
export const shownValuesOf = (row: ShownValues): ShownValues => ({
  shownGap: row.shownGap,
  shownGapStatus: row.shownGapStatus,
  shownBaselineMean: row.shownBaselineMean,
  shownBaselineDeviation: row.shownBaselineDeviation,
  shownBaselineStatus: row.shownBaselineStatus,
  shownCategory: row.shownCategory,
});

/** The fields that a change logs, each with the test of a change and the value it showed (CL-ALE-12). */
const LOGGED_FIELDS = [
  {
    field: 'gap',
    differs: (stored: ShownValues, live: ShownValues) =>
      stored.shownGap !== live.shownGap || stored.shownGapStatus !== live.shownGapStatus,
    previous: ({ shownGap: value, shownGapStatus: status }: ShownValues) =>
      value === null || status === null ? null : { value, status },
  },
  {
    field: 'baseline',
    differs: (stored: ShownValues, live: ShownValues) =>
      stored.shownBaselineMean !== live.shownBaselineMean ||
      stored.shownBaselineDeviation !== live.shownBaselineDeviation ||
      stored.shownBaselineStatus !== live.shownBaselineStatus,
    previous: (stored: ShownValues) => ({
      mean: stored.shownBaselineMean,
      deviation: stored.shownBaselineDeviation,
      status: stored.shownBaselineStatus,
    }),
  },
  {
    field: 'category',
    differs: (stored: ShownValues, live: ShownValues) =>
      stored.shownCategory !== live.shownCategory,
    previous: (stored: ShownValues) => stored.shownCategory,
  },
] as const;

/** Every outcome with its sheet, its event, its stored values and the live values of its event's current case. */
async function outcomeValuesOf(tx: Transaction) {
  const rows = await tx
    .select({
      outcome: alertSheetOutcomes,
      sheetId: alertSheetSections.alertSheetId,
      eventId: events.id,
      caseId: events.caseId,
      ...LIVE_VALUES,
    })
    .from(alertSheetOutcomes)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(trackedCases, eq(trackedCases.caseId, events.caseId))
    .orderBy(asc(alertSheetSections.alertSheetId), asc(events.id));
  return rows.map((row) => ({
    id: row.outcome.id,
    sheetId: row.sheetId,
    eventId: row.eventId,
    caseId: row.caseId,
    stored: shownValuesOf(row.outcome),
    live: shownValuesOf(row),
  }));
}

/**
 * Logs every change of an outcome's values since the last run and stores the live ones
 * (ALE-27, CL-ALE-12), in one transaction; `game-tracking` calls it at the end of each
 * run, and it is the only operation that updates an outcome. Each outcome's stored gap,
 * baseline and category are compared exactly, never rounded, with those of its event's
 * current case, whatever made them change: the gap differs when its value or its status
 * does, the baseline when its mean, deviation or status does, the category when it does,
 * to or from none included. Each field that differs gives one `outcome_value_changed`
 * entry naming the sheet event, whose `previous` is the stored value, written only on the
 * outcome the sheet shows for its case, so that a case several outcomes of one sheet
 * share is logged once; then every outcome stores the live values, whatever the status of
 * its sheet. The profile after the case is never touched.
 */
export async function recordOutcomeChange(db: Writer): Promise<void> {
  await db.transaction(async (tx) => {
    const outcomes = await outcomeValuesOf(tx);
    const shown = new Set(
      [...Map.groupBy(outcomes, (outcome) => outcome.sheetId).values()]
        .flatMap((ofSheet) => oncePerCase(ofSheet))
        .map((outcome) => outcome.id),
    );
    const at = new Date(now());
    const entries: NewAlertSheetUpdateRow[] = [];
    for (const outcome of outcomes) {
      const changed = LOGGED_FIELDS.filter((field) => field.differs(outcome.stored, outcome.live));
      if (changed.length === 0) {
        continue;
      }
      if (shown.has(outcome.id)) {
        entries.push(
          ...changed.map(({ field, previous }) => ({
            alertSheetId: outcome.sheetId,
            occurredAt: at,
            kind: 'outcome_value_changed' as const,
            playerEventId: outcome.eventId,
            detail: { field, previous: previous(outcome.stored) },
          })),
        );
      }
      await tx
        .update(alertSheetOutcomes)
        .set(outcome.live)
        .where(eq(alertSheetOutcomes.id, outcome.id));
    }
    if (entries.length > 0) {
      await tx.insert(alertSheetUpdates).values(entries);
    }
  });
}
