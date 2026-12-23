import { randomUUID } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articles,
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  incidents,
  journalEntries,
  journalTechnicalDetails,
  outboxFacts,
  pressSources,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { getParams } from '@/lib/params';
import { createFakePressFeeds } from '@/lib/press-feeds';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertDeactivation,
  insertPressSource,
  insertSourceRead,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import fixtures from '@data/fixtures/collection/run-feeds.json';

import { run as journalOfRun } from './collection-journal';
import { collectSource } from './read-record';

import type { RunFinish } from './read-record';
import type { Database } from '@/lib/db';
import type { FakeFeed, FakePressFeeds } from '@/lib/press-feeds';

vi.mock(import('node:timers/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  setTimeout: vi.fn(),
}));

// The instant of the reads, 23:00 in Paris, from which the fixture's items are dated.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_AGE_MS = 3 * DAY_MS;
const FEED = 'https://ridgeway.example.test/feed.xml';
const MOVED = 'https://ridgeway.example.test/moved.xml';
const MOVED_AGAIN = 'https://ridgeway.example.test/moved-again.xml';
const ITEM = { link: 'https://ridgeway.example.test/a/1', title: 'Ridgeway wins again' };
const UNREACHABLE = { kind: 'unreachable' } as const;
// One error for each read that the parameter allows by default.
const EVERY_READ_FAILS = [UNREACHABLE, UNREACHABLE, UNREACHABLE];
const ago = (durationMs: number): Date => new Date(AT - durationMs);
const publishedAgo = (durationMs: number) => ({
  link: `https://ridgeway.example.test/a/${String(durationMs)}`,
  title: `Ridgeway story ${String(durationMs)}`,
  published: ago(durationMs).toISOString(),
});

