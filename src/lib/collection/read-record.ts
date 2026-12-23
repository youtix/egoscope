// The read of one source in a collection run, recorded (COL-09, COL-13, COL-15, COL-41,
// COL-45 to COL-48, CL-COL-04, CL-COL-09, CL-COL-13, CL-COL-19, TRV-41): the reads of its
// stored address outside any transaction, then ONE transaction that writes the whole read,
// so that a crash leaves either all of it or nothing of it.
import 'server-only';

import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';

import { collectionSourceReads, pressSourceDeactivations, pressSources } from '@/lib/db';
import { record } from '@/lib/journal';
import { now, toEpochMs } from '@/lib/time';

import { raiseFeedTooShort, recordReadSuccess } from './health';
import { isFeedTooShort, testGap } from './read-gap';
import { recordItems } from './read-items';
import { readFeed } from './source-read';

import type { SourceOutcome } from './health';
import type { CollectionSourceReadRow, PressSourceRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { Feed, PressFeeds, PressFeedsErrorKind } from '@/lib/press-feeds';
import type { EpochMs } from '@/lib/time';

type FailureReason = NonNullable<CollectionSourceReadRow['failureReason']>;

/**
 * The reason a failed read stores for the port's error: the kinds keep their names, but an
 * error status is an `error_response` (COL-41, COL-48).
 */
const failureReasonOf = (kind: PressFeedsErrorKind): FailureReason =>
  kind === 'http_error' ? 'error_response' : kind;

/** An active source as the run reads it. */
export type RunSource = Pick<
  PressSourceRow,
  'id' | 'outletName' | 'feedUrl' | 'language' | 'outletTimeZone'
>;

/**
 * The run that reads a source: its row and pass, the start from which it measures the time
 * since R, the maximum age in force then, the parameters, the end of its budget, before
 * which every read's deadline falls, and its calls' signal (CL-COL-04, TRV-30).
 */
export type SourceRun = Readonly<{
  runId: number;
  passId: string;
  startedAt: EpochMs;
  maxAgeMs: number;
  params: ParamReader;
  endsAt: EpochMs;
  signal: AbortSignal;
}>;

/**
 * What the run's last read also writes in its transaction, given the source's outcome: the
 * health of the run's failures (`health.finishRun`), so that the read and that health
 * commit together (COL-15, COL-41).
 */
export type RunFinish = (tx: Transaction, outcome: SourceOutcome) => Promise<void>;

/** A source to read in a run, and what its read also writes when it is the run's last. */
export type SourceToCollect = Readonly<{
  source: RunSource;
  run: SourceRun;
  finish: RunFinish | null;
}>;

/** A source with its run, the instant at which its reads ended, and its read's finish. */
type ReadContext = SourceToCollect & Readonly<{ readAt: EpochMs }>;

/** The source's latest deactivation period that a reactivation ended, and whether a read came since. */
async function lastPeriod(tx: Transaction, pressSourceId: number) {
  const reactivatedAt = sql<Date>`${pressSourceDeactivations.reactivatedAt}`.mapWith(
    pressSourceDeactivations.reactivatedAt,
  );
  const [period] = await tx
    .select({
      deactivatedAt: pressSourceDeactivations.deactivatedAt,
      reactivatedAt,
      readSince: sql<boolean>`exists (select 1 from ${collectionSourceReads} where ${collectionSourceReads.pressSourceId} = ${pressSourceId} and ${collectionSourceReads.readAt} >= ${pressSourceDeactivations.reactivatedAt})`,
    })
    .from(pressSourceDeactivations)
    .where(
      and(
        eq(pressSourceDeactivations.pressSourceId, pressSourceId),
        isNotNull(pressSourceDeactivations.reactivatedAt),
      ),
    )
    .orderBy(desc(pressSourceDeactivations.reactivatedAt))
    .limit(1);
  return period;
}

type Period = NonNullable<Awaited<ReturnType<typeof lastPeriod>>>;

/**
 * The uncollected period that the first read after a reactivation writes, with the
 * deactivation and reactivation instants, the read's columns empty otherwise (COL-09, CL-COL-04).
 */
const uncollectedPeriod = (period: Period | undefined) =>
  period === undefined || period.readSince
    ? { uncollectedPeriodStartAt: null, uncollectedPeriodEndAt: null }
    : {
        uncollectedPeriodStartAt: period.deactivatedAt,
        uncollectedPeriodEndAt: period.reactivatedAt,
      };

/**
 * Keeps on the source, as its proposed address, what the address just read announces
 * (CL-COL-19): `movedTo`, the address of a permanent redirect, or none, which clears a
 * proposal that the feed no longer announces. Its version moves too, since the press-sources
 * screen shows the proposal, and a new proposal is journaled, both only when the proposal
 * changes (CL-COL-27): a read that finds the same again writes nothing on the source, which
 * would make the owner's open form stale. A source whose address the owner changed since the
 * run listed it keeps what that change left.
 */
async function updateProposal(
  tx: Transaction,
  { id, feedUrl }: RunSource,
  movedTo: string | null,
): Promise<void> {
  const changesProposal = sql`${pressSources.proposedFeedUrl} is distinct from ${movedTo}`;
  const changed = await tx
    .update(pressSources)
    .set({ proposedFeedUrl: movedTo, rowVersion: sql`${pressSources.rowVersion} + 1` })
    .where(and(eq(pressSources.id, id), eq(pressSources.feedUrl, feedUrl), changesProposal))
    .returning({ id: pressSources.id });
  if (movedTo !== null && changed.length > 0) {
    await record(tx, { messageKey: 'press_feed_moved', pressSourceId: id });
  }
}

/** R of CL-COL-04, the later of the last successful read and the last reactivation; null before a first successful read. */
async function referenceInstant(
  tx: Transaction,
  pressSourceId: number,
  period: Period | undefined,
): Promise<EpochMs | null> {
  const [source] = await tx
    .select({ lastReadAt: pressSources.lastSuccessfulReadAt })
    .from(pressSources)
    .where(eq(pressSources.id, pressSourceId));
  const lastReadAt = source?.lastReadAt ?? null;
  if (lastReadAt === null) {
    return null;
  }
  const reactivatedAt = period?.reactivatedAt.getTime() ?? lastReadAt.getTime();
  return toEpochMs(Math.max(lastReadAt.getTime(), reactivatedAt));
}

/**
 * R when catch-up applies to a read of the run `run`: the time from R to the run's start
 * exceeds the maximum age in force then (COL-45, CL-COL-04); null otherwise.
 */
const catchUpReference = (referenceAt: EpochMs | null, run: SourceRun): EpochMs | null =>
  referenceAt !== null && run.startedAt - referenceAt > run.maxAgeMs ? referenceAt : null;

/** Gives the outcome of a read written in `tx`, once its `finish`, if any, is written there too. */
async function finished(
  tx: Transaction,
  finish: RunFinish | null,
  outcome: SourceOutcome,
): Promise<SourceOutcome> {
  await finish?.(tx, outcome);
  return outcome;
}

/** Writes a successful read and all it brings, in one transaction, in the order of `collectSource`. */
async function recordSuccess(
  db: Database,
  { source, run, readAt, finish }: ReadContext,
  { feed, movedTo, attempts }: Readonly<{ feed: Feed; movedTo: string | null; attempts: number }>,
): Promise<SourceOutcome> {
  return db.transaction(async (tx) => {
    const period = await lastPeriod(tx, source.id);
    const referenceAt = await referenceInstant(tx, source.id, period);
    const caughtUpFrom = catchUpReference(referenceAt, run);
    const counters = await recordItems(tx, feed.items, {
      source,
      taskRunId: run.runId,
      collectedAt: readAt,
      params: run.params,
      admittedAgeMs: run.maxAgeMs + (caughtUpFrom === null ? 0 : run.startedAt - caughtUpFrom),
    });
    const gapTest = await testGap(tx, {
      pressSourceId: source.id,
      items: feed.items,
      outletZone: source.outletTimeZone,
      referenceAt,
      taskRunId: run.runId,
      readAt,
    });
    const passOf = { pressSourceId: source.id, passId: run.passId };
    const hasNewArticle = counters.newArticles > 0;
    const health = await recordReadSuccess(tx, { ...passOf, hasNewArticle, gapTest });
    if (gapTest === 'gap_recorded' && (await isFeedTooShort(tx, passOf))) {
      await raiseFeedTooShort(tx, passOf);
    }
    const { interruptionStartedAt } = health;
    await tx.insert(collectionSourceReads).values({
      taskRunId: run.runId,
      pressSourceId: source.id,
      readAt: new Date(readAt),
      feedUrlRead: source.feedUrl,
      outcome: 'success',
      readAttempts: attempts,
      ...counters,
      catchUpReferenceAt: caughtUpFrom === null ? null : new Date(caughtUpFrom),
      permanentRedirectUrl: movedTo,
      ...uncollectedPeriod(period),
      interruptionStartedAt:
        interruptionStartedAt === null ? null : new Date(interruptionStartedAt),
    });
    await updateProposal(tx, source, movedTo);
    return finished(tx, finish, { pressSourceId: source.id, outcome: 'success' });
  });
}

/** Writes a failed read and its journal entry, in one transaction (COL-41, TRV-41, CL-TRV-31). */
async function recordFailure(
  db: Database,
  { source, run, readAt, finish }: ReadContext,
  {
    error,
    attempts,
  }: Readonly<{ error: Readonly<{ kind: PressFeedsErrorKind }>; attempts: number }>,
): Promise<SourceOutcome> {
  return db.transaction(async (tx) => {
    const period = await lastPeriod(tx, source.id);
    await tx.insert(collectionSourceReads).values({
      taskRunId: run.runId,
      pressSourceId: source.id,
      readAt: new Date(readAt),
      feedUrlRead: source.feedUrl,
      outcome: 'failure',
      failureReason: failureReasonOf(error.kind),
      readAttempts: attempts,
      ...uncollectedPeriod(period),
    });
    await record(tx, {
      messageKey: 'service_call_failed',
      params: { service: 'news_feeds' },
      technicalDetails: { service: 'news_feeds', errorCode: error.kind },
    });
    return finished(tx, finish, { pressSourceId: source.id, outcome: 'failure', readAt });
  });
}

/**
 * Reads and records the source `source` in the run `run` (COL-13, COL-15, CL-COL-09): first
 * up to `collection.readAttempts` reads of its stored address, never a proposed one, outside
 * any transaction; then one transaction. For a success, in this order: R, the later of the
 * source's last successful read and its last reactivation, none before its first successful
 * read; catch-up when the time from R to the run's start exceeds the maximum age in force
 * then, the admitted age becoming that age plus that time (COL-45, CL-COL-04); the items
 * (`recordItems`); the gap test from R (`testGap`); the source's health (`recordReadSuccess`);
 * "Add a collection time" when the gap shows a feed too short (`isFeedTooShort`); the read's
 * row, with its counters, its reads, R when catch-up applied, the permanent redirect, the
 * uncollected period of the first read after a reactivation, and the interruption it ends
 * (COL-48); then the source's proposed address, that of the redirect or none (CL-COL-19). For
 * a failure, which leaves the proposal as it is: the read's row, with its reason, its reads
 * and the uncollected period, and one `service_call_failed` entry with the kind of the last
 * error. Last, for the run's last
 * read, its `finish`, after which the incidents of the run's end open. Gives the source's
 * outcome, for `health.finishRun`.
 */
export async function collectSource(
  db: Database,
  feeds: PressFeeds,
  { source, run, finish }: SourceToCollect,
): Promise<SourceOutcome> {
  const reads = await readFeed(db, feeds, {
    url: source.feedUrl,
    endsAt: run.endsAt,
    signal: run.signal,
    attempts: run.params.get('collection.readAttempts'),
  });
  const context = { source, run, finish, readAt: now() };
  return reads.ok ? recordSuccess(db, context, reads) : recordFailure(db, context, reads);
}
