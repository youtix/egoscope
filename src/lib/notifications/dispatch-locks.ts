// The locks of the intake of one pass (TEL-17, TEL-38, notifications domain model §1.5 and
// §2.2): the rows of the players that the pass's facts are about, then their alert sheets, each
// in ascending identifier. A decision of the owner on an event takes the player's row before it
// wants the sheet: with the intake in the same order, one of the two waits for the other and
// they cannot deadlock. Internal to the module.

import { asc, eq, inArray } from 'drizzle-orm';

import {
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  backtestRequests,
  cases,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import { lockPlayers } from '@/lib/players';

import type { Transaction } from '@/lib/db';
import type { OutboxFactKind, PendingFact } from '@/lib/outbox';

const REQUEST_KINDS: readonly OutboxFactKind[] = [
  'backtest_request_to_do',
  'backtest_request_deadline_changed',
];

/** The subjects that the facts of `kinds` among `facts` name in `column`. */
const subjectsOf = (
  facts: readonly PendingFact[],
  kinds: readonly OutboxFactKind[],
  column: 'backtestRequestId' | 'lot2SubjectId',
): number[] =>
  facts
    .filter(({ kind }) => kinds.includes(kind))
    .map((fact) => fact[column])
    .filter((id) => id !== null);

/** What `read` gives of the subjects `ids`; with none, nothing, and no statement is sent. */
const ofAny = async <T>(ids: number[], read: (subjectIds: number[]) => Promise<T[]>) =>
  ids.length === 0 ? [] : read(ids);

/** The players of the requests that the facts are about. */
async function requestPlayers(tx: Transaction, facts: readonly PendingFact[]) {
  const { id, playerId } = backtestRequests;
  return ofAny(subjectsOf(facts, REQUEST_KINDS, 'backtestRequestId'), async (ids) =>
    tx.select({ playerId }).from(backtestRequests).where(inArray(id, ids)),
  );
}

/** The sheets that the facts are about, each with its player: produced, or updated. */
async function factSheets(tx: Transaction, facts: readonly PendingFact[]) {
  const owned = { sheetId: alertSheets.id, playerId: alertSheets.playerId };
  const produced = await ofAny(
    subjectsOf(facts, ['alert_sheet_produced'], 'lot2SubjectId'),
    async (ids) => tx.select(owned).from(alertSheets).where(inArray(alertSheets.id, ids)),
  );
  const updated = await ofAny(
    subjectsOf(facts, ['alert_sheet_updated'], 'lot2SubjectId'),
    async (ids) =>
      tx
        .select(owned)
        .from(alertSheetUpdates)
        .innerJoin(alertSheets, eq(alertSheets.id, alertSheetUpdates.alertSheetId))
        .where(inArray(alertSheetUpdates.id, ids)),
  );
  return [...produced, ...updated];
}

/** The players of the cases of the tracked results that the facts are about. */
async function resultPlayers(tx: Transaction, facts: readonly PendingFact[]) {
  const { playerId } = cases;
  return ofAny(subjectsOf(facts, ['tracked_result_ready'], 'lot2SubjectId'), async (ids) =>
    tx
      .select({ playerId })
      .from(trackedGameResults)
      .innerJoin(trackedCases, eq(trackedCases.id, trackedGameResults.trackedCaseId))
      .innerJoin(cases, eq(cases.id, trackedCases.caseId))
      .where(inArray(trackedGameResults.id, ids)),
  );
}

/** Locks the sheets `sheetIds` and their sections in one statement, in ascending identifier. */
async function lockSheets(tx: Transaction, sheetIds: readonly number[]): Promise<void> {
  if (sheetIds.length === 0) {
    return;
  }
  await tx
    .select({ id: alertSheetSections.id })
    .from(alertSheets)
    .innerJoin(alertSheetSections, eq(alertSheetSections.alertSheetId, alertSheets.id))
    .where(inArray(alertSheets.id, [...sheetIds]))
    .orderBy(asc(alertSheets.id), asc(alertSheetSections.id))
    .for('update');
}

/**
 * Takes, until the caller's transaction `tx` ends, the rows of the players that the facts
 * `facts` of one pass are about, `for share`, then the rows of their alert sheets and of their
 * sections, `for update`, each in ascending identifier. A sheet is held before anything of it
 * is read, so that an event that joins it either commits before the read, which then sees it,
 * or waits for this transaction's commit, after which its own lookup finds the message
 * (TEL-38, domain model §1.5). The players are read without a lock and never again: a request,
 * a sheet and a case keep their player for as long as they exist.
 */
export async function lockSubjects(tx: Transaction, facts: readonly PendingFact[]): Promise<void> {
  const requests = await requestPlayers(tx, facts);
  const sheets = await factSheets(tx, facts);
  const results = await resultPlayers(tx, facts);
  const playerIds = [...requests, ...sheets, ...results].map(({ playerId }) => playerId);
  await lockPlayers(tx, playerIds, 'share');
  await lockSheets(tx, [...new Set(sheets.map(({ sheetId }) => sheetId))]);
}
