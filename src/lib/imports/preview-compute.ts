// The computation of a preview (IMP-02 to IMP-29, IMP-37), shared by the check and the save, so
// that the save recomputes exactly what the owner saw (IMP-03). It writes nothing. Internal to the
// module, out of its barrel.
import 'server-only';

import { get } from '@/lib/backtests';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { replacementScope } from './duplicates';
import { previewOf } from './preview-content';
import { previewEvents } from './preview-events';
import { scopedChecks } from './preview-scope';
import { readAndTie } from './preview-tie';

import type { ReplacementScope } from './duplicates';
import type { CheckDecisions, Modes, Pasted, Preview } from './preview-content';
import type { TieRefusal } from './preview-tie';
import type { BlockingError, ResearchResult } from '@/lib/ai-exchange';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** What `check` takes: the request the result is pasted from, the pasted text and the owner's decisions. */
export type CheckInput = Readonly<{ requestId: number; text: string; decisions: CheckDecisions }>;

/**
 * Why there is no preview: the request is no request's, or the result is refused whole
 * (IMP-02, IMP-04 to IMP-07, IMP-09), with its blocking errors, the warnings found, what
 * the owner may open instead and what a recovered cut says.
 */
export type CheckRefusal =
  Readonly<{ kind: 'request_not_found' }> | (Readonly<{ kind: 'result_refused' }> & TieRefusal);

/** The first blocking error of a result refused whole, which names its category (CL-IMP-33); a refusal without one is a bug. */
export function firstErrorOf({ errors }: Pick<TieRefusal, 'errors'>): BlockingError {
  const [first] = errors;
  if (first === undefined) {
    throw new Error('A result refused whole has a blocking error.');
  }
  return first;
}

/**
 * A preview with what a save needs beside it: the scope that a replacement deletes, null in
 * any other mode (IMP-29); the result as read, whose ignored and refused events the trace
 * keeps as written (IMP-31); and the types that the request asks.
 */
export type ComputedPreview = Readonly<{
  preview: Preview;
  replacement: ReplacementScope | null;
  result: ResearchResult;
  requestedIds: readonly string[];
}>;

/**
 * The mode of the import (IMP-22, IMP-28, IMP-29): a first import unless the player has
 * historical events in the retained coverage, when the owner's choice holds, addition by
 * default.
 */
function modesOf(
  scope: ReplacementScope,
  chosen: NonNullable<CheckDecisions['mode']> = 'addition',
): Modes {
  return scope.deletedCount > 0
    ? { mode: chosen, offeredModes: ['addition', 'replacement'] }
    : { mode: 'first_import', offeredModes: ['first_import'] };
}

/**
 * Computes the preview of a research result pasted from the request `requestId` (IMP-02 to
 * IMP-29, IMP-37, BKT-28, CL-IMP-17, CL-IMP-20, CL-IMP-27, CL-IMP-32, CL-IMP-36, CL-BKT-20,
 * CA-IMP-03, CA-IMP-11, CA-IMP-16, CA-TAX-15, CA-TAX-16), through a connection or the caller's
 * transaction. A text too large, unreadable or not tied to the request and its player is
 * refused whole. Otherwise the events are checked, compared with the earlier ones and his
 * saved historical events, and counted under the mode, with the spot check drawn from the
 * text and the digest that the save compares. It writes nothing, not even the journal entry
 * of a refusal, and opens no transaction.
 */
export async function computePreview(
  db: Database | Transaction,
  { requestId, text, decisions }: CheckInput,
): Promise<Result<ComputedPreview, CheckRefusal>> {
  const at = now();
  const request = await get(db, requestId, at);
  if (request === null) {
    return err({ kind: 'request_not_found' });
  }
  const pasted: Pasted = { db, request, text, at, params: await getParams(db) };
  const tied = await readAndTie(db, request, {
    text,
    maxMegabytes: pasted.params.get('imports.maxPastedTextMegabytes'),
  });
  if (!tied.ok) {
    return err({ kind: 'result_refused', ...tied.error });
  }
  const { coverage, checks } = await scopedChecks(
    pasted,
    tied.value.result,
    decisions.splitChoices,
  );
  const scope = await replacementScope(db, request.player.id, coverage.retainedPeriods);
  const modes = modesOf(scope, decisions.mode);
  const replacement = modes.mode === 'replacement' ? scope : null;
  const previewed = await previewEvents(db, {
    playerId: request.player.id,
    checks,
    retainedPeriods: coverage.retainedPeriods,
    answers: decisions.answers,
    declined: decisions.declined,
    replacement,
  });
  const { verdicts } = decisions;
  return ok({
    preview: previewOf({
      pasted,
      tied: tied.value,
      coverage,
      modes,
      replacement,
      previewed,
      verdicts,
    }),
    replacement,
    result: tied.value.result,
    requestedIds: tied.value.requestedIds,
  });
}
