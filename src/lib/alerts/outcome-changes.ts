// The later changes of the outcomes of the alert sheets (ALE-27, CL-ALE-12): at the end of
// each game-tracking run, every outcome is compared with its event's current case, each
// changed field logged with the value it showed before, then stored anew, one transaction
// per sheet under the locks of outcome-locks.ts. The stored values are only the base of that
// comparison: the sheet always shows the live ones. They sit apart from close.ts, which
// records the first stored values, to keep each file within the size limits.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import {
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  cases,
  events,
  trackedCases,
} from '@/lib/db';
import { now } from '@/lib/time';

import { lockSheet } from './outcome-locks';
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

/**
 * Every outcome with its sheet, the sheet's player, its event, its stored values and the live
 * values of its event's current case, in no order: a query that its caller runs or narrows.
 */
function selectOutcomes(db: Writer) {
  return db
    .select({
      outcome: alertSheetOutcomes,
      sheetId: alertSheets.id,
      playerId: alertSheets.playerId,
      eventId: events.id,
      caseId: events.caseId,
      ...LIVE_VALUES,
    })
    .from(alertSheetOutcomes)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(alertSheets, eq(alertSheets.id, alertSheetSections.alertSheetId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(trackedCases, eq(trackedCases.caseId, events.caseId));
}

/** The fields whose stored and live values differ on the outcome, in the order they are logged. */
function changedFieldsOf(row: Awaited<ReturnType<typeof selectOutcomes>>[number]) {
  return LOGGED_FIELDS.filter((field) => field.differs(row.outcome, row));
}

/** The sheets with an outcome whose values differ, each once with its player, in ascending identifier, read without a lock. */
async function changedSheets(db: Database) {
  const outcomes = await selectOutcomes(db);
  const players = new Map(
    outcomes
      .filter((outcome) => changedFieldsOf(outcome).length > 0)
      .map(({ sheetId, playerId }) => [sheetId, playerId]),
  );
  return [...players]
    .map(([sheetId, playerId]) => ({ sheetId, playerId }))
    .toSorted((first, second) => first.sheetId - second.sheetId);
}

/**
 * Reads the outcomes of the sheet again, all of them since the one it shows for a case is
 * chosen among them, locked in ascending identifier, then stores those that still differ and
 * logs their changes at `at`. The caller holds the rows of the sheet and of its player.
 */
async function storeOutcomesOf(tx: Transaction, sheetId: number, at: Date): Promise<void> {
  const outcomes = await selectOutcomes(tx)
    .where(eq(alertSheets.id, sheetId))
    .orderBy(asc(alertSheetOutcomes.id))
    .for('update', { of: alertSheetOutcomes });
  const shown = new Set(oncePerCase(outcomes).map(({ outcome }) => outcome.id));
  const entries: NewAlertSheetUpdateRow[] = [];
  for (const row of outcomes) {
    const changed = changedFieldsOf(row);
    if (changed.length === 0) {
      continue;
    }
    if (shown.has(row.outcome.id)) {
      entries.push(
        ...changed.map(({ field, previous }) => ({
          alertSheetId: sheetId,
          occurredAt: at,
          kind: 'outcome_value_changed' as const,
          playerEventId: row.eventId,
          detail: { field, previous: previous(row.outcome) },
        })),
      );
    }
    await tx
      .update(alertSheetOutcomes)
      .set(shownValuesOf(row))
      .where(eq(alertSheetOutcomes.id, row.outcome.id));
  }
  if (entries.length > 0) {
    await tx.insert(alertSheetUpdates).values(entries);
  }
}

/**
 * Logs every change of an outcome's values since the last run and stores the live ones
 * (ALE-27, CL-ALE-12); `game-tracking` calls it at the end of each run, and it is the only
 * operation that updates an outcome. Each outcome's stored gap, baseline and category are
 * compared exactly, never rounded, with those of its event's current case, whatever made
 * them change: the gap differs when its value or its status does, the baseline when its
 * mean, deviation or status does, the category when it does, to or from none included. Each
 * field that differs gives one `outcome_value_changed` entry naming the sheet event, whose
 * `previous` is the stored value, written only on the outcome the sheet shows for its case,
 * so that a case several outcomes of one sheet share is logged once; then every outcome
 * stores the live values, whatever the status of its sheet. The profile after the case is
 * never touched.
 *
 * Each sheet with a change is stored in a transaction of its own, in ascending identifier,
 * which locks the sheet's player, the sheet, then its outcomes, and compares them again under
 * these locks, so that a player's rows are held for their own sheet alone; a run without a
 * change opens none. Every entry of a run has the same instant. A failure on one sheet ends
 * the call: the sheets before it keep their changes, and the next run, which compares again,
 * does the rest. The caller passes its connection, never its own transaction, which would
 * hold the rows of every player until it ends.
 */
export async function recordOutcomeChange(db: Database): Promise<void> {
  const sheets = await changedSheets(db);
  const at = new Date(now());
  for (const sheet of sheets) {
    await db.transaction(async (tx) => {
      await lockSheet(tx, sheet);
      await storeOutcomesOf(tx, sheet.sheetId, at);
    });
  }
}
