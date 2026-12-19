// The health of the press sources (COL-40 to COL-44, CL-COL-05, CL-COL-06, CL-COL-24): a
// successful read applies at once, in the transaction of that read (recordReadSuccess); the
// failures apply at the end of the run (finishRun), which needs every source's outcome; a
// gap recorded although the previous run read the source raises "Add a collection time"
// (raiseFeedTooShort). Each change is dated, opens or closes its incident through
// `incidents`, links it to its source, and journals what happened to the source (TRV-42).
// The run calls these operations and writes its reads itself; the barrel exports none.
import 'server-only';

import { eq, max, sql } from 'drizzle-orm';

import { pressSourceDeactivations, pressSourceIncidents, pressSources } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { getParams } from '@/lib/params';
import { now, toEpochMs } from '@/lib/time';

import type { PressSourceRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// A silence period is a number of days of 24 hours between two instants (COL-42).
const DAY_MS = 86_400_000;
// The fewest active sources whose failures all together make one "collection impossible" (CL-COL-05).
const FEWEST_SOURCES_FOR_IMPOSSIBLE = 2;

type HealthStatus = PressSourceRow['healthStatus'];
type SourceIncidentKind = 'press_source_down' | 'press_source_silent' | 'feed_too_short';

/**
 * What the gap test of CL-COL-13 gave at a read: not run (the source's first read, a feed
 * without a dated item), a gap recorded, or no gap.
 */
export type GapTest = 'not_run' | 'gap_recorded' | 'no_gap';

/** A successful read of a source in the run of the pass `passId`: whether it stored a new article. */
export type ReadSuccess = Readonly<{
  pressSourceId: number;
  hasNewArticle: boolean;
  gapTest: GapTest;
  passId: string;
}>;

/**
 * The health of a source after a successful read, and the instant at which the interruption
 * that the read ends began, which the run writes in its read row (`interruption_started_at`),
 * or null when the read ends none (COL-43).
 */
export type ReadHealth = Readonly<{ health: HealthStatus; interruptionStartedAt: EpochMs | null }>;

/** How the read of one source ended in a run: a success, or a failure after its attempts at `readAt`. */
export type SourceOutcome =
  | Readonly<{ pressSourceId: number; outcome: 'success' }>
  | Readonly<{ pressSourceId: number; outcome: 'failure'; readAt: EpochMs }>;

/**
 * The end of a run of the pass `passId`: the outcome of every source it read, one per source
 * (the last, for a source that a resumed run read again), since each outcome counts once.
 */
export type RunEnd = Readonly<{ outcomes: readonly SourceOutcome[]; passId: string }>;

/** The source `pressSourceId`, locked for its change; an unknown one is a bug of the run. */
async function lockedSource(tx: Transaction, pressSourceId: number): Promise<PressSourceRow> {
  const [source] = await tx
    .select()
    .from(pressSources)
    .where(eq(pressSources.id, pressSourceId))
    .for('update');
  if (source === undefined) {
    throw new Error(`No press source has the id ${String(pressSourceId)}.`);
  }
  return source;
}

/** The instant of the last reactivation of the source `pressSourceId`, or null. */
async function lastReactivation(tx: Transaction, pressSourceId: number): Promise<number | null> {
  const [last] = await tx
    .select({ at: max(pressSourceDeactivations.reactivatedAt) })
    .from(pressSourceDeactivations)
    .where(eq(pressSourceDeactivations.pressSourceId, pressSourceId));
  return last?.at?.getTime() ?? null;
}

/**
 * The instant from which a read at `at` counts the source's silence: the latest of its last
 * new article, its first successful read, `at` for a source never read, and its last
 * reactivation (COL-42, CL-COL-06).
 */
async function silenceStart(
  tx: Transaction,
  source: PressSourceRow,
  at: EpochMs,
): Promise<EpochMs> {
  const reactivated = await lastReactivation(tx, source.id);
  const starts = [
    source.lastNewArticleAt?.getTime(),
    source.firstSuccessfulReadAt?.getTime() ?? at,
  ];
  return toEpochMs(Math.max(...starts.filter((start) => start !== undefined), reactivated ?? 0));
}

/** The silence period of the source in milliseconds: its own, else `collection.silencePeriodDays`. */
async function silencePeriodMs(tx: Transaction, source: PressSourceRow): Promise<number> {
  if (source.silencePeriodDays !== null) {
    return source.silencePeriodDays * DAY_MS;
  }
  const params = await getParams(tx);
  return params.get('collection.silencePeriodDays') * DAY_MS;
}

/** Opens the incident of `cause` and links it to its source, once per cause. */
async function openForSource(
  tx: Transaction,
  cause: Readonly<{ kind: SourceIncidentKind; pressSourceId: number }>,
  passId: string,
): Promise<void> {
  const { pressSourceId } = cause;
  const incidentId = await open(tx, cause, passId);
  if (incidentId !== null) {
    await tx.insert(pressSourceIncidents).values({ incidentId, pressSourceId });
  }
}

/**
 * When the interruption that a successful read ends began: a down source's first failed
 * run, or the time it went down if its streak is lost; a silent source's silence start when
 * the read brings a new article (COL-43, CL-COL-06).
 */
function interruptionOf(
  source: PressSourceRow,
  success: ReadSuccess,
  silence: EpochMs,
): EpochMs | null {
  if (source.healthStatus === 'down') {
    return toEpochMs((source.failureStreakStartedAt ?? source.healthStatusChangedAt).getTime());
  }
  return source.healthStatus === 'silent' && success.hasNewArticle ? silence : null;
}

/** What a successful read changed, for its incidents and its journal. */
type ReadChange = Readonly<{
  source: PressSourceRow;
  success: ReadSuccess;
  health: HealthStatus;
  silence: EpochMs;
  interruptionStartedAt: EpochMs | null;
  at: EpochMs;
}>;

/** Ends the down or silent state that a successful read leaves, and journals the interruption it ends. */
async function endInterruption(tx: Transaction, change: ReadChange): Promise<void> {
  const { source, success, health, interruptionStartedAt, at } = change;
  const { pressSourceId, passId } = success;
  const duration = at - (interruptionStartedAt ?? at);
  if (source.healthStatus === 'down') {
    await close(tx, { kind: 'press_source_down', pressSourceId }, passId);
    await record(tx, {
      messageKey: 'press_source_read_again',
      pressSourceId,
      params: { duration },
    });
  }
  if (health !== 'silent' && source.healthStatus === 'silent') {
    await close(tx, { kind: 'press_source_silent', pressSourceId }, passId);
  }
  if (interruptionStartedAt !== null && source.healthStatus === 'silent') {
    await record(tx, {
      messageKey: 'press_source_articles_again',
      pressSourceId,
      params: { duration },
    });
  }
}

/** Opens the silent-source warning of a source that becomes silent, and closes the gap warning of a read without a gap. */
async function settleWarnings(tx: Transaction, change: ReadChange): Promise<void> {
  const { source, success } = change;
  const { pressSourceId, passId } = success;
  if (change.health === 'silent' && source.healthStatus !== 'silent') {
    await openForSource(tx, { kind: 'press_source_silent', pressSourceId }, passId);
    await record(tx, {
      messageKey: 'press_source_went_silent',
      pressSourceId,
      params: { since: change.silence },
    });
  }
  if (success.gapTest === 'no_gap') {
    await close(tx, { kind: 'feed_too_short', pressSourceId }, passId);
  }
}

/**
 * Applies a successful read of a source at once, in the caller's transaction `tx`, that of
 * the read: it ends any failure streak, dates the first, last and new-article reads, and
 * the health becomes silent when the read brings no new article and the source's silence
 * period (its own, else `collection.silencePeriodDays`, in days of 24 hours) has passed
 * since the latest of its last new article, first successful read and last reactivation,
 * and working otherwise (COL-40, COL-42, CL-COL-06). Leaving down closes "Press source down"
 * and journals the interruption from the first failed run (COL-43); leaving silent with a
 * new article closes "Silent press source" and journals the time without one; becoming
 * silent opens it, linked to the source, and journals its invitation to check the address
 * (COL-42, CA-COL-18); a read whose gap test recorded no gap closes "Add a collection time"
 * (CL-COL-24). Each change of health is dated. Returns the health and the instant at which
 * the interruption that the read ends began, for the run's read row.
 */
export async function recordReadSuccess(
  tx: Transaction,
  success: ReadSuccess,
): Promise<ReadHealth> {
  const at = now();
  const source = await lockedSource(tx, success.pressSourceId);
  const silence = await silenceStart(tx, source, at);
  const isSilent = !success.hasNewArticle && at - silence >= (await silencePeriodMs(tx, source));
  const health: HealthStatus = isSilent ? 'silent' : 'working';
  const interruptionStartedAt = interruptionOf(source, success, silence);
  await tx
    .update(pressSources)
    .set({
      ...(health !== source.healthStatus && {
        healthStatus: health,
        healthStatusChangedAt: new Date(at),
      }),
      firstSuccessfulReadAt: source.firstSuccessfulReadAt ?? new Date(at),
      lastSuccessfulReadAt: new Date(at),
      ...(success.hasNewArticle && { lastNewArticleAt: new Date(at) }),
      consecutiveFailedRuns: 0,
      failureStreakStartedAt: null,
    })
    .where(eq(pressSources.id, source.id));
  const change = { source, success, health, silence, interruptionStartedAt, at };
  await endInterruption(tx, change);
  await settleWarnings(tx, change);
  return { health, interruptionStartedAt };
}

/**
 * Counts the failed read `failure` in its source's streak, which starts at its first failed
 * run, and makes the source down once the streak reaches `threshold` runs: dated, "Press
 * source down" opened and linked to it, "Silent press source" closed, and the journal says
 * since when its articles are not collected and what to do (COL-41, CA-COL-17, CA-TRV-13).
 */
async function countFailure(
  tx: Transaction,
  failure: Readonly<{ pressSourceId: number; readAt: EpochMs }>,
  { threshold, passId }: Readonly<{ threshold: number; passId: string }>,
): Promise<void> {
  const streakStart = new Date(failure.readAt).toISOString();
  const [source] = await tx
    .update(pressSources)
    .set({
      consecutiveFailedRuns: sql`${pressSources.consecutiveFailedRuns} + 1`,
      failureStreakStartedAt: sql`coalesce(${pressSources.failureStreakStartedAt}, ${streakStart}::timestamptz)`,
    })
    .where(eq(pressSources.id, failure.pressSourceId))
    .returning({
      failedRuns: pressSources.consecutiveFailedRuns,
      health: pressSources.healthStatus,
      // Set by the same statement, so never null here.
      streakStartedAt: sql<Date>`${pressSources.failureStreakStartedAt}`.mapWith(
        pressSources.failureStreakStartedAt,
      ),
    });
  if (source === undefined) {
    throw new Error(`No press source has the id ${String(failure.pressSourceId)}.`);
  }
  if (source.failedRuns < threshold || source.health === 'down') {
    return;
  }
  const { pressSourceId } = failure;
  await tx
    .update(pressSources)
    .set({ healthStatus: 'down', healthStatusChangedAt: new Date(now()) })
    .where(eq(pressSources.id, pressSourceId));
  await close(tx, { kind: 'press_source_silent', pressSourceId }, passId);
  await openForSource(tx, { kind: 'press_source_down', pressSourceId }, passId);
  await record(tx, {
    messageKey: 'press_source_went_down',
    pressSourceId,
    params: { since: toEpochMs(source.streakStartedAt.getTime()), runCount: source.failedRuns },
  });
}

/**
 * Applies the failures of a run at its end, in the caller's transaction `tx`, its last
 * chunk, before the scheduler dates its end. When at least two sources were read and every
 * one failed, "Collection impossible" opens or stays open, and no streak counts the run nor
 * any health changes (COL-44, CA-COL-19, CL-COL-05). Otherwise a run with a successful read
 * closes "Collection impossible", which then lasted from its opening to this run's end, and
 * each failure counts in its source's streak, `collection.failedRunsBeforeDown` failed runs
 * in a row making the source down (COL-41, CA-COL-17, CA-TRV-13); with one active source,
 * COL-41 alone applies. `outcomes` holds every source the run read, a resumed run included,
 * since the run's read rows are not read back.
 */
export async function finishRun(tx: Transaction, { outcomes, passId }: RunEnd): Promise<void> {
  const failures = outcomes.filter((read) => read.outcome === 'failure');
  if (outcomes.length >= FEWEST_SOURCES_FOR_IMPOSSIBLE && failures.length === outcomes.length) {
    await open(tx, { kind: 'collection_impossible' }, passId);
    return;
  }
  if (failures.length < outcomes.length) {
    await close(tx, { kind: 'collection_impossible' }, passId);
  }
  const params = await getParams(tx);
  const threshold = params.get('collection.failedRunsBeforeDown');
  for (const failure of failures) {
    await countFailure(tx, failure, { threshold, passId });
  }
}

/**
 * Opens the "Add a collection time" warning of the source `pressSourceId`, linked to it, in
 * the caller's transaction `tx`, when the run recorded a gap although the source's previous
 * successful read was in the previous run (CL-COL-13); never notified (CL-TEL-17), it closes
 * at a later read whose gap test records no gap, and a later such gap opens it again
 * (CL-COL-24). Nothing happens while it is open.
 */
export async function raiseFeedTooShort(
  tx: Transaction,
  { pressSourceId, passId }: Readonly<{ pressSourceId: number; passId: string }>,
): Promise<void> {
  await openForSource(tx, { kind: 'feed_too_short', pressSourceId }, passId);
}
