import { asc, eq, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleParts,
  articles,
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  events,
  exposureCounts,
  followedPlayers,
  incidents,
  pressSourceDailyCounts,
  pressSourceDeactivations,
  pressSources,
  taskRuns,
} from '@/lib/db';
import { queue } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { leaguePlayerId } from '../factories/players';
import { applyScenarios, scenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const SOURCES = 'press-sources-in-every-status';
const RUNS = 'collection-runs-with-a-failed-source';
const KEPT = 'kept-not-relevant-articles';
const FEEDS = 'https://feeds.example.test/';

/** The instant `ms` before the clock, as a column holds it. */
const ago = (ms: number): Date => new Date(AT - ms);

/** Applies the scenarios, which must all be known. */
async function load(db: Database, names: readonly string[]): Promise<void> {
  await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
}

/** The columns that give each source its health and its activation, in the order they were written. */
async function healthOf(db: Database) {
  return db
    .select({
      outlet: pressSources.outletName,
      health: pressSources.healthStatus,
      activation: pressSources.activationStatus,
      firstRead: pressSources.firstSuccessfulReadAt,
      lastRead: pressSources.lastSuccessfulReadAt,
      lastNew: pressSources.lastNewArticleAt,
      changed: pressSources.healthStatusChangedAt,
      failedRuns: pressSources.consecutiveFailedRuns,
      streak: pressSources.failureStreakStartedAt,
      proposed: pressSources.proposedFeedUrl,
      silence: pressSources.silencePeriodDays,
      withdrawn: pressSources.withdrawnAt,
    })
    .from(pressSources)
    .orderBy(asc(pressSources.id));
}

// What a source that was never read holds: the other sources replace what they carry.
const NEVER_READ = {
  health: 'never_read',
  activation: 'active',
  firstRead: null,
  lastRead: null,
  lastNew: null,
  changed: ago(0),
  failedRuns: 0,
  streak: null,
  proposed: null,
  silence: null,
  withdrawn: null,
} as const;

describe(
  'the collection half of the world of collection and detection, Lot 2',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[COL-09] [COL-40] [COL-41] [COL-42] loads the sources in every health and activation status, their dates agreeing with it', async () => {
      await load(db, [SOURCES]);

      await expect(healthOf(db)).resolves.toStrictEqual([
        {
          ...NEVER_READ,
          outlet: 'Harbor City Hoops Daily',
          health: 'working',
          firstRead: ago(MONTH_MS),
          lastRead: ago(HOUR_MS),
          lastNew: ago(HOUR_MS),
          changed: ago(MONTH_MS),
        },
        { ...NEVER_READ, outlet: 'Lakefront Ledger Sports' },
        {
          ...NEVER_READ,
          outlet: 'Bayview Herald Sports',
          health: 'down',
          firstRead: ago(MONTH_MS),
          lastRead: ago(4 * DAY_MS),
          changed: ago(2 * DAY_MS),
          failedRuns: 3,
          streak: ago(3 * DAY_MS),
          proposed: `${FEEDS}bayview-herald-moved.xml`,
        },
        {
          ...NEVER_READ,
          outlet: 'Quarry Hill Courier',
          health: 'silent',
          firstRead: ago(MONTH_MS),
          lastRead: ago(HOUR_MS),
          lastNew: ago(MONTH_MS),
          changed: ago(MONTH_MS - WEEK_MS),
          silence: 7,
        },
        { ...NEVER_READ, outlet: 'Pinecrest Press Box', activation: 'deactivated' },
        {
          ...NEVER_READ,
          outlet: 'Old Mill Gazette',
          activation: 'withdrawn',
          withdrawn: ago(WEEK_MS),
        },
      ]);
    });

    it('[COL-09] [COL-11] [COL-46] gives the indicators to the working source, the open deactivation and the gap to the sources they concern, once', async () => {
      await load(db, [SOURCES, SOURCES]);

      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            day: pressSourceDailyCounts.collectedOn,
            added: pressSourceDailyCounts.newArticles,
            kept: pressSourceDailyCounts.prefilterKept,
            dated: pressSourceDailyCounts.exactlyDated,
          })
          .from(pressSourceDailyCounts)
          .innerJoin(pressSources, eq(pressSources.id, pressSourceDailyCounts.pressSourceId))
          .orderBy(asc(pressSourceDailyCounts.collectedOn)),
      ).resolves.toStrictEqual(
        ['2026-11-18', '2026-11-19', '2026-11-20'].map((day) => ({
          outlet: 'Harbor City Hoops Daily',
          day,
          added: 12,
          kept: 4,
          dated: 10,
        })),
      );
      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            at: pressSourceDeactivations.deactivatedAt,
            reactivated: pressSourceDeactivations.reactivatedAt,
          })
          .from(pressSourceDeactivations)
          .innerJoin(pressSources, eq(pressSources.id, pressSourceDeactivations.pressSourceId)),
      ).resolves.toStrictEqual([{ outlet: 'Pinecrest Press Box', at: ago(0), reactivated: null }]);
      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            start: collectionGaps.gapStartAt,
            end: collectionGaps.gapEndAt,
            detected: collectionGaps.detectedAt,
            run: collectionGaps.taskRunId,
          })
          .from(collectionGaps)
          .innerJoin(pressSources, eq(pressSources.id, collectionGaps.pressSourceId)),
      ).resolves.toStrictEqual([
        {
          outlet: 'Bayview Herald Sports',
          start: ago(5 * DAY_MS),
          end: ago(4 * DAY_MS + HOUR_MS),
          detected: ago(4 * DAY_MS),
          run: null,
        },
      ]);
      await expect(db.$count(pressSources)).resolves.toBe(6);
    });

    it('[COL-41] [COL-45] [COL-48] loads runs that read a source as a catch-up and failed to read another after three attempts, each source agreeing with its reads', async () => {
      await load(db, [RUNS]);

      await expect(healthOf(db)).resolves.toStrictEqual([
        {
          ...NEVER_READ,
          outlet: 'Tidewater Tribune Sports',
          health: 'working',
          firstRead: ago(DAY_MS),
          lastRead: ago(HOUR_MS),
          lastNew: ago(HOUR_MS),
          changed: ago(DAY_MS),
        },
        {
          ...NEVER_READ,
          outlet: 'Granite Ridge Gazette',
          health: 'down',
          firstRead: ago(MONTH_MS),
          lastRead: ago(WEEK_MS),
          changed: ago(HOUR_MS),
          failedRuns: 2,
          streak: ago(DAY_MS),
        },
      ]);
      const read = {
        feed: `${FEEDS}tidewater-tribune.xml`,
        outcome: 'success',
        reason: null,
        attempts: 1,
        catchUp: null,
        periodStart: null,
        periodEnd: null,
      } as const;
      const unreachable = {
        outlet: 'Granite Ridge Gazette',
        feed: `${FEEDS}granite-ridge.xml`,
        outcome: 'failure',
        reason: 'unreachable',
        attempts: 3,
        itemsRead: 0,
        recorded: 0,
        catchUp: null,
        periodStart: null,
        periodEnd: null,
      } as const;
      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            run: taskRuns.finishedAt,
            readAt: collectionSourceReads.readAt,
            feed: collectionSourceReads.feedUrlRead,
            outcome: collectionSourceReads.outcome,
            reason: collectionSourceReads.failureReason,
            attempts: collectionSourceReads.readAttempts,
            itemsRead: collectionSourceReads.itemsRead,
            recorded: collectionSourceReads.newArticles,
            catchUp: collectionSourceReads.catchUpReferenceAt,
            periodStart: collectionSourceReads.uncollectedPeriodStartAt,
            periodEnd: collectionSourceReads.uncollectedPeriodEndAt,
          })
          .from(collectionSourceReads)
          .innerJoin(pressSources, eq(pressSources.id, collectionSourceReads.pressSourceId))
          .innerJoin(taskRuns, eq(taskRuns.id, collectionSourceReads.taskRunId))
          .orderBy(asc(collectionSourceReads.id)),
      ).resolves.toStrictEqual([
        {
          ...read,
          outlet: 'Tidewater Tribune Sports',
          run: ago(DAY_MS),
          readAt: ago(DAY_MS),
          itemsRead: 2,
          recorded: 2,
        },
        { ...unreachable, run: ago(DAY_MS), readAt: ago(DAY_MS) },
        {
          ...read,
          outlet: 'Tidewater Tribune Sports',
          run: ago(HOUR_MS),
          readAt: ago(HOUR_MS),
          itemsRead: 1,
          recorded: 1,
          catchUp: ago(DAY_MS),
          periodStart: ago(DAY_MS),
          periodEnd: ago(HOUR_MS),
        },
        { ...unreachable, run: ago(HOUR_MS), readAt: ago(HOUR_MS) },
      ]);
      await expect(
        db
          .select({
            title: articles.title,
            outlet: articles.outletName,
            source: pressSources.outletName,
            run: taskRuns.finishedAt,
            collectedAt: articles.firstCollectedAt,
            publishedAt: articles.retainedPublishedAt,
          })
          .from(articles)
          .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
          .innerJoin(taskRuns, eq(taskRuns.id, articles.firstTaskRunId))
          .orderBy(asc(articles.id)),
      ).resolves.toStrictEqual(
        (
          [
            ['Harbor City edges the Lakeshore team in overtime', DAY_MS],
            ['Guard from Harbor City returns after a short rest', DAY_MS],
            ['Coach praises the bench of Harbor City', HOUR_MS],
          ] as const
        ).map(([title, ms]) => ({
          title,
          outlet: 'Tidewater Tribune Sports',
          source: 'Tidewater Tribune Sports',
          run: ago(ms),
          collectedAt: ago(ms),
          publishedAt: ago(ms),
        })),
      );
    });

    it('keeps one article for each reason it is not relevant, of a source of its own, its retention clock started', async () => {
      await load(db, [KEPT]);

      await expect(
        db
          .select({
            title: articles.title,
            outlet: articles.outletName,
            source: pressSources.outletName,
            status: articles.processingStatus,
            reasons: articles.notRelevantReasons,
            publishedAt: articles.retainedPublishedAt,
            collectedAt: articles.firstCollectedAt,
            clock: articles.retentionClockStartedAt,
          })
          .from(articles)
          .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
          .orderBy(asc(articles.id)),
      ).resolves.toStrictEqual(
        [
          'no_followed_player',
          'no_fact',
          'below_threshold',
          'below_coverage_threshold',
          'old_fact',
          'already_reported_by_backtest',
          'type_rejected_or_withdrawn',
          'proposal_rejected',
          'detached_by_user',
        ].map((reason) => ({
          title: `Kept article of the reason ${reason.replaceAll('_', ' ')}`,
          outlet: 'Copperfield Courier Sports',
          source: 'Copperfield Courier Sports',
          status: 'not_relevant',
          reasons: [reason],
          publishedAt: ago(3 * HOUR_MS),
          collectedAt: ago(2 * HOUR_MS),
          clock: ago(HOUR_MS),
        })),
      );
    });
  },
);