describe('the read of a source, recorded', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let feeds: FakePressFeeds;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    feeds = createFakePressFeeds();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A source of the feed `feed` at FEED, last read successfully `lastReadAgo` before AT, or never. */
  async function sourceOf(feed: FakeFeed, lastReadAgo: number | null = null) {
    feeds.publish(FEED, feed);
    const lastRead = lastReadAgo === null ? null : ago(lastReadAgo);
    const overrides = {
      feedUrl: FEED,
      firstSuccessfulReadAt: lastRead,
      lastSuccessfulReadAt: lastRead,
    };
    return insertPressSource(db, { overrides });
  }

  /** Collects `source` in a new run started `startedAgo` before AT, and gives its read row. */
  async function collect(
    source: Awaited<ReturnType<typeof sourceOf>>,
    startedAgo = 0,
    finish: RunFinish | null = null,
  ) {
    const startedAt = ago(startedAgo);
    const row = await insertCollectionRun(db, { overrides: { passId: randomUUID(), startedAt } });
    const run = {
      runId: row.id,
      passId: row.passId ?? '',
      startedAt: toEpochMs(startedAt.getTime()),
      maxAgeMs: MAX_AGE_MS,
      params: await getParams(db),
      endsAt: toEpochMs(AT + DAY_MS),
      signal: new AbortController().signal,
    };
    const outcome = await collectSource(db, feeds, { source, run, finish });
    const [read] = await db
      .select()
      .from(collectionSourceReads)
      .where(eq(collectionSourceReads.taskRunId, row.id));
    return { outcome, read, runId: row.id, passId: row.passId };
  }

  /** The read row of `source` collected in a new run started `startedAgo` before AT. */
  async function readOf(source: Awaited<ReturnType<typeof sourceOf>>, startedAgo = 0) {
    const { read } = await collect(source, startedAgo);
    return read;
  }

  const entries = async (messageKey: string) =>
    db
      .select({ params: journalEntries.messageParams, sourceId: journalEntries.lot2ObjectId })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, messageKey));

  const proposals = async () =>
    db
      .select({
        url: pressSources.feedUrl,
        proposed: pressSources.proposedFeedUrl,
        version: pressSources.rowVersion,
      })
      .from(pressSources)
      .orderBy(asc(pressSources.id));

  const movesSoFar = async () => ({
    sources: await proposals(),
    moved: await entries('press_feed_moved'),
  });

  /** A source whose stored address FEED moved to MOVED, which serves one item. */
  async function movedSource() {
    const source = await sourceOf({ items: [] });
    feeds.move(FEED, MOVED);
    feeds.publish(MOVED, { items: [ITEM] });
    return source;
  }

  it('[COL-48] [COL-15] [CL-COL-19] reads the stored address, writes the redirect on the read and proposes its address on the source', async () => {
    const source = await movedSource();
    // A withdrawn source of the same address keeps its own proposal and its version.
    const withdrawn = { activationStatus: 'withdrawn' as const, withdrawnAt: ago(DAY_MS) };
    const otherProposal = { feedUrl: FEED, proposedFeedUrl: MOVED_AGAIN, rowVersion: 4 };
    await insertPressSource(db, { overrides: { ...withdrawn, ...otherProposal } });
    const { outcome, read } = await collect(source);
    expect(outcome).toStrictEqual({ pressSourceId: source.id, outcome: 'success' });
    expect(read).toMatchObject({
      feedUrlRead: FEED,
      permanentRedirectUrl: MOVED,
      outcome: 'success',
      readAttempts: 1,
      itemsRead: 1,
      newArticles: 1,
    });
    expect(await movesSoFar()).toStrictEqual({
      sources: [
        { url: FEED, proposed: MOVED, version: source.rowVersion + 1 },
        { url: FEED, proposed: MOVED_AGAIN, version: 4 },
      ],
      moved: [{ params: {}, sourceId: source.id }],
    });
  });

  it('[COL-15] [CL-COL-19] writes nothing on the source when it finds the same redirect again, and proposes a new address once', async () => {
    const source = await movedSource();
    await collect(source);
    const again = await readOf(source);
    expect(again).toMatchObject({ feedUrlRead: FEED, permanentRedirectUrl: MOVED });
    const proposal = (proposed: string, moves: number) => ({
      sources: [{ url: FEED, proposed, version: source.rowVersion + moves }],
      moved: Array.from({ length: moves }, () => ({ params: {}, sourceId: source.id })),
    });
    expect(await movesSoFar()).toStrictEqual(proposal(MOVED, 1));
    feeds.move(FEED, MOVED_AGAIN);
    feeds.publish(MOVED_AGAIN, { items: [ITEM] });
    await collect(source);
    expect(await movesSoFar()).toStrictEqual(proposal(MOVED_AGAIN, 2));
  });

  it('[COL-48] [COL-41] [COL-13] records a source whose every read failed, dated at its read, with the last reason and one journal entry, and no health change yet', async () => {
    const source = await sourceOf({ items: [ITEM] });
    feeds.failNext(FEED, [
      { kind: 'unreachable' },
      { kind: 'unreachable' },
      { kind: 'http_error', status: 503 },
    ]);
    // The run started an hour before the read: the outcome dates the read, not the run.
    const { outcome, read } = await collect(source, HOUR_MS);
    expect(outcome).toStrictEqual({ pressSourceId: source.id, outcome: 'failure', readAt: AT });
    expect(read).toMatchObject({
      readAt: new Date(AT),
      feedUrlRead: FEED,
      outcome: 'failure',
      failureReason: 'error_response',
      readAttempts: 3,
      itemsRead: 0,
      newArticles: 0,
      uncollectedPeriodStartAt: null,
    });
    const failed = await db
      .select({ params: journalEntries.messageParams, details: journalTechnicalDetails.details })
      .from(journalEntries)
      .innerJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .where(eq(journalEntries.messageKey, 'service_call_failed'));
    expect(failed).toStrictEqual([
      {
        params: { service: 'news_feeds' },
        details: { service: 'news_feeds', errorCode: 'http_error' },
      },
    ]);
    const [health] = await db.select().from(pressSources);
    expect(health).toMatchObject({
      healthStatus: 'never_read',
      consecutiveFailedRuns: 0,
      lastSuccessfulReadAt: null,
    });
  });

  it('[COL-13] [COL-48] [CL-COL-09] records a read that a retry saved as a success dated at its read, with its reads, and journals no failure', async () => {
    const source = await sourceOf({ items: [ITEM] });
    feeds.failNext(FEED, [{ kind: 'requires_identification' }]);
    // The run started an hour before the read: the row dates the read, not the run.
    const { read } = await collect(source, HOUR_MS);
    expect(read).toMatchObject({
      outcome: 'success',
      failureReason: null,
      readAt: new Date(AT),
      readAttempts: 2,
      newArticles: 1,
      permanentRedirectUrl: null,
      interruptionStartedAt: null,
    });
    expect(await entries('service_call_failed')).toStrictEqual([]);
    const [health] = await db.select().from(pressSources);
    expect(health).toMatchObject({
      lastSuccessfulReadAt: new Date(AT),
      lastNewArticleAt: new Date(AT),
    });
  });

  it('[CL-COL-19] [CL-COL-27] clears the proposal once the stored address no longer redirects, moving the version once, and keeps it through a failed read', async () => {
    const source = await movedSource();
    await collect(source);
    const moved = [{ params: {}, sourceId: source.id }];
    const proposed = { url: FEED, proposed: MOVED, version: source.rowVersion + 1 };
    feeds.failNext(FEED, EVERY_READ_FAILS);
    await collect(source);
    expect(await movesSoFar()).toStrictEqual({ sources: [proposed], moved });
    // The outlet serves its feed at the old address again.
    feeds = createFakePressFeeds();
    feeds.publish(FEED, { items: [] });
    const cleared = { url: FEED, proposed: null, version: source.rowVersion + 2 };
    expect(await readOf(source)).toMatchObject({ outcome: 'success', permanentRedirectUrl: null });
    expect(await movesSoFar()).toStrictEqual({ sources: [cleared], moved });
    // Neither a redirect nor a proposal: nothing is written on the source.
    await collect(source);
    expect(await movesSoFar()).toStrictEqual({ sources: [cleared], moved });
  });

  it('[CL-COL-19] proposes nothing on a source whose address the owner changed since the run listed it', async () => {
    const source = await movedSource();
    const accepted = { feedUrl: MOVED, feedUrlKey: MOVED, rowVersion: source.rowVersion + 1 };
    await db.update(pressSources).set(accepted).where(eq(pressSources.id, source.id));
    expect(await readOf(source)).toMatchObject({ feedUrlRead: FEED, permanentRedirectUrl: MOVED });
    expect(await movesSoFar()).toStrictEqual({
      sources: [{ url: MOVED, proposed: null, version: accepted.rowVersion }],
      moved: [],
    });
  });

  // Dated in the future, the known item also counts as an anomaly, which brings no article.
  it.each([
    { kind: 'known', item: publishedAgo(-HOUR_MS), counts: { duplicates: 1, dateAnomalies: 1 } },
    { kind: 'too old', item: publishedAgo(4 * DAY_MS), counts: { tooOld: 1 } },
    {
      kind: 'in another language',
      item: { ...publishedAgo(HOUR_MS), language: 'de' },
      counts: { unsupportedLanguage: 1 },
    },
  ])(
    '[COL-42] [CA-COL-18] dates no new article and lets the source fall silent at a read whose one item is $kind',
    async ({ item, counts }) => {
      const source = await sourceOf({ items: [publishedAgo(-HOUR_MS)] }, DAY_MS);
      await collect(source);
      const quiet = { silencePeriodDays: 1, lastNewArticleAt: ago(DAY_MS) };
      await db.update(pressSources).set(quiet).where(eq(pressSources.id, source.id));
      feeds.publish(FEED, { items: [item] });
      expect(await readOf(source)).toMatchObject({ itemsRead: 1, newArticles: 0, ...counts });
      const [health] = await db.select().from(pressSources);
      expect(health).toMatchObject({ healthStatus: 'silent', lastNewArticleAt: ago(DAY_MS) });
    },
  );

  it('[CL-COL-04] takes R from the last successful read when it is later than the last reactivation', async () => {
    const source = await sourceOf({ items: [publishedAgo(4 * DAY_MS)] }, DAY_MS);
    await insertDeactivation(db, {
      pressSourceId: source.id,
      overrides: { deactivatedAt: ago(20 * DAY_MS), reactivatedAt: ago(15 * DAY_MS) },
    });
    const read = await readOf(source);
    expect(read).toMatchObject({ catchUpReferenceAt: null, tooOld: 1, newArticles: 0 });
  });

  it('[COL-45] [COL-46] [COL-47] [CA-COL-20] [CL-COL-07] [CL-COL-13] after six days without collection, stores four days of items, records the gap from R without the warning and marks the run with catch-up', async () => {
    const source = await sourceOf(fixtures.feeds.fourDays, 6 * DAY_MS);
    // The previous pass read the source; the occurrences since were missed, so the gap
    // shows no feed too short (COL-46).
    const previousPass = { passId: randomUUID(), startedAt: ago(6 * DAY_MS) };
    const previous = await insertCollectionRun(db, { overrides: previousPass });
    const lastRead = { readAt: ago(6 * DAY_MS) };
    await insertSourceRead(db, {
      taskRunId: previous.id,
      pressSourceId: source.id,
      overrides: lastRead,
    });
    const missed = { task: 'news-collection', dueAt: toEpochMs(AT - 3 * DAY_MS) } as const;
    await db.transaction(async (tx) =>
      record(tx, { messageKey: 'task_run_missed', params: missed }),
    );
    const { read, runId } = await collect(source);
    expect(read).toMatchObject({
      itemsRead: 4,
      newArticles: 4,
      tooOld: 0,
      catchUpReferenceAt: ago(6 * DAY_MS),
    });
    const gaps = await db
      .select({ start: collectionGaps.gapStartAt, end: collectionGaps.gapEndAt })
      .from(collectionGaps);
    expect(gaps).toStrictEqual([{ start: ago(6 * DAY_MS), end: new Date(Date.UTC(2026, 10, 17)) }]);
    const journal = await journalOfRun(db, runId);
    expect(journal).toMatchObject({
      withCatchUp: true,
      catchUp: [
        { pressSourceId: source.id, outletName: source.outletName, admittedAgeMs: 9 * DAY_MS },
      ],
    });
    const warning = await db.select().from(incidents).where(eq(incidents.kind, 'feed_too_short'));
    expect(warning).toStrictEqual([]);
  });

  it('[COL-46] [COL-42] [CL-COL-13] opens the warnings of a read under the run’s pass: a source silent, and a feed too short after the previous pass read it, which an undated feed leaves open', async () => {
    // A dated item without a title is not stored, yet it ends a gap from R a day ago.
    const { link, published } = publishedAgo(HOUR_MS);
    const source = await sourceOf({ items: [{ link, title: '<b></b>', published }] }, DAY_MS);
    const aDay = { silencePeriodDays: 1 };
    await db.update(pressSources).set(aDay).where(eq(pressSources.id, source.id));
    const previousPass = { passId: randomUUID(), startedAt: ago(DAY_MS) };
    const previous = await insertCollectionRun(db, { overrides: previousPass });
    const overrides = { readAt: ago(DAY_MS) };
    await insertSourceRead(db, { taskRunId: previous.id, pressSourceId: source.id, overrides });
    const { read, passId } = await collect(source);
    expect(read).toMatchObject({ itemsRead: 1, incomplete: 1, newArticles: 0 });
    const facts = await db
      .select({ cause: incidents.kind, fact: outboxFacts.kind, passId: outboxFacts.passId })
      .from(outboxFacts)
      .innerJoin(incidents, eq(incidents.id, outboxFacts.incidentId))
      .orderBy(asc(incidents.kind));
    expect(facts).toStrictEqual([
      { cause: 'feed_too_short', fact: 'incident_opened', passId },
      { cause: 'press_source_silent', fact: 'incident_opened', passId },
    ]);
    // A feed without a dated item gets no gap test, so its read does not close the warning.
    feeds.publish(FEED, fixtures.feeds.undated);
    await collect(source);
    const warning = await db.select().from(incidents).where(eq(incidents.kind, 'feed_too_short'));
    expect(warning).toMatchObject([{ status: 'open' }]);
  });

  it('[COL-24] [COL-45] [CA-COL-20] with R six days ago and a 3-day maximum age, stores an item 8 days old and counts one 10 days old as too old', async () => {
    const source = await sourceOf(fixtures.feeds.catchUpBounds, 6 * DAY_MS);
    const { read } = await collect(source);
    expect(read).toMatchObject({ itemsRead: 2, newArticles: 1, tooOld: 1 });
  });

  it('[COL-45] [CL-COL-04] with R six days before the run’s start and a 3-day maximum age, admits an item exactly 9 days old and not one a millisecond older', async () => {
    const items = [publishedAgo(9 * DAY_MS), publishedAgo(9 * DAY_MS + 1)];
    // Other sources, never read, come before and after: R is the read source's own.
    await insertPressSource(db);
    const source = await sourceOf({ items }, 6 * DAY_MS);
    await insertPressSource(db);
    const { read } = await collect(source);
    expect(read).toMatchObject({ itemsRead: 2, newArticles: 1, tooOld: 1 });
    const stored = await db.select({ title: articles.title }).from(articles);
    expect(stored).toStrictEqual([{ title: items[0]?.title }]);
  });

  it('[COL-21] [COL-46] dates a date-only item, ends the gap at the end of its day in the outlet’s zone and dates the gap at the read', async () => {
    const source = await sourceOf({ items: [{ ...ITEM, published: '2026-11-18' }] }, 6 * DAY_MS);
    // The run started an hour before the read, which detects the gap.
    await collect({ ...source, outletTimeZone: 'America/New_York' }, HOUR_MS);
    // 23:59:59.999 on 18 November in New York, at UTC−5.
    const endOfDay = new Date(Date.UTC(2026, 10, 19, 4, 59, 59, 999));
    const stored = await db.select({ at: articles.retainedPublishedAt }).from(articles);
    const gaps = await db
      .select({ end: collectionGaps.gapEndAt, detectedAt: collectionGaps.detectedAt })
      .from(collectionGaps);
    expect({ stored, gaps }).toStrictEqual({
      stored: [{ at: endOfDay }],
      gaps: [{ end: endOfDay, detectedAt: new Date(AT) }],
    });
  });

  it('[COL-45] [CL-COL-04] measures the time since R at the run’s start, and applies catch-up only past the maximum age', async () => {
    const lateItem = publishedAgo(MAX_AGE_MS + 3 * HOUR_MS);
    // R exactly the maximum age before the start: no catch-up, although the read comes later.
    const exact = await sourceOf({ items: [lateItem] }, MAX_AGE_MS + 2 * HOUR_MS);
    expect(await readOf(exact, 2 * HOUR_MS)).toMatchObject({
      catchUpReferenceAt: null,
      tooOld: 1,
    });
    // One millisecond more: the admitted age is measured at the start, not at the read.
    const past = await sourceOf(
      { items: [publishedAgo(9 * DAY_MS + 0.5 * HOUR_MS)] },
      6 * DAY_MS + HOUR_MS,
    );
    const pastRead = await readOf(past, HOUR_MS);
    expect(pastRead).toMatchObject({ catchUpReferenceAt: ago(6 * DAY_MS + HOUR_MS), tooOld: 1 });
    const justPast = await sourceOf({ items: [lateItem] }, MAX_AGE_MS + 2 * HOUR_MS + 1);
    expect(await readOf(justPast, 2 * HOUR_MS)).toMatchObject({
      newArticles: 1,
      tooOld: 0,
    });
  });

  it('[CA-COL-22] [COL-09] [CL-COL-04] after a week of deactivation, applies the ordinary maximum age from the reactivation and writes the uncollected period once', async () => {
    const source = await sourceOf(
      { items: [publishedAgo(2 * DAY_MS), publishedAgo(4 * DAY_MS)] },
      10 * DAY_MS,
    );
    const period = (from: number, to: number) => ({
      deactivatedAt: ago(from),
      reactivatedAt: ago(to),
    });
    await insertDeactivation(db, {
      pressSourceId: source.id,
      overrides: period(20 * DAY_MS, 15 * DAY_MS),
    });
    await insertDeactivation(db, {
      pressSourceId: source.id,
      overrides: period(8 * DAY_MS, HOUR_MS),
    });
    // Another source's later period and its read since the reactivation change nothing here.
    const other = await insertPressSource(db);
    await insertDeactivation(db, {
      pressSourceId: other.id,
      overrides: period(2 * DAY_MS, 0.5 * HOUR_MS),
    });
    const otherRun = await insertCollectionRun(db);
    await insertSourceRead(db, { taskRunId: otherRun.id, pressSourceId: other.id });
    const { read } = await collect(source);
    expect(read).toMatchObject({
      newArticles: 1,
      tooOld: 1,
      catchUpReferenceAt: null,
      uncollectedPeriodStartAt: ago(8 * DAY_MS),
      uncollectedPeriodEndAt: ago(HOUR_MS),
    });
    expect(await db.select().from(collectionGaps)).toStrictEqual([]);
    const next = await collect(source);
    expect(next.read).toMatchObject({
      uncollectedPeriodStartAt: null,
      uncollectedPeriodEndAt: null,
    });
  });

  it('[COL-09] writes the uncollected period on a failed first read after the reactivation, and not on a read at the same instant after it', async () => {
    const source = await sourceOf({ items: [ITEM] }, 10 * DAY_MS);
    await insertDeactivation(db, {
      pressSourceId: source.id,
      overrides: { deactivatedAt: ago(DAY_MS), reactivatedAt: ago(0) },
    });
    feeds.failNext(FEED, EVERY_READ_FAILS);
    const failed = await collect(source);
    expect(failed.read).toMatchObject({
      outcome: 'failure',
      failureReason: 'unreachable',
      uncollectedPeriodStartAt: ago(DAY_MS),
      uncollectedPeriodEndAt: ago(0),
    });
    const next = await collect(source);
    expect(next.read).toMatchObject({
      outcome: 'success',
      uncollectedPeriodStartAt: null,
      uncollectedPeriodEndAt: null,
    });
  });

  it('[CL-COL-04] [CL-COL-13] [COL-24] gives a source never read successfully neither catch-up nor a gap test, whatever its reactivations', async () => {
    // Taken from the reactivation, R would admit 3 + 9 days and record a gap to the older item.
    const items = [publishedAgo(HOUR_MS), publishedAgo(5 * DAY_MS + HOUR_MS)];
    const source = await sourceOf({ items });
    await insertDeactivation(db, {
      pressSourceId: source.id,
      overrides: { deactivatedAt: ago(10 * DAY_MS), reactivatedAt: ago(9 * DAY_MS) },
    });
    const { read } = await collect(source);
    expect(read).toMatchObject({
      newArticles: 1,
      tooOld: 1,
      catchUpReferenceAt: null,
      uncollectedPeriodStartAt: ago(10 * DAY_MS),
      uncollectedPeriodEndAt: ago(9 * DAY_MS),
    });
    expect(await db.select().from(collectionGaps)).toStrictEqual([]);
  });

  it('[COL-15] [COL-41] writes the finish of the run’s last read in the read’s transaction, after its row and its journal entry, and nothing of the read when the finish fails', async () => {
    const source = await sourceOf({ items: [ITEM] });
    const seen: unknown[] = [];
    const failingFinish: RunFinish = async (tx, outcome) => {
      const rows = await tx.select().from(collectionSourceReads);
      const journaled = await tx.select().from(journalEntries);
      seen.push(outcome, [rows.length, journaled.length]);
      throw new Error('The finish failed.');
    };
    await expect(collect(source, 0, failingFinish)).rejects.toThrow('The finish failed.');
    feeds.failNext(FEED, EVERY_READ_FAILS);
    await expect(collect(source, 0, failingFinish)).rejects.toThrow('The finish failed.');
    expect(seen).toStrictEqual([
      { pressSourceId: source.id, outcome: 'success' },
      [1, 0],
      { pressSourceId: source.id, outcome: 'failure', readAt: AT },
      [1, 1],
    ]);
    const written = {
      reads: await db.select().from(collectionSourceReads),
      articles: await db.select().from(articles),
      entries: await db.select().from(journalEntries),
    };
    expect(written).toStrictEqual({ reads: [], articles: [], entries: [] });
  });

  it('[COL-48] [COL-41] writes on the read the start of the interruption that it ends', async () => {
    const source = await sourceOf({ items: [ITEM] }, 5 * DAY_MS);
    const streak = {
      healthStatus: 'down' as const,
      failureStreakStartedAt: ago(2 * DAY_MS),
      consecutiveFailedRuns: 3,
    };
    await db.update(pressSources).set(streak).where(eq(pressSources.id, source.id));
    const { read } = await collect(source);
    expect(read).toMatchObject({ interruptionStartedAt: ago(2 * DAY_MS) });
  });
});
