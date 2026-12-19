'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { recordPromptCopied } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import type { CopyRefusal, PromptCopyOutcome } from '@/lib/backtests';
import type { ActionState } from '@/lib/result';
import type { Route } from 'next';

/**
 * The outcomes of a gesture that a copy is recorded for. A canceled share records nothing
 * (CL-BKT-12), so the screen never sends it.
 */
export type RecordedOutcome = Exclude<PromptCopyOutcome, 'share_canceled'>;

const RECORDED_OUTCOMES = ['copied', 'shared'] as const satisfies readonly RecordedOutcome[];
// The largest identifier that the integer column of a request holds.
const MAX_REQUEST_ID = 2_147_483_647;
const COPY = z.strictObject({
  requestId: z.int().min(1).max(MAX_REQUEST_ID),
  outcome: z.enum(RECORDED_OUTCOMES),
});

const FAILED_COPY: ActionState = {
  status: 'failed',
  message: sentence('backtests.copyNotRecorded'),
  fieldErrors: {},
};
const REFUSALS: Readonly<Record<CopyRefusal, ActionState>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the key is the refusal that `recordPromptCopied` returns, a stored value written in snake case
  request_not_found: {
    status: 'failed',
    message: sentence('backtests.copyRequestGone'),
    fieldErrors: {},
  },
};

/**
 * Why the session does not open the action, as the answer to give: a device without an
 * open session goes to the login page, or to the choice of a password, which the check
 * names; a server that cannot check sessions fails the copy. Null for an open session.
 */
async function refusedSession(path: string): Promise<ActionState | null> {
  const session = await requireSession(path);
  if (session.ok) {
    return null;
  }
  const refusal = session.error;
  if (refusal.kind === 'log-in' || refusal.kind === 'choose-password') {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as `guardScreen` of `@/lib/navigation` reads it, so typed routes cannot check it
    redirect(refusal.redirect as Route);
  }
  logger.error('A copy of a prompt could not be recorded: the session check failed.', {
    cause: refusal.kind,
  });
  return FAILED_COPY;
}

/** The copy of `requestId` recorded in a transaction of its own, or why it was not. */
async function record(requestId: number, outcome: RecordedOutcome): Promise<ActionState> {
  const database = await getDb();
  if (!database.ok) {
    logger.error('A copy of a prompt could not be recorded: the database failed.', {
      cause: database.error.kind,
    });
    return FAILED_COPY;
  }
  try {
    const recorded = await database.db.transaction(async (tx) =>
      recordPromptCopied(tx, requestId, outcome),
    );
    return recorded.ok
      ? { status: 'succeeded', message: sentence('backtests.promptCopied') }
      : REFUSALS[recorded.error];
  } catch (error) {
    logger.error('A copy of a prompt could not be recorded.', { error });
    return FAILED_COPY;
  }
}

/**
 * Records that the owner copied or shared the prompt of a request, once the phone has
 * put it on the clipboard or the share sheet reported it shared: the copy instant that
 * the "backtest in progress" banner follows, whatever the status of the request, which a
 * copy leaves as it is (BKT-20, IHM-39, IHM-40, CL-BKT-12, CL-IHM-13). Checks the session
 * first, as every Server Action does, and sends a device without one to the login page.
 * A copy made offline never reaches it (CL-IHM-14, IHM-57); the screen shows the new date
 * once the server renders it again.
 */
export async function recordPromptCopiedAction(
  requestId: unknown,
  outcome: unknown,
): Promise<ActionState> {
  const input = COPY.safeParse({ requestId, outcome });
  if (!input.success) {
    return FAILED_COPY;
  }
  const refused = await refusedSession(paths.request(input.data.requestId));
  if (refused !== null) {
    return refused;
  }
  const recorded = await record(input.data.requestId, input.data.outcome);
  if (recorded.status === 'succeeded') {
    refresh();
  }
  return recorded;
}