const QUEUED = leaguePlayerId('p07');
const SOURCED = leaguePlayerId('p05');
const COUNTED = leaguePlayerId('p10');
const EVENT_COUNT = 6;
const EXPOSURE_DAYS = 3;
const QUEUE_ITEMS = 5;
// The players of the world's scenarios, by the name a journey finds them by.
const NAMES_OF_PLAYERS = new Map([
  [QUEUED, 'Rafe Lindqvist'],
  [SOURCED, 'Ilias Brenner'],
  [COUNTED, 'Elio Marsh'],
]);

const EVERY_SCENARIO = [
  ['in the order they are registered', [...scenarios.keys()]],
  ['in the reverse order', [...scenarios.keys()].toReversed()],
] as const;

describe(
  'the world of collection and detection, Lot 2, with every other scenario',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it.each(EVERY_SCENARIO)(
      'combines with every scenario of every world, %s, applied twice, and leaves what it wrote as it is',
      async (_order, names) => {
        const counts = async () => [
          await db.$count(articles),
          await db.$count(articleParts),
          await db.$count(events),
          await db.$count(exposureCounts),
          await db.$count(incidents),
          await db.$count(pressSources),
        ];

        await load(db, names);
        const first = await counts();
        await load(db, names.toReversed());

        await expect(counts()).resolves.toStrictEqual(first);
        await expect(
          db.$count(events, like(events.description, 'Harbor City guard%')),
        ).resolves.toBe(EVENT_COUNT);
      },
    );

    it.each(EVERY_SCENARIO)(
      'combines with every scenario of every world, %s, each scenario keeping to its own player',
      async (_order, names) => {
        await load(db, names);

        await expect(db.$count(events, eq(events.playerId, SOURCED))).resolves.toBe(EVENT_COUNT);
        await expect(
          db
            .selectDistinct({ player: events.playerId })
            .from(events)
            .where(like(events.description, 'Harbor City guard%')),
        ).resolves.toStrictEqual([{ player: SOURCED }]);
        await expect(db.$count(articleParts, eq(articleParts.playerId, QUEUED))).resolves.toBe(
          QUEUE_ITEMS,
        );
        const waiting = await queue(db);
        expect(waiting.eligible.flatMap(({ playerIds }) => playerIds)).toStrictEqual([
          QUEUED,
          QUEUED,
          QUEUED,
          QUEUED,
        ]);
        await expect(db.$count(exposureCounts, eq(exposureCounts.playerId, COUNTED))).resolves.toBe(
          EXPOSURE_DAYS,
        );
      },
    );

    it.each(EVERY_SCENARIO)(
      "combines with every scenario of every world, %s, no two followed players sharing a name, so that a journey finds its scenario's player by name",
      async (_order, names) => {
        await load(db, names);

        const followed = await db
          .select({ id: followedPlayers.id, name: followedPlayers.displayName })
          .from(followedPlayers);
        expect(new Set(followed.map(({ name }) => name)).size).toBe(followed.length);
        const nameOf = new Map(followed.map(({ id, name }) => [id, name]));
        expect([...NAMES_OF_PLAYERS.keys()].map((id) => nameOf.get(id))).toStrictEqual([
          ...NAMES_OF_PLAYERS.values(),
        ]);
      },
    );
  },
);
