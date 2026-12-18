// The owner's edits of a backtest request to do (BKT-14, BKT-15, CL-BKT-07 to CL-BKT-09):
// its update, its reduction and its cancellation, each saved over the row version that
// its screen showed (CL-IHM-18), the seasons a reduction offers, and the cancellation of
// a player's request to do when he is withdrawn. The extents are the engine's; dates are
// calendar dates written YYYY-MM-DD, compared as written (CL-IMP-09).
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { checkText } from '@/lib/ai-exchange';
import { backtestRequests } from '@/lib/db';
import { firstNbaGame, seasonSpans } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { changedElsewhere, err, ok } from '@/lib/result';
import { reduceExtent, updateExtent } from '@/lib/stats-engine';
import { now, userDay } from '@/lib/time';

import {
  addedSheets,
  coveredTypes,
  plannedTypes,
  researchSheets,
  savePlan,
  writeTypeChanges,
} from './edit-plan';
import { regeneratePrompt } from './prompt';

import type { Reader } from './request-reads';
import type { BacktestRequestRow } from './types';
import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** The request an edit changes and the row version its screen showed (CL-IHM-18). */
export type RequestEdit = Readonly<{ requestId: number; expectedVersion: number }>;

/**
 * A reduction that the owner chose (BKT-15, CL-BKT-09): the types he takes out of the
 * prompt and, when he brings the periods back to a season's end, that season, one of
 * `reductionOptions`, such as "2022-23". Both forms may be combined.
 */
export type RequestReduction = RequestEdit &
  Readonly<{ removedTypeIds: readonly string[]; season?: string }>;

/** A cancellation by the owner, with his optional reason (BKT-14). */
export type RequestCancel = RequestEdit & Readonly<{ reason?: string }>;

/** A season that a reduction offers, with its end, the US date of its last game (STA-48). */
export type ReductionOption = Readonly<{ season: string; endOn: string }>;

/**
 * Why an edit changed nothing: no request has that identifier, or it is no longer to
 * do, imported or canceled (BKT-13, BKT-15); an update or a reduction would leave no
 * type to research (CL-BKT-09); or the season chosen is not among those offered.
 */
export type EditRefusal =
  'request_not_found' | 'request_not_to_do' | 'no_type_left' | 'season_not_offered';

/**
 * Why a cancellation's reason is refused, after it is trimmed: it breaks the wording rules
 * of the app's free texts, longer than `events.maxDescriptionLength` or holding a quotation
 * mark (DSN-10, DSN-20, DSN-21).
 */
export type ReasonRefusal = Readonly<{
  kind: 'invalid_reason';
  breaches: readonly TextRuleBreach[];
}>;

/** An edit saved, with the row version the request now has (CL-IHM-18). */
export type SavedEdit = Readonly<{ rowVersion: number }>;

/** What an edit gives: the request saved, a refusal, or the request as it now stands. */
type EditResult<E extends EditRefusal | ReasonRefusal> = Result<
  SavedEdit,
  E | ChangedElsewhere<BacktestRequestRow>
>;

type LockRefusal = 'request_not_found' | 'request_not_to_do';

type EditKey = `backtest_request_${'updated' | 'reduced' | 'canceled'}`;

/**
 * The request, locked until the transaction ends so that no import, other edit or
 * cancellation slips in, and judged in the order of every versioned save: refused when it
 * is gone, then when it is no longer to do (BKT-13), then when its version is no longer
 * the one the screen showed (CL-IHM-18); its caller checks the content after these.
 */
async function lockedRequest(
  tx: Transaction,
  { requestId, expectedVersion }: RequestEdit,
): Promise<Result<BacktestRequestRow, LockRefusal | ChangedElsewhere<BacktestRequestRow>>> {
  const [request] = await tx
    .select()
    .from(backtestRequests)
    .where(eq(backtestRequests.id, requestId))
    .for('update');
  if (request === undefined) {
    return err('request_not_found');
  }
  if (request.status !== 'to_do') {
    return err('request_not_to_do');
  }
  return request.rowVersion === expectedVersion ? ok(request) : err(changedElsewhere(request));
}

