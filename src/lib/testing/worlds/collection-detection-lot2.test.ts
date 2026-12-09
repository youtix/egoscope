import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  eventMarks,
  events,
  exposureCounts,
  incidents,
  pressSourceDailyCounts,
  pressSourceDeactivations,
  pressSources,
} from '@/lib/db';
import { classificationIncidentSummary, queue, queueSummary } from '@/lib/detection';
import { expectedGame } from '@/lib/games';
import { open } from '@/lib/incidents';
import { isDetectedAfterTipOff } from '@/lib/stats-engine';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { leaguePlayerId } from '../factories/players';
import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { collectionDetectionLot2 } from './collection-detection-lot2';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const SOURCES = 'press-sources-in-every-status';
const RUNS = 'collection-runs-with-a-failed-source';
const QUEUE = 'classification-queue-with-incident';
const KEPT = 'kept-not-relevant-articles';
const EVENTS = 'detected-events-with-every-mark';
const EXPOSURE = 'player-with-exposure-counts';
const NAMES = [SOURCES, RUNS, QUEUE, KEPT, EVENTS, EXPOSURE];
const P02 = leaguePlayerId('p02');
const CONFIDENT = 88;
// The articles written by the world: three recorded by the runs, five of the queue, nine
// kept as not relevant and three that source one event.
const ARTICLES = 20;

/** Applies the scenarios, which must all be known. */
async function load(db: Database, names: readonly string[]): Promise<void> {
  await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
}

