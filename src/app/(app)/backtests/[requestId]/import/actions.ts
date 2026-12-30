'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { save } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { now } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import { shownPreview } from './queries';
import { readPreviewForm } from './schema';

import type { ShownPreview } from './queries';
import type { ImportTarget, Refused, SaveAnswer, ShownCounts } from './use-import-flow';
import type { Database, DatabaseError } from '@/lib/db';
import type { PreviewTally, SaveInput, SaveRefusal } from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { Route } from 'next';

/** The text whose preview the owner saves, with what they saw of that preview. */
type SaveTarget = ImportTarget & Readonly<{ shown: ShownCounts }>;

const COUNT = z.int().nonnegative();

// The text goes on as received: its digest is that of the preview (CL-IHM-18).
const TARGET = z.strictObject({
  requestId: z.int32().positive(),
  text: z.string(),
  shown: z.strictObject({
    digest: z.hash('sha256'),
    refused: COUNT,
    flagged: COUNT,
    replacement: z.strictObject({ deletedCount: COUNT, correctedCount: COUNT }).nullable(),
  }),
});

const refused = (message: string): Refused => ({ kind: 'refused', message });

/**
 * The database and the target of the save, for an open session only (TRV-58): a device
 * without one goes to the login page, which brings it back to the import screen.
 */
async function openedFor(
  target: SaveTarget,
): Promise<Result<Readonly<{ db: Database; target: SaveTarget }>, Refused>> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return err(refused(sentence('backtests.requestGone')));
  }
  const session = await requireSession(paths.importResult(parsed.data.requestId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the login or choose-password address as a string, which typed routes cannot check, as the screen guard says
      redirect(session.error.redirect as Route);
    }
    return err(refused(sentence('backtests.actionUnavailable')));
  }
  const database = await getDb();
  return database.ok
    ? ok({ db: database.db, target: parsed.data })
    : err(refused(sentence('backtests.actionUnavailable')));
}

/**
 * What the save takes of the target and of the form (IMP-07, IMP-08, IMP-24, IMP-29,
 * CL-IMP-28): each count as the owner read it, never one read again, that of the refused
 * events only once its box is ticked. The form holds no field for the replacement nor for
 * the flagged events: the dialog that gives their counts confirms them.
 */
function saveInputOf(
  { requestId, text, shown }: SaveTarget,
  formData: FormData,
): Result<SaveInput, Refused> {
  const form = readPreviewForm(formData);
  if (!form.ok) {
    return err(refused(sentence('imports.importActionFormUnreadable')));
  }
  const { decisions, confirmed } = form.value;
  return ok({
    requestId,
    text,
    decisions,
    shownDigest: shown.digest,
    confirmations: {
      canceledRequest: confirmed.canceledRequest,
      attachment: confirmed.attachment,
      replacement: shown.replacement,
      refusedEvents: confirmed.partialImport ? shown.refused : null,
      flaggedEvents: shown.flagged,
    },
  });
}

/** The preview as it now stands, with the decisions of the form (CL-IHM-18), or why there is none to show. */
async function outOfDate(
  db: Database,
  input: SaveInput,
  checked: ShownPreview['checked'],
): Promise<SaveAnswer<ShownPreview>> {
  const { requestId, text, decisions } = input;
  const shown = await shownPreview(db, { requestId, text, decisions, checked }, now());
  if (shown.ok) {
    return { kind: 'out_of_date', shown: shown.value };
  }
  return refused(
    shown.error === 'request_not_found'
      ? sentence('backtests.requestGone')
      : sentence('backtests.actionUnavailable'),
  );
}

/** What the owner must still decide before the save: the types first (IMP-11), then the possible duplicates (IMP-25). */
function awaitedSentence({ awaitingSplitChoice, awaitingAnswers }: PreviewTally): string {
  return awaitingSplitChoice > 0
    ? sentence('imports.saveGateAwaitingTypes', { n: formatCount(awaitingSplitChoice) })
    : sentence('imports.saveGateAwaitingAnswers', { n: formatCount(awaitingAnswers) });
}

/** What the screen gets of a save that wrote nothing: the new preview, or what is wrong and how to put it right. */
async function refusalAnswer(
  db: Database,
  input: SaveInput,
  refusal: SaveRefusal | DatabaseError,
): Promise<SaveAnswer<ShownPreview>> {
  switch (refusal.kind) {
    case 'preview_out_of_date': {
      return outOfDate(db, input, refusal.checked);
    }
    case 'request_not_found': {
      return refused(sentence('backtests.requestGone'));
    }
    case 'answers_missing': {
      return refused(awaitedSentence(refusal.preview.tally));
    }
    case 'confirmations_missing': {
      return refused(sentence('imports.saveGateUnconfirmed'));
    }
    case 'database-not-configured': {
      return refused(sentence('backtests.actionUnavailable'));
    }
  }
}

/**
 * Saves the research result whose preview the owner confirmed (IMP-03, IMP-07, IMP-08,
 * IMP-24, IMP-29, IMP-34, CL-IMP-28), for an open session only (TRV-58): the save is one
 * transaction, judged on the digest and the counts of the shown preview; once it is
 * committed, the recalculation and the statistics fetch are requested, whatever they
 * answer, and the owner goes to the summary of the import. A preview that is out of date
 * comes back as the new one, with the decisions of the form (CL-IHM-18); any other refusal
 * says what to put right. Neither writes anything nor requests a run. An error of the save
 * goes up once everything is rolled back.
 */
export async function saveImport(
  target: SaveTarget,
  formData: FormData,
): Promise<SaveAnswer<ShownPreview>> {
  const opened = await openedFor(target);
  if (!opened.ok) {
    return opened.error;
  }
  const { db } = opened.value;
  const input = saveInputOf(opened.value.target, formData);
  if (!input.ok) {
    return input.error;
  }
  const saved = await transaction(async (tx) => save(tx, input.value));
  if (!saved.ok) {
    return refusalAnswer(db, input.value, saved.error);
  }
  await requestRun(db, registry(), 'recalculation');
  await requestRun(db, registry(), 'statistics-fetch');
  return redirect(paths.importSummary(input.value.requestId, saved.value.importId));
}
