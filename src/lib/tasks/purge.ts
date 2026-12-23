// The data purge (module map §4 `purge`; TRV-25, TRV-48): each step calls the purge
// operation of the module that owns the rows (rule 7), one step a chunk, each in a
// transaction of its own, so that an interrupted purge resumes at its next step (TRV-30)
// and a step run again deletes nothing twice (TRV-29). Each area adds its own step on a
// line of its own.
import { z } from 'zod';

import { purgeExpired as purgeSessions } from '@/lib/auth';
import { purgeExpired as purgeDrafts } from '@/lib/drafts';
import { purgeExpired as purgeIncidents } from '@/lib/incidents';
import { purgeExpired as purgeJournal, record } from '@/lib/journal';
import { purgeConsumed } from '@/lib/outbox';
import { getParams } from '@/lib/params';
import { purgeExpired as purgeQuotas, recordDatabaseSize } from '@/lib/quotas';
import { purgeExpired as purgeRuns } from '@/lib/scheduler';
import { purgeValueVersions } from '@/lib/sensitivity';
import { userDay } from '@/lib/time';

import type { Transaction } from '@/lib/db';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

/** What the steps keep: `journal.retentionDays` before `now`, the owner's days in `timeZone`. */
type Retention = Readonly<{ now: EpochMs; retentionDays: number; timeZone: string }>;

/** One step of the purge, in its transaction: the number of rows it deleted. */
type PurgeStep = (tx: Transaction, retention: Retention) => Promise<number>;

const purgeVersions: PurgeStep = async (tx, retention) => purgeValueVersions(tx, retention.now);

/**
 * The day's database size sample (TRV-07, TRV-08), which opens or closes the volume
 * warning; it deletes nothing.
 */
async function sampleDatabaseSize(tx: Transaction, retention: Retention): Promise<number> {
  await recordDatabaseSize(tx, userDay(retention.now, retention.timeZone));
  return 0;
}

// The steps, in their order (module map §4 `purge`, §8 step 8).
const STEPS: readonly PurgeStep[] = [
  // Journal entries past the retention, except those tied to an open incident (TRV-48).
  purgeJournal,
  // Incidents closed for longer than the retention.
  purgeIncidents,
  // Expired drafts, past their own retention.
  purgeDrafts,
  // Sessions past their idle expiry, and login failures outside the observation period.
  purgeSessions,
  // Consumed outbox facts, and unconsumed ones past the retention.
  purgeConsumed,
  // Finished task runs past the retention.
  purgeRuns,
  // Quota-usage periods and size samples past the retention, older activity minutes.
  purgeQuotas,
  // Profile value versions that no tracked case needs any more (CL-SEN-18).
  purgeVersions,
  sampleDatabaseSize,
];

// Where a purge resumes: its next step, and the rows that its earlier steps deleted.
const progressSchema = z.strictObject({
  step: z.int().nonnegative(),
  deleted: z.int().nonnegative(),
});
type Progress = z.infer<typeof progressSchema>;

const START: Progress = { step: 0, deleted: 0 };

/** The progress that `cursor` holds, the start for none. */
const progressOf = (cursor: string | null): Progress =>
  cursor === null ? START : progressSchema.parse(JSON.parse(cursor));

/**
 * Runs the next step of the data purge (module map §4 `purge`; TRV-25, TRV-48), with the
 * retention `journal.retentionDays` and the owner's zone read in its transaction; after the
 * last step, journals what every step deleted in one entry of the run, none when they
 * deleted nothing, which the run's own entry says.
 */
export async function purge(context: TaskContext): Promise<ChunkOutcome> {
  const progress = progressOf(context.cursor);
  const step = STEPS[progress.step];
  if (step === undefined) {
    throw new Error(`The purge has no step ${String(progress.step)} to resume from.`);
  }
  return context.db.transaction(async (tx): Promise<ChunkOutcome> => {
    const params = await getParams(tx);
    const deleted =
      progress.deleted +
      (await step(tx, {
        now: context.now,
        retentionDays: params.get('journal.retentionDays'),
        timeZone: params.get('display.timeZone'),
      }));
    const next = progress.step + 1;
    if (next < STEPS.length) {
      return { kind: 'more', cursor: JSON.stringify({ step: next, deleted }) };
    }
    if (deleted > 0) {
      await record(tx, {
        messageKey: 'data_purged',
        taskRunId: context.runId,
        params: { count: deleted },
      });
    }
    return { kind: 'done', result: 'succeeded' };
  });
}
