// The check of a pasted research result and its preview (IMP-02 to IMP-29, IMP-37).
import 'server-only';

import { get } from '@/lib/backtests';
import { record } from '@/lib/journal';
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
import type { Database } from '@/lib/db';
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

type Checked = Result<Preview, CheckRefusal>;

/**
 * Journals a result refused whole (IMP-31, CL-IMP-33, DSN-11): one entry of the request,
 * with the kind of its first blocking error and the UTF-8 size of the text, nothing of
 * its content.
 */
async function refuse({ db, request, text }: Pasted, refusal: TieRefusal): Promise<Checked> {
  const [first] = refusal.errors;
  if (first === undefined) {
    throw new Error('A result refused whole has a blocking error.');
  }
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  await db.transaction(async (tx) => {
    await record(tx, {
      messageKey: 'import_refused',
      backtestRequestId: request.id,
      params: { refusal: first.kind, sizeBytes },
    });
  });
  return err({ kind: 'result_refused', ...refusal });
}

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
 * Checks a research result pasted from the request `requestId` and builds its preview
 * (IMP-02 to IMP-29, IMP-37, BKT-28, CL-IMP-17, CL-IMP-20, CL-IMP-27, CL-IMP-32, CL-IMP-33,
 * CL-IMP-36, CL-BKT-20, CA-IMP-03, CA-IMP-11, CA-IMP-16, CA-TAX-15, CA-TAX-16). A text too
 * large, unreadable or not tied to the request and its player is refused whole, with one
 * journal entry `import_refused` that holds the refusal's kind and the size. Otherwise
 * the events are checked, compared with the earlier ones and his saved historical events,
 * and counted under the mode, with the spot check drawn from the text and the digest that
 * the save compares. Nothing else is stored.
 */
export async function check(
  db: Database,
  { requestId, text, decisions }: CheckInput,
): Promise<Checked> {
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
    return refuse(pasted, tied.error);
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
  return ok(
    previewOf({ pasted, tied: tied.value, coverage, modes, replacement, previewed, verdicts }),
  );
}
