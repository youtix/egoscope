'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { withdrawEvent } from '@/lib/withdrawal';
import { sentence } from '@/lib/wording';

import { WITHDRAWAL_TARGET } from './schema';

import type { WithdrawalState } from './schema';
import type { Database } from '@/lib/db';
import type { Route } from 'next';

/** The answer when nothing was withdrawn, with what the owner reads. */
const failed = (message: string): WithdrawalState => ({
  status: 'failed',
  message,
  fieldErrors: {},
});

/** The answer for an event that is gone, the same whatever the cause (CL-DSN-05). */
const gone = (): WithdrawalState => failed(sentence('interface.itemNoLongerExists'));

/** The answer while the server cannot check the session or reach the database, `cause` logged. */
function unavailable(cause: string): WithdrawalState {
  logger.error('An event could not be withdrawn.', { cause });
  return failed(sentence('sensitiveData.withdrawalUnavailable'));
}

/**
 * Withdraws the event `eventId`, then starts the recalculation that the withdrawal recorded
 * (CL-SEN-16) and drops every page that the router keeps, so that none shows the event
 * again (IHM-68). The player is read first, since nothing names him once the event is gone,
 * and so is the owner's time zone: read after the erasure, a failure would lose the only copy
 * of the Telegram outcome (CL-TEL-09).
 */
async function withdrawn(db: Database, eventId: number): Promise<WithdrawalState> {
  const event = await getEvent(db, eventId);
  if (event === null) {
    return gone();
  }
  const zone = await getParam(db, 'display.timeZone');
  const withdrawal = await withdrawEvent(db, eventId);
  if (!withdrawal.ok) {
    return gone();
  }
  await requestRun(db, registry(), 'recalculation');
  refresh();
  return {
    status: 'withdrawn',
    outcome: withdrawal.value,
    zone,
    playerPath: paths.player(event.playerId),
  };
}

/**
 * Withdraws the event `target`, which the withdrawal screen bound to its confirmation
 * (DSN-26, DSN-28, IHM-68), for an open session only (TRV-58), through
 * `withdrawal.withdrawEvent`, which erases it and records the recalculation in one
 * transaction of its own. Answers the result with its Telegram outcome, which nothing
 * stores (CL-TEL-09), and the address of the player's page; an event that is gone answers
 * that it no longer exists, starts nothing and changes nothing (CL-DSN-05).
 */
export async function withdrawEventAction(target: number): Promise<WithdrawalState> {
  const parsed = WITHDRAWAL_TARGET.safeParse(target);
  if (!parsed.success) {
    return gone();
  }
  const session = await requireSession(paths.withdrawEvent(parsed.data));
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : unavailable(session.error.kind);
  }
  const database = await getDb();
  return database.ok ? withdrawn(database.db, parsed.data) : unavailable(database.error.kind);
}
