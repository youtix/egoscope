// The backup as a scheduled task (module map §4 `backup`; TRV-50, TRV-31, TRV-33, CL-TRV-04):
// the handler of the weekly runs and of those the owner asks for, one backup a run.
import { backupStorage } from '@/lib/backup-storage';
import { runBackup } from '@/lib/backups';
import { getDirectDb } from '@/lib/db';

import type { BackupRequest } from '@/lib/backups';
import type { ChunkOutcome, TaskContext, TaskRunTrigger } from '@/lib/scheduler';

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

/** The kind that the register gives the backup of a run: at its weekly time, or asked for by hand. */
function kindOf(trigger: TaskRunTrigger): BackupRequest['kind'] {
  switch (trigger) {
    case 'scheduled': {
      return 'weekly';
    }
    case 'on_demand': {
      return 'manual';
    }
  }
}

/**
 * Makes one backup through the direct connection, whole, in one chunk (module map §4 `backup`;
 * TRV-50, CL-TRV-04): `weekly` for a scheduled run, `manual` for one that the owner asked for
 * (TRV-33). A stored backup ends the run as succeeded even when its rotation left the register
 * in doubt, which has an incident of its own; a failed one, whatever its cause, or a database
 * that is not configured ends it as failed, and the scheduler's catch-up run then makes the
 * backup again whole (TRV-31). It records nothing itself: `runBackup` records the attempt, its
 * incident and its journal entry, and the scheduler the run.
 */
export async function runBackupTask(context: TaskContext): Promise<ChunkOutcome> {
  const direct = await getDirectDb();
  if (!direct.ok) {
    return FAILED;
  }
  const outcome = await runBackup(direct.db, {
    kind: kindOf(context.trigger),
    storage: backupStorage(),
    // The port stops a call at the deadline by itself and nothing in a pass stops a run early,
    // so the signal is one that nothing aborts.
    context: { deadline: context.budget.endsAt, signal: new AbortController().signal },
    taskRunId: context.runId,
    passId: context.passId,
  });
  return outcome.ok ? SUCCEEDED : FAILED;
}
