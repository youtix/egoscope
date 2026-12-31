// The data purge (module map §4 `purge`; TRV-25, TRV-48): each step calls the purge
// operation of the module that owns the rows (rule 7), one step a chunk, each in a
// transaction of its own, or in those of its operation when it calls an outside service
// (TRV-04), so that an interrupted purge resumes at its next step (TRV-30) and a step run
// again deletes nothing twice (TRV-29). Each area adds its own step on a line of its own.
import { z } from 'zod';

import { purgeExpired as purgeSessions } from '@/lib/auth';
import { purgeRestoreReports } from '@/lib/backups';
import { purgeExpired as purgeDrafts } from '@/lib/drafts';
import { purgeExpired as purgeIncidents } from '@/lib/incidents';
import { purgeExpired as purgeJournal, record } from '@/lib/journal';
import { purgeConsumed } from '@/lib/outbox';
import { getParams } from '@/lib/params';
import { purgeExpired as purgeQuotas, recordDatabaseSize } from '@/lib/quotas';
import { purgeExpired as purgeRuns } from '@/lib/scheduler';
import { purgeValueVersions } from '@/lib/sensitivity';
import { userDay } from '@/lib/time';

import { pruneBackupFiles, purgeLedger, remindExport } from './purge-backups';
import { lot2PurgeSteps } from './purge-lot2';

import type { Transaction } from '@/lib/db';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

/**
 * What the steps keep: `journal.retentionDays` before `now`, the owner's days in `timeZone`;
 * the pass that they run in, whose facts an incident they open emits; and `taskRunId`, the run
 * whose entries a step writes.
 */
type Retention = Readonly<{
  now: EpochMs;
  retentionDays: number;
  timeZone: string;
  passId: string;
  taskRunId: number;
}>;

/** One step of the purge, in its transaction: the number of rows it deleted. */
type PurgeStep = (tx: Transaction, retention: Retention) => Promise<number>;

/**
 * A step that calls an outside service: it runs on the pass's database, since such a call
 * never runs inside a transaction (TRV-04), and its operation opens its own. It gives the
 * number of items it deleted.
 */
type ServiceStep = Readonly<{ outsideTransaction: (context: TaskContext) => Promise<number> }>;

const purgeVersions: PurgeStep = async (tx, retention) => purgeValueVersions(tx, retention.now);

/**
 * The day's database size sample (TRV-07, TRV-08), which opens or closes the volume
 * warning; it deletes nothing.
 */
async function sampleDatabaseSize(tx: Transaction, retention: Retention): Promise<number> {
  await recordDatabaseSize(tx, userDay(retention.now, retention.timeZone));
  return 0;
}

// The steps of Lot 1, in their order (module map §4 `purge`, §8 step 8).
const STEPS: readonly (PurgeStep | ServiceStep)[] = [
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
  // Restore reports past the retention, with the events they listed (CL-TRV-06).
  purgeRestoreReports,
  // The backup prune, outside any transaction (TRV-04, CL-TRV-04): it aligns the register with
  // the listing, which the ledger step reads next.
  { outsideTransaction: pruneBackupFiles },
  // Ledger entries past the fingerprint horizon that no stored backup holds back, none while
  // the register is in doubt (CL-DSN-07); no count (DSN-29).
  purgeLedger,
  // The export reminder, once `backups.exportReminderDays` have passed (TRV-54, CL-TRV-22).
  remindExport,
];

/** The steps of this build, in their order: the Lot 1 steps, then the Lot 2 ones while Lot 2 is active, then the day's size sample, which measures the database after every deletion. */
const stepsOfBuild = (): readonly (PurgeStep | ServiceStep)[] => [
  ...STEPS,
  ...lot2PurgeSteps(),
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

/** The next chunk, from the step after that of `progress`, `deleted` being the sum so far. */
const moreAfter = (progress: Progress, deleted: number): ChunkOutcome => ({
  kind: 'more',
  cursor: JSON.stringify({ step: progress.step + 1, deleted }),
});

/**
 * Runs the next step of the data purge (module map §4 `purge`; TRV-25, TRV-48): in a
 * transaction, with the retention `journal.retentionDays` and the owner's zone read there, or
 * outside any for a step that calls an outside service (TRV-04). After the last step, journals
 * what every step deleted in one entry of the run, none when they deleted nothing, which the
 * run's own entry says.
 */
export async function purge(context: TaskContext): Promise<ChunkOutcome> {
  const progress = progressOf(context.cursor);
  const steps = stepsOfBuild();
  const step = steps[progress.step];
  if (step === undefined) {
    throw new Error(`The purge has no step ${String(progress.step)} to resume from.`);
  }
  if (typeof step !== 'function') {
    // The size sample is the last step, so a service step always has a next one.
    return moreAfter(progress, progress.deleted + (await step.outsideTransaction(context)));
  }
  return context.db.transaction(async (tx): Promise<ChunkOutcome> => {
    const params = await getParams(tx);
    const deleted =
      progress.deleted +
      (await step(tx, {
        now: context.now,
        retentionDays: params.get('journal.retentionDays'),
        timeZone: params.get('display.timeZone'),
        passId: context.passId,
        taskRunId: context.runId,
      }));
    if (progress.step + 1 < steps.length) {
      return moreAfter(progress, deleted);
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