/** Moves the request's version on, with `set`, and journals the edit as the owner's (CL-TRV-10). */
async function save(
  tx: Transaction,
  request: BacktestRequestRow,
  change: Readonly<{ messageKey: EditKey; set?: Partial<typeof backtestRequests.$inferInsert> }>,
): Promise<SavedEdit> {
  const rowVersion = request.rowVersion + 1;
  await tx
    .update(backtestRequests)
    .set({ ...change.set, rowVersion })
    .where(eq(backtestRequests.id, request.id));
  await record(tx, { messageKey: change.messageKey, backtestRequestId: request.id });
  return { rowVersion };
}

/**
 * Updates a request to do inside the caller's transaction (BKT-15, CL-BKT-08, CA-BKT-16):
 * adds every research type validated or reactivated after its creation, with the period
 * a new request of its kind would give it on the update day, the owner's (CL-BKT-10);
 * removes the types no longer validated, from the planned types too (CL-BKT-07); keeps
 * the other starts and ends every period on the update day; then produces the prompt
 * again under the same reference, at each type's current sheet version. A type that a
 * reduction took out of the prompt stays out, the supplement after the import covering
 * it. Refused with `no_type_left` when no type would be left to research, and as every
 * edit is (CL-IHM-18); journaled, never notified (TEL-18).
 */
export async function update(
  tx: Transaction,
  edit: RequestEdit,
): Promise<EditResult<Exclude<EditRefusal, 'season_not_offered'>>> {
  const request = await lockedRequest(tx, edit);
  if (!request.ok) {
    return request;
  }
  const { id, playerId, kind } = request.value;
  const { sheets, ids } = await researchSheets(tx);
  const planned = await plannedTypes(tx, id);
  const added = await addedSheets(tx, request.value.createdAt, { requestId: id, sheets, planned });
  const firstGame = await firstNbaGame(tx, playerId);
  const plan = updateExtent({
    kind,
    plannedTypes: planned.filter((type) => ids.has(type.eventTypeId)),
    addedTypes: await coveredTypes(tx, playerId, added),
    updatedOn: userDay(now(), await getParam(tx, 'display.timeZone')),
    firstNbaGameOn: firstGame?.firstNbaGameOn,
  });
  if (!plan.ok) {
    return err('no_type_left');
  }
  await savePlan(tx, id, plan.plannedTypes);
  await writeTypeChanges(tx, id, { added, plan: plan.plannedTypes, validatedIds: ids });
  await regeneratePrompt(tx, id);
  return ok(await save(tx, request.value, { messageKey: 'backtest_request_updated' }));
}

/**
 * The seasons a reduction of the request offers (CL-BKT-09): the finished seasons of the
 * player's career, those ending on or after his first NBA game when its date is known,
 * whose last game is stored and that end before the current period end, the latest end
 * of its requested types; none for a request that is no longer to do (BKT-15).
 */
export async function reductionOptions(
  db: Reader,
  requestId: number,
): Promise<readonly ReductionOption[]> {
  const [request] = await db
    .select({ playerId: backtestRequests.playerId, status: backtestRequests.status })
    .from(backtestRequests)
    .where(eq(backtestRequests.id, requestId));
  if (request?.status !== 'to_do') {
    return [];
  }
  const planned = await plannedTypes(db, requestId);
  const firstGame = await firstNbaGame(db, request.playerId);
  const spans = await seasonSpans(db);
  // Every season ends after '', as when his first NBA game is unknown.
  const careerStartOn = firstGame?.firstNbaGameOn ?? '';
  // A season ends before the current period end when a requested type ends after it.
  return spans.flatMap(({ season, lastGameOn }) =>
    lastGameOn !== null &&
    lastGameOn >= careerStartOn &&
    planned.some((type) => type.isRequested && type.periodEndOn > lastGameOn)
      ? { season, endOn: lastGameOn }
      : [],
  );
}

/** The end of the season chosen among those offered, none when no season is chosen (CL-BKT-09). */
async function seasonEndOf(
  tx: Transaction,
  requestId: number,
  season: string | undefined,
): Promise<Result<string | undefined, 'season_not_offered'>> {
  if (season === undefined) {
    return ok(undefined);
  }
  const options = await reductionOptions(tx, requestId);
  const chosen = options.find((option) => option.season === season);
  return chosen === undefined ? err('season_not_offered') : ok(chosen.endOn);
}

