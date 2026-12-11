import 'server-only';

import { io } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { after } from 'next/server';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { runCheckAtOpening } from '@/lib/tasks';
import { now } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { ReactNode } from 'react';

/** The run check of this opening, once the screen is answered; a failure leaves a log line. */
async function checkAfterAnswer(db: Database): Promise<void> {
  try {
    await runCheckAtOpening(db, now());
  } catch (error) {
    logger.error('The run check at app opening failed: the next pass checks the runs.', {
      error,
    });
  }
}

/**
 * Registers the run check for an open session only, through the connection that the
 * session check woke: a request without one starts no check and no pass (TRV-65).
 */
async function registerCheck(): Promise<void> {
  await io();
  const session = await requireSession(paths.home());
  if (!session.ok) {
    return;
  }
  const database = await getDb();
  if (database.ok) {
    after(async () => checkAfterAnswer(database.db));
  }
}

/**
 * The run check at each opening of the app (module map §2.6; TRV-25, TRV-31): after the
 * answer, missed runs are journaled, "task not run" opens and the catch-up pass starts at
 * once. It renders nothing, and a failure never breaks the screen; the errors through which
 * Next.js controls the request go on to it.
 */
export async function RunCheckAtOpening(): Promise<ReactNode> {
  try {
    await registerCheck();
  } catch (error) {
    unstable_rethrow(new Error('Not a control error.'));
    logger.error('The run check at app opening was not started: the session check failed.', {
      error,
    });
  }
  return null;
}
