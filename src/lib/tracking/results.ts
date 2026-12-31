// What tracking does after each statistics run (module map, section 2.5; SUI-13 to SUI-21,
// SEN-35, CL-SUI-09, C-48): the recalculation that precedes it has measured the cases and
// stored the profiles, so each tracked case's stored category and results are compared with
// its core case as it now stands. A case whose category or gap changed gets its new category
// and an entry of its history; a case that left awaiting its game, or measured while its
// baseline builds, gets its result, with the fact that notifications reads for its first
// result only, and none at all for a case that announces no result (CL-SUI-17); then, once
// it left awaiting its game, the alert sheets of its events are closed, dismissed events
// included, which read the profile as the recalculation stored it (CL-SUI-22). Nothing is
// computed again here and no recalculation is requested.

import { eq } from 'drizzle-orm';

import { caseCategoryChanges, trackedCases, trackedGameResults } from '@/lib/db';
import { emit } from '@/lib/outbox';
import { getProfile, paramsInForce } from '@/lib/sensitivity';
import { now } from '@/lib/time';

import { resultContent } from './result-content';
import { closeSheetsOfCase } from './result-sheets';
import { dueCases } from './result-states';
import { required } from './stored-values';

import type { DueCase } from './result-states';
import type { Database, Transaction } from '@/lib/db';
import type { EngineParams } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The run a call belongs to: the pass that the facts name, and when the call must stop. */
export type ResultsRun = Readonly<{ passId: string; endsAt: EpochMs }>;

/**
 * How a call ended and what it did: `more` when it stopped for its budget with cases left,
 * `done` otherwise; the category entries and the results that this call alone wrote.
 */
export type ResultsProgress = Readonly<{
  kind: 'more' | 'done';
  categoryChanges: number;
  results: number;
}>;

type Work = Readonly<{ categoryChanges: number; results: number }>;

/** What one call reads once and uses for every case. */
type Settings = Readonly<{ params: EngineParams; passId: string }>;

/** Records the case's category and the entry of its history, dated by its computation (SUI-21). */
async function recordCategory(tx: Transaction, due: DueCase): Promise<void> {
  const trackedCaseId = due.tracked.id;
  const { category } = due;
  await tx.update(trackedCases).set({ category }).where(eq(trackedCases.id, trackedCaseId));
  await tx.insert(caseCategoryChanges).values({
    trackedCaseId,
    changedAt: due.row.computedAt,
    category,
    normalizedGap: due.row.normalizedGap,
    gapStatus: due.row.gapStatus,
  });
}

/**
 * Closes the open sheets of the events of a case that left awaiting its game, dismissed
 * events included (ALE-26, ALE-27, CL-ALE-06, CL-SUI-22), once the default-view profile of
 * its player and type is stored, since each closure freezes it: until then they wait for the
 * run after the recalculation that stores it, as its result does. A sheet with a case still
 * awaiting its game stays open, and a sheet closed or canceled is left as it is.
 */
async function closeSheets(tx: Transaction, due: DueCase): Promise<void> {
  const { row } = due;
  if (!due.hasSheetsToClose) {
    return;
  }
  const profile = await getProfile(tx, { playerId: row.playerId, eventTypeId: row.eventTypeId });
  if (profile !== null) {
    await closeSheetsOfCase(tx, row.id);
  }
}

/**
 * Stores the result the case is due, if any, and for its first result the fact that
 * notifications reads, naming the pass, unless the case announces no result (SUI-19, SUI-20,
 * CL-SUI-09, CL-SUI-17, TEL-17). Gives the identifier of the result stored: none while the
 * profile is not stored.
 */
async function transmit(tx: Transaction, due: DueCase, settings: Settings): Promise<number | null> {
  const { result: kind, row, tracked, category, isCalendarType } = due;
  if (kind === null) {
    return null;
  }
  const source = { kind, row, tracked, category, isCalendarType, params: settings.params };
  const content = await resultContent(tx, source);
  if (content === null) {
    return null;
  }
  const [stored] = await tx
    .insert(trackedGameResults)
    .values({ trackedCaseId: tracked.id, kind, transmittedAt: new Date(now()), content })
    .returning({ id: trackedGameResults.id });
  const resultId = required(stored).id;
  if (!due.hasResult && tracked.announcesResult) {
    await emit(tx, { kind: 'tracked_result_ready', lot2SubjectId: resultId }, settings.passId);
  }
  return resultId;
}

/**
 * The category step, the result step, then the sheets step, of one case, in its own
 * transaction (CL-SUI-22).
 */
async function handleCase(db: Database, due: DueCase, settings: Settings): Promise<Work> {
  return db.transaction(async (tx) => {
    if (due.hasCategoryChange) {
      await recordCategory(tx, due);
    }
    const resultId = await transmit(tx, due, settings);
    await closeSheets(tx, due);
    return { categoryChanges: Number(due.hasCategoryChange), results: Number(resultId !== null) };
  });
}

/**
 * The tracking step after a statistics run (SUI-13 to SUI-21, SEN-35, CL-SUI-09, CL-DET-15,
 * C-48), run after the recalculation that measured the cases: each tracked case whose
 * category or gap no longer matches its core case gets its category and a history entry,
 * dated by the case's computation; each that left awaiting its game, or that awaits it with
 * its baseline building and its index measured, gets its final or indicative result, the
 * first one with the `tracked_result_ready` fact of the pass, unless the case announces no
 * result (CL-SUI-17); each that left awaiting its game
 * then gets the closure of the open sheets of its events, dismissed ones included. A case
 * with a measured game waits for the forecast that its start froze, a case whose events are
 * all dismissed gets no result, and a rerun finds nothing left (TRV-29). One transaction per
 * case, the budget checked before each.
 */
export async function runAfterStatsUpdate(db: Database, run: ResultsRun): Promise<ResultsProgress> {
  const settings = { params: await paramsInForce(db), passId: run.passId };
  let work: Work = { categoryChanges: 0, results: 0 };
  const cases = await dueCases(db, settings.params);
  for (const due of cases) {
    if (now() >= run.endsAt) {
      return { kind: 'more', ...work };
    }
    const done = await handleCase(db, due, settings);
    work = {
      categoryChanges: work.categoryChanges + done.categoryChanges,
      results: work.results + done.results,
    };
  }
  return { kind: 'done', ...work };
}