describe(
  'the world of collection and detection, Lot 2',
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

    it('names its six scenarios', () => {
      expect(Object.keys(collectionDetectionLot2)).toStrictEqual(NAMES);
    });

    it('[COL-09] [COL-40] [COL-42] [COL-43] loads the sources in every health and activation status, one proposing an address', async () => {
      await load(db, [SOURCES]);

      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            health: pressSources.healthStatus,
            activation: pressSources.activationStatus,
            failedRuns: pressSources.consecutiveFailedRuns,
            proposed: pressSources.proposedFeedUrl,
            silence: pressSources.silencePeriodDays,
          })
          .from(pressSources)
          .orderBy(asc(pressSources.id)),
      ).resolves.toStrictEqual([
        {
          outlet: 'Harbor City Hoops Daily',
          health: 'working',
          activation: 'active',
          failedRuns: 0,
          proposed: null,
          silence: null,
        },
        {
          outlet: 'Lakefront Ledger Sports',
          health: 'never_read',
          activation: 'active',
          failedRuns: 0,
          proposed: null,
          silence: null,
        },
        {
          outlet: 'Bayview Herald Sports',
          health: 'down',
          activation: 'active',
          failedRuns: 3,
          proposed: 'https://feeds.example.test/bayview-herald-moved.xml',
          silence: null,
        },
        {
          outlet: 'Quarry Hill Courier',
          health: 'silent',
          activation: 'active',
          failedRuns: 0,
          proposed: null,
          silence: 7,
        },
        {
          outlet: 'Pinecrest Press Box',
          health: 'never_read',
          activation: 'deactivated',
          failedRuns: 0,
          proposed: null,
          silence: null,
        },
        {
          outlet: 'Old Mill Gazette',
          health: 'never_read',
          activation: 'withdrawn',
          failedRuns: 0,
          proposed: null,
          silence: null,
        },
      ]);
    });

    it('[COL-09] [COL-11] [COL-46] gives the indicators, the open deactivation and the gap, once', async () => {
      await load(db, [SOURCES, SOURCES]);

      await expect(
        db
          .select({
            day: pressSourceDailyCounts.collectedOn,
            added: pressSourceDailyCounts.newArticles,
            kept: pressSourceDailyCounts.prefilterKept,
            dated: pressSourceDailyCounts.exactlyDated,
          })
          .from(pressSourceDailyCounts)
          .orderBy(asc(pressSourceDailyCounts.collectedOn)),
      ).resolves.toStrictEqual([
        { day: '2026-11-18', added: 12, kept: 4, dated: 10 },
        { day: '2026-11-19', added: 12, kept: 4, dated: 10 },
        { day: '2026-11-20', added: 12, kept: 4, dated: 10 },
      ]);
      await expect(db.$count(pressSourceDeactivations)).resolves.toBe(1);
      await expect(db.$count(collectionGaps)).resolves.toBe(1);
      await expect(db.$count(pressSources)).resolves.toBe(6);
    });

    it('[COL-41] [COL-48] loads runs that read a source as a catch-up and failed to read another after three attempts', async () => {
      await load(db, [RUNS]);

      await expect(
        db
          .select({
            outcome: collectionSourceReads.outcome,
            reason: collectionSourceReads.failureReason,
            attempts: collectionSourceReads.readAttempts,
            catchUp: collectionSourceReads.catchUpReferenceAt,
            recorded: collectionSourceReads.newArticles,
          })
          .from(collectionSourceReads)
          .orderBy(asc(collectionSourceReads.id)),
      ).resolves.toStrictEqual([
        { outcome: 'success', reason: null, attempts: 1, catchUp: null, recorded: 2 },
        {
          outcome: 'success',
          reason: null,
          attempts: 1,
          catchUp: new Date(AT - 24 * HOUR_MS),
          recorded: 1,
        },
        { outcome: 'failure', reason: 'unreachable', attempts: 3, catchUp: null, recorded: 0 },
      ]);
      await expect(db.$count(articles)).resolves.toBe(3);
    });

    it('[DET-09] [DET-11] loads the queue in its order, a failed item apart and the classification incident open', async () => {
      await load(db, [QUEUE]);

      const { eligible, failed } = await queue(db);
      expect(eligible.map(({ entryKind, queuedAt }) => [entryKind, AT - queuedAt])).toStrictEqual([
        ['owner_request', HOUR_MS],
        ['owner_request', 2 * HOUR_MS],
        ['automatic_reclassification', 3 * HOUR_MS],
        ['first_classification', 4 * HOUR_MS],
      ]);
      expect(failed.map(({ entryKind, failedAt }) => [entryKind, AT - failedAt])).toStrictEqual([
        ['owner_request', HOUR_MS],
      ]);
      expect(eligible.flatMap(({ playerIds }) => playerIds)).toStrictEqual([P02, P02, P02, P02]);
      await expect(queueSummary(db, [])).resolves.toMatchObject({ eligible: 4, failed: 1 });
      await expect(classificationIncidentSummary(db, [])).resolves.toMatchObject({
        cause: 'limit_reached',
        eligible: 4,
        openedAt: AT,
      });
    });

    it('[COL-33] keeps one article for each reason it is not relevant, its retention clock started', async () => {
      await load(db, [KEPT]);

      await expect(
        db
          .select({
            status: articles.processingStatus,
            reasons: articles.notRelevantReasons,
            clock: articles.retentionClockStartedAt,
          })
          .from(articles)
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
          status: 'not_relevant',
          reasons: [reason],
          clock: new Date(AT - HOUR_MS),
        })),
      );
    });

    it('[DET-21] [DET-32] [DET-43] loads detected events with each mark, a dismissed one and one born of three articles', async () => {
      await load(db, [EVENTS]);

      const rows = await db
        .select({
          description: events.description,
          status: events.detectedStatus,
          origin: events.classificationOrigin,
          confidence: events.detectionConfidence,
          created: events.createdAt,
          reference: events.referenceAt,
        })
        .from(events)
        .orderBy(asc(events.id));
      expect(
        rows.map(({ description, status, origin, confidence }) => [
          description,
          status,
          origin,
          confidence,
        ]),
      ).toStrictEqual([
        ['Harbor City guard dated by a late report.', 'detected', 'model', CONFIDENT],
        ['Harbor City guard repeats an earlier storm.', 'detected', 'model', CONFIDENT],
        ['Harbor City guard reported with a long description.', 'detected', 'model', CONFIDENT],
        ['Harbor City guard noticed after his game began.', 'detected', 'user', CONFIDENT],
        ['Harbor City guard mentioned in passing.', 'dismissed', 'model', CONFIDENT],
        ['Harbor City guard covered by three outlets.', 'detected', 'model', CONFIDENT],
      ]);
      // Created an hour after the tip-off of the game that dates it: the derived mark.
      const late = rows[3];
      expect((late?.created.getTime() ?? 0) - (late?.reference?.getTime() ?? 0)).toBe(HOUR_MS);
      await expect(
        db
          .select({
            event: eventMarks.playerEventId,
            mark: eventMarks.mark,
            status: eventMarks.status,
          })
          .from(eventMarks)
          .orderBy(asc(eventMarks.id)),
      ).resolves.toStrictEqual([
        { event: 1, mark: 'dating_to_verify', status: 'set' },
        { event: 2, mark: 'possible_historical_duplicate', status: 'set' },
        { event: 3, mark: 'description_to_review', status: 'set' },
      ]);
      await expect(
        db
          .select({
            event: articleAttachments.playerEventId,
            reference: articleAttachments.isReference,
          })
          .from(articleAttachments)
          .orderBy(asc(articleAttachments.id)),
      ).resolves.toStrictEqual([
        { event: 6, reference: true },
        { event: 6, reference: false },
        { event: 6, reference: false },
      ]);
    });

    it('[DET-57] loads the exposure counts of a player, one per day', async () => {
      await load(db, [EXPOSURE]);

      await expect(
        db
          .select({
            player: exposureCounts.playerId,
            day: exposureCounts.countedOn,
            count: exposureCounts.articleCount,
          })
          .from(exposureCounts)
          .orderBy(asc(exposureCounts.countedOn)),
      ).resolves.toStrictEqual([
        { player: P02, day: '2026-11-18', count: 1 },
        { player: P02, day: '2026-11-19', count: 2 },
        { player: P02, day: '2026-11-20', count: 3 },
      ]);
    });

    it('[DET-33] [CL-DET-16] gives the mark detected after tip-off to the late event alone, read from his expected game', async () => {
      await load(db, [EVENTS]);

      const rows = await db.select().from(events).orderBy(asc(events.id));
      const marks: [string, boolean][] = [];
      for (const row of rows) {
        const reference = row.referenceAt === null ? null : toEpochMs(row.referenceAt.getTime());
        const expected =
          reference === null ? null : await expectedGame(db, row.playerId, reference);
        const isLate = isDetectedAfterTipOff({
          createdAt: toEpochMs(row.createdAt.getTime()),
          measuredGameStartAt: null,
          expectedGameStartAt: expected === null ? null : expected.game.scheduledStartAt,
        });
        marks.push([row.description, isLate]);
      }

      expect(marks).toStrictEqual([
        ['Harbor City guard dated by a late report.', false],
        ['Harbor City guard repeats an earlier storm.', false],
        ['Harbor City guard reported with a long description.', false],
        ['Harbor City guard noticed after his game began.', true],
        ['Harbor City guard mentioned in passing.', false],
        ['Harbor City guard covered by three outlets.', false],
      ]);
    });

    it('[DET-11] adopts the classification incident of the language model that is already open', async () => {
      await db.transaction(async (tx) =>
        open(tx, {
          kind: 'quota_reached',
          serviceRole: 'language_model',
          quotaCauses: ['not_answering'],
          waitingArticles: 9,
        }),
      );

      await load(db, [QUEUE]);

      await expect(db.$count(incidents)).resolves.toBe(1);
      await expect(classificationIncidentSummary(db, [])).resolves.toMatchObject({
        cause: 'limit_reached',
        eligible: 4,
      });
      await expect(
        db.select({ causes: incidents.quotaCauses }).from(incidents),
      ).resolves.toStrictEqual([{ causes: ['limit_reached', 'not_answering'] }]);
    });

    it('keeps the rows of the other worlds as they are and gives each scenario players of its own', async () => {
      const profiled = leaguePlayerId('p01');
      await load(db, ['profiled-player', 'birthday-on-next-game-day']);
      const before = await db.$count(events, eq(events.playerId, profiled));

      await load(db, NAMES);

      await expect(db.$count(events, eq(events.playerId, profiled))).resolves.toBe(before);
      const exposed = await db
        .selectDistinct({ id: exposureCounts.playerId })
        .from(exposureCounts)
        .orderBy(asc(exposureCounts.playerId));
      const detected = await db
        .selectDistinct({ id: events.playerId })
        .from(events)
        .orderBy(asc(events.playerId));
      const parted = await db
        .selectDistinct({ id: articleParts.playerId })
        .from(articleParts)
        .orderBy(asc(articleParts.playerId));
      expect(exposed.map(({ id }) => id)).toStrictEqual([leaguePlayerId('p10')]);
      expect(detected.map(({ id }) => id)).toStrictEqual([profiled, leaguePlayerId('p03')]);
      expect(parted.map(({ id }) => id)).toStrictEqual([P02, leaguePlayerId('p03')]);
    });

    it('applies every scenario together, then again in the reverse order, and leaves what it wrote as it is', async () => {
      const counts = async () => [
        await db.$count(pressSources),
        await db.$count(articles),
        await db.$count(events),
        await db.$count(exposureCounts),
      ];

      await load(db, NAMES);
      const first = await counts();
      await load(db, NAMES.toReversed());

      expect(first).toStrictEqual([6, ARTICLES, 6, 3]);
      await expect(counts()).resolves.toStrictEqual(first);
    });
  },
);
