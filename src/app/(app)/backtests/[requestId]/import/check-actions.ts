'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { check } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { shownPreview } from './queries';
import { readPreviewForm } from './schema';

import type { ShownPreview } from './queries';
import type { CheckAnswer, ImportTarget, Refused } from './use-import-flow';
import type { Database } from '@/lib/db';
import type { CheckDecisions, CheckInput, CheckRefusal } from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { Route } from 'next';

/** Why an action shows no preview. A result refused whole is none: the preview shows it. */
type Refusal = 'request_not_found' | 'changed_meanwhile' | 'unavailable' | 'malformed_form';

// The text goes on as received: its digest is that of the preview (CL-IHM-18).
const TARGET = z.strictObject({ requestId: z.int32().positive(), text: z.string() });

// A new text starts from nothing: the owner decided nothing on it yet.
const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

/** What a refusal says: what is wrong and how to put it right, never a word of the text. */
function refusalSentence(refusal: Refusal): string {
  switch (refusal) {
    case 'request_not_found': {
      return sentence('backtests.requestGone');
    }
    case 'malformed_form': {
      return sentence('imports.importActionFormUnreadable');
    }
    case 'changed_meanwhile':
    case 'unavailable': {
      return sentence('backtests.actionUnavailable');
    }
  }
}

const refused = (refusal: Refusal): Refused => ({
  kind: 'refused',
  message: refusalSentence(refusal),
});

/**
 * The database and the target of an action, for an open session only (TRV-58): a device
 * without one goes to the login page, which brings it back to the import screen.
 */
async function openedFor(
  target: ImportTarget,
): Promise<Result<Readonly<{ db: Database; target: ImportTarget }>, Refusal>> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return err('request_not_found');
  }
  const session = await requireSession(paths.importResult(parsed.data.requestId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the login or choose-password address as a string, which typed routes cannot check, as the screen guard says
      redirect(session.error.redirect as Route);
    }
    return err('unavailable');
  }
  const database = await getDb();
  return database.ok ? ok({ db: database.db, target: parsed.data }) : err('unavailable');
}

/** The refusal of a whole result, which the preview shows; null for a request that is gone, which has none. */
function resultRefusal(refusal: CheckRefusal): ShownPreview['checked'] | null {
  return refusal.kind === 'result_refused' ? err(refusal) : null;
}

/** Checks the text with the decisions, and answers what the preview shows of it. */
async function answerOf(db: Database, input: CheckInput): Promise<CheckAnswer<ShownPreview>> {
  const result = await check(db, input);
  const checked = result.ok ? result : resultRefusal(result.error);
  if (checked === null) {
    return refused('request_not_found');
  }
  const shown = await shownPreview(db, { ...input, checked }, now());
  return shown.ok ? { kind: 'shown', shown: shown.value } : refused(shown.error);
}

/**
 * Checks a pasted research result from nothing, for an open session only (IMP-03, IMP-20,
 * IMP-22, TRV-58), and answers what its preview shows, a result refused whole included. It
 * saves neither the result nor its text: a result refused whole leaves the one journal entry
 * that `check` writes.
 */
export async function checkResult(target: ImportTarget): Promise<CheckAnswer<ShownPreview>> {
  const opened = await openedFor(target);
  return opened.ok
    ? answerOf(opened.value.db, { ...opened.value.target, decisions: NO_DECISION })
    : refused(opened.error);
}

/**
 * Checks the text of a preview again with every decision of its form (IMP-03, IMP-11,
 * IMP-23, IMP-25, IMP-26, IMP-28, IMP-37), for an open session only (TRV-58), and answers
 * the preview that they give. A form that the preview cannot have sent is refused, and
 * nothing is checked. It saves nothing more than `checkResult`.
 */
export async function updatePreview(
  target: ImportTarget,
  formData: FormData,
): Promise<CheckAnswer<ShownPreview>> {
  const opened = await openedFor(target);
  if (!opened.ok) {
    return refused(opened.error);
  }
  const form = readPreviewForm(formData);
  return form.ok
    ? answerOf(opened.value.db, { ...opened.value.target, decisions: form.value.decisions })
    : refused(form.error);
}
