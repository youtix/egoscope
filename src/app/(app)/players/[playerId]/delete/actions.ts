'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { deletePlayerData } from '@/lib/withdrawal';
import { sentence } from '@/lib/wording';

import { DELETION_TARGET } from './schema';

import type { DeletionTarget, PlayerDeletionState } from './schema';
import type { Database } from '@/lib/db';
import type { DeleteRowsRefusal } from '@/lib/players';
import type { Route } from 'next';

/** The answer while the server cannot check the session or reach the database, `cause` logged. */
function unavailable(cause: string): PlayerDeletionState {
  logger.error("A player's data could not be deleted.", { cause });
  return {
    status: 'failed',
    message: sentence('sensitiveData.deletionUnavailable'),
    fieldErrors: {},
  };
}

/** What the screen shows for a refusal; of a player changed elsewhere, only what its notice reads. */
function refused(refusal: DeleteRowsRefusal): PlayerDeletionState {
  switch (refusal.kind) {
    case 'no_longer_exists': {
      return { status: 'gone' };
    }
    case 'not_withdrawn': {
      return { status: 'not_withdrawn', playerStatus: refusal.status };
    }
    case 'changed_elsewhere': {
      const { displayName, status, rowVersion } = refusal.current;
      return {
        status: 'changed_elsewhere',
        message: sentence('interface.changedElsewhereMessage'),
        current: { displayName, status, rowVersion },
      };
    }
  }
}

/**
 * Deletes the data of the player of `target` through `withdrawal.deletePlayerData`, which judges
 * them and commits its own steps, so no transaction wraps it (JOU-24). Once it has answered ok,
 * starts the recalculation that the deletion recorded (CL-SEN-16) and drops every page that the
 * router keeps, so that none shows the player again. A refusal starts nothing. The owner's time
 * zone is read first: read after the erasure, a failure would lose the only copy of the Telegram
 * outcome (CL-TEL-09).
 */
async function deleted(
  db: Database,
  { playerId, expectedVersion }: DeletionTarget,
): Promise<PlayerDeletionState> {
  const zone = await getParam(db, 'display.timeZone');
  const deletion = await deletePlayerData(db, playerId, expectedVersion);
  if (!deletion.ok) {
    return refused(deletion.error);
  }
  await requestRun(db, registry(), 'recalculation');
  refresh();
  return { status: 'deleted', outcome: deletion.value, zone };
}

/**
 * Deletes all the data of the withdrawn player `playerId`, which the deletion screen bound to
 * its two confirmations, at the version `expectedVersion` that it showed (JOU-24, CA-JOU-16,
 * CL-IHM-18), for an open session only (TRV-58). Answers the result with its Telegram outcome,
 * which nothing stores (CL-TEL-09), or why nothing was deleted; arguments that name no player
 * answer that the item no longer exists (CL-IHM-19).
 */
export async function deletePlayerDataAction(
  playerId: string,
  expectedVersion: number,
): Promise<PlayerDeletionState> {
  const parsed = DELETION_TARGET.safeParse({ playerId, expectedVersion });
  if (!parsed.success) {
    return { status: 'gone' };
  }
  const session = await requireSession(paths.deletePlayerData(parsed.data.playerId));
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : unavailable(session.error.kind);
  }
  const database = await getDb();
  return database.ok ? deleted(database.db, parsed.data) : unavailable(database.error.kind);
}
