// What the step after a statistics run has to do for each tracked case (module map, section
// 2.5; SUI-15, SUI-19 to SUI-22, CL-SUI-04, CL-SUI-09, CL-DET-15): the recalculation that
// precedes it has measured the cases, so each tracked case's stored category, the gap of
// its latest category entry and its results are compared with its core case as it now
// stands. Nothing is written here.

import { and, desc, eq, exists, sql } from 'drizzle-orm';

import {
  caseCategoryChanges,
  cases,
  events,
  eventTypes,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import { caseCategory } from '@/lib/stats-engine';

import { LIVE_EVENT } from './result-content';
import { openSheetExists } from './result-sheets';
import { required } from './stored-values';

import type { TrackedCaseRow, TrackedGameResultRow } from './types';
import type { Database } from '@/lib/db';
import type { CaseRow } from '@/lib/sensitivity';
import type { CaseCategory, EngineParams } from '@/lib/stats-engine';

/**
 * A tracked case the step has work for: its rows, whether its type is calendar-derived and
 * whether it has a result; the category it has now and whether that, or its gap, calls for
 * an entry of its category history; the result it is due, null for none; whether it left
 * awaiting its game with an event, dismissed or not, on an open alert sheet.
 */
export type DueCase = Readonly<{
  tracked: TrackedCaseRow;
  row: CaseRow;
  isCalendarType: boolean;
  hasResult: boolean;
  category: CaseCategory | null;
  hasCategoryChange: boolean;
  result: TrackedGameResultRow['kind'] | null;
  hasSheetsToClose: boolean;
}>;

/** A tracked case as the step compares it with its core case. */
type CaseState = Readonly<{
  tracked: TrackedCaseRow;
  row: CaseRow;
  calendarDerivation: string | null;
  hasResult: boolean;
  hasFinalResult: boolean;
  hasLiveEvent: boolean;
  hasOpenSheet: boolean;
  lastGap: number | null;
  lastGapStatus: CaseRow['gapStatus'];
}>;

/** Whether the tracked case has a result of the kind given, or of any kind. */
function resultExists(db: Database, kind?: TrackedGameResultRow['kind']) {
  const ofCase = eq(trackedGameResults.trackedCaseId, trackedCases.id);
  const condition = kind === undefined ? ofCase : and(ofCase, eq(trackedGameResults.kind, kind));
  const results = db
    .select({ id: trackedGameResults.id })
    .from(trackedGameResults)
    .where(condition);
  return exists(results);
}

/**
 * Every tracked case with its core case, the calendar mark of its type, whether it has a
 * result, a final one, an event not dismissed and an event on an open sheet, and the gap of
 * its latest category entry, the latest by instant: entries of one instant come from one
 * computation of the case, so they hold the same gap.
 */
async function caseStates(db: Database): Promise<readonly CaseState[]> {
  const lastChange = db
    .select({
      normalizedGap: caseCategoryChanges.normalizedGap,
      gapStatus: caseCategoryChanges.gapStatus,
    })
    .from(caseCategoryChanges)
    .where(eq(caseCategoryChanges.trackedCaseId, trackedCases.id))
    .orderBy(desc(caseCategoryChanges.changedAt))
    .limit(1)
    .as('last_change');
  const liveEvent = db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, cases.id), LIVE_EVENT));
  return db
    .select({
      tracked: trackedCases,
      row: cases,
      calendarDerivation: eventTypes.calendarDerivation,
      hasResult: sql<boolean>`${resultExists(db)}`,
      hasFinalResult: sql<boolean>`${resultExists(db, 'final')}`,
      hasLiveEvent: sql<boolean>`${exists(liveEvent)}`,
      hasOpenSheet: sql<boolean>`${openSheetExists(db, cases.id)}`,
      lastGap: lastChange.normalizedGap,
      lastGapStatus: lastChange.gapStatus,
    })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .innerJoin(eventTypes, eq(eventTypes.id, cases.eventTypeId))
    .leftJoinLateral(lastChange, sql`true`);
}

/**
 * Whether the case waits for the forecast that the start of its measured game froze: a
 * case with a measured game is judged against it, or reports it (SUI-09, SUI-22, CL-SUI-03,
 * CL-SUI-22).
 */
function isWaitingForForecast({ row, tracked }: CaseState): boolean {
  return row.measuredGameId !== null && tracked.forecastState === null;
}

/**
 * The category the case has now: one while it is measured, from its gap and its forecast
 * (SUI-22).
 */
function categoryOf({ row, tracked }: CaseState, params: EngineParams): CaseCategory | null {
  return row.status === 'measured'
    ? caseCategory(tracked.forecastDirection, required(row.normalizedGap), params)
    : null;
}

/**
 * Whether the case's category history needs an entry (SUI-15, SUI-21, CL-SUI-04): its
 * category changed, or, while it is measured, its gap or the gap's status changed.
 */
function isCategoryChange(state: CaseState, category: CaseCategory | null): boolean {
  if (state.tracked.category !== category) {
    return true;
  }
  const { normalizedGap, gapStatus } = state.row;
  return (
    category !== null && (state.lastGap !== normalizedGap || state.lastGapStatus !== gapStatus)
  );
}

/**
 * The result the case is due, if any (SUI-19, SUI-20, CL-SUI-09, CL-DET-15): none without an
 * event not dismissed; the final one once it left awaiting its game; the indicative one while
 * it awaits with its baseline building, which its index measured gives, unless it has one.
 */
function dueResult(state: CaseState): TrackedGameResultRow['kind'] | null {
  if (!state.hasLiveEvent) {
    return null;
  }
  if (state.row.status !== 'awaiting_game') {
    return state.hasFinalResult ? null : 'final';
  }
  return state.row.statusReason === 'baseline_building' && !state.hasResult ? 'indicative' : null;
}

/**
 * The tracked cases the step has work for (SUI-15, SUI-19 to SUI-21, ALE-26, CL-SUI-03,
 * CL-SUI-04, CL-SUI-09, CL-SUI-22, CL-DET-15): those whose category or gap no longer matches
 * the latest entry of their history, those due a result, and those that left awaiting their
 * game with an event on an open sheet, but for a case with a measured game whose forecast
 * is not frozen yet, left to a later run.
 */
export async function dueCases(db: Database, params: EngineParams): Promise<readonly DueCase[]> {
  const states = await caseStates(db);
  const due: DueCase[] = [];
  for (const state of states) {
    const category = categoryOf(state, params);
    const hasCategoryChange = isCategoryChange(state, category);
    const result = dueResult(state);
    const hasSheetsToClose = state.hasOpenSheet && state.row.status !== 'awaiting_game';
    const hasWork = hasCategoryChange || hasSheetsToClose || result !== null;
    if (!hasWork || isWaitingForForecast(state)) {
      continue;
    }
    const { tracked, row, hasResult } = state;
    const isCalendarType = state.calendarDerivation !== null;
    const work = { category, hasCategoryChange, result, hasSheetsToClose };
    due.push({ tracked, row, isCalendarType, hasResult, ...work });
  }
  return due;
}