/**
 * Reduces a request to do inside the caller's transaction (BKT-15, CL-BKT-09,
 * CA-BKT-10): takes the types the owner chose out of the prompt and, brought back to a
 * season that `reductionOptions` offers, ends each requested period on the earlier of
 * its end and that season's end, a type whose period would hold no day leaving the
 * prompt too. Every type stays planned (CL-BKT-07). A requested type that is no longer
 * validated leaves the prompt as well, since no current sheet describes it. The prompt is
 * then produced again under the same reference, which makes a copy out of date (BKT-20).
 * Refused with `season_not_offered` for another season, `no_type_left` when no type would
 * be left, and as every edit is (CL-IHM-18); journaled, never notified (TEL-18).
 */
export async function reduce(
  tx: Transaction,
  reduction: RequestReduction,
): Promise<EditResult<EditRefusal>> {
  const request = await lockedRequest(tx, reduction);
  if (!request.ok) {
    return request;
  }
  const { id } = request.value;
  const seasonEnd = await seasonEndOf(tx, id, reduction.season);
  if (!seasonEnd.ok) {
    return seasonEnd;
  }
  const planned = await plannedTypes(tx, id);
  const { ids } = await researchSheets(tx);
  const plan = reduceExtent(planned, {
    // A type that no current sheet describes leaves the prompt too.
    removedTypeIds: [
      ...reduction.removedTypeIds,
      ...planned.flatMap((type) => (ids.has(type.eventTypeId) ? [] : type.eventTypeId)),
    ],
    seasonEndOn: seasonEnd.value,
  });
  if (!plan.ok) {
    return err('no_type_left');
  }
  await savePlan(tx, id, plan.plannedTypes);
  await regeneratePrompt(tx, id);
  return ok(await save(tx, request.value, { messageKey: 'backtest_request_reduced' }));
}

/**
 * The owner cancels a request to do inside the caller's transaction (BKT-14): canceled
 * now with his reason as he entered it, trimmed, or none when he gives none; a new
 * request can then be created. Refused as every edit is (CL-IHM-18), then, the content
 * coming last, with `invalid_reason` for a reason longer than `events.maxDescriptionLength`,
 * read at this call, or holding a quotation mark (DSN-10, DSN-20, DSN-21); journaled,
 * never notified (TEL-18).
 */
export async function cancel(
  tx: Transaction,
  { reason, ...edit }: RequestCancel,
): Promise<EditResult<LockRefusal | ReasonRefusal>> {
  const request = await lockedRequest(tx, edit);
  if (!request.ok) {
    return request;
  }
  const text = reason?.trim() ?? '';
  const breaches = checkText(text, await getParam(tx, 'events.maxDescriptionLength'));
  if (breaches.length > 0) {
    return err({ kind: 'invalid_reason', breaches });
  }
  const saved = await save(tx, request.value, {
    messageKey: 'backtest_request_canceled',
    set: {
      status: 'canceled',
      canceledAt: new Date(now()),
      cancellationReasonText: text === '' ? null : text,
    },
  });
  return ok(saved);
}

/**
 * Cancels the player's request to do, if he has one, with the reason `player_withdrawn`,
 * inside the caller's transaction, which also withdraws him (BKT-14, CA-BKT-09): the
 * composed action of the player page. His pause changes nothing; it is journaled, never
 * notified (TEL-18).
 */
export async function cancelRequestToDo(
  tx: Transaction,
  playerId: string,
  reason: NonNullable<BacktestRequestRow['cancellationReasonCode']>,
): Promise<void> {
  const [request] = await tx
    .select()
    .from(backtestRequests)
    .where(and(eq(backtestRequests.playerId, playerId), eq(backtestRequests.status, 'to_do')))
    .for('update');
  if (request !== undefined) {
    await save(tx, request, {
      messageKey: 'backtest_request_canceled',
      set: { status: 'canceled', canceledAt: new Date(now()), cancellationReasonCode: reason },
    });
  }
}
