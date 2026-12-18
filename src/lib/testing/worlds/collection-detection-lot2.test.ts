import { asc, eq, max } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleParts,
  articles,
  classificationIncidentDetails,
  createTestDatabase,
  events,
  exposureCounts,
  followedPlayers,
  incidents,
  pressSources,
} from '@/lib/db';
import { classificationIncidentSummary, queue, queueSummary } from '@/lib/detection';
import { close, open } from '@/lib/incidents';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { leaguePlayerId } from '../factories/players';
import { present } from '../rows';
import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { collectionDetectionLot2 } from './collection-detection-lot2';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// The tip-off of the first game of the league's 2026-27 season (19:30 US Eastern, 20 October).
const FIRST_TIP_OFF = Date.UTC(2026, 9, 20, 23, 30);
const SOURCES = 'press-sources-in-every-status';
const RUNS = 'collection-runs-with-a-failed-source';
const QUEUE = 'classification-queue-with-incident';
const KEPT = 'kept-not-relevant-articles';
const EVENTS = 'detected-events-with-every-mark';
const EXPOSURE = 'player-with-exposure-counts';
const NAMES = [SOURCES, RUNS, QUEUE, KEPT, EVENTS, EXPOSURE];
const QUEUED = leaguePlayerId('p07');
const COUNTED = leaguePlayerId('p10');
const SOURCED = leaguePlayerId('p05');
// The sources of the world: the six of the statuses, the two that the runs read, and one
// each for the kept, queued and sourcing articles.
const SOURCE_COUNT = 11;
// The articles written by the world: three recorded by the runs, five of the queue, nine
// kept as not relevant and three that source one event.
const ARTICLES = 20;
const EVENT_COUNT = 6;
const EXPOSURE_DAYS = 3;

/** The instant `ms` before the clock, as a column holds it. */
const ago = (ms: number): Date => new Date(AT - ms);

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
      expect(eligible.flatMap(({ playerIds }) => playerIds)).toStrictEqual([
        QUEUED,
        QUEUED,
        QUEUED,
        QUEUED,
      ]);
      await expect(queueSummary(db, [])).resolves.toMatchObject({ eligible: 4, failed: 1 });
      await expect(classificationIncidentSummary(db, [])).resolves.toMatchObject({
        cause: 'limit_reached',
        eligible: 4,
        openedAt: AT,
      });
    });

    it('[DET-09] [DET-11] writes the queue articles, their parts and the incident as a stop of the queue would', async () => {
      await load(db, [QUEUE]);

      await expect(
        db
          .select({
            title: articles.title,
            outlet: articles.outletName,
            source: pressSources.outletName,
            status: articles.processingStatus,
            player: articleParts.playerId,
            part: articleParts.status,
            kind: articleParts.queueEntryKind,
            queuedAt: articleParts.queuedAt,
            failedAt: articleParts.classificationFailedAt,
            attempts: articleParts.cycleAttempts,
          })
          .from(articleParts)
          .innerJoin(articles, eq(articles.id, articleParts.articleId))
          .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
          .orderBy(asc(articleParts.queuedAt)),
      ).resolves.toStrictEqual(
        (
          [
            ['Second guard misses practice with a sore knee', 'owner_request', 5, true],
            ['Second guard on the front page again', 'first_classification', 4, false],
            [
              'Second guard and the new offense of his team',
              'automatic_reclassification',
              3,
              false,
            ],
            ['Second guard answers the critics after the win', 'owner_request', 2, false],
            ['Second guard asks for the ball in the final minutes', 'owner_request', 1, false],
          ] as const
        ).map(([title, kind, hours, isFailed]) => ({
          title,
          outlet: 'Summit Lane Sports Desk',
          source: 'Summit Lane Sports Desk',
          status: 'awaiting_classification',
          player: QUEUED,
          part: 'pending',
          kind,
          queuedAt: ago(hours * HOUR_MS),
          failedAt: isFailed ? ago(HOUR_MS) : null,
          attempts: isFailed ? 3 : 0,
        })),
      );
      await expect(
        db
          .select({
            kind: incidents.kind,
            role: incidents.serviceRole,
            status: incidents.status,
            causes: incidents.quotaCauses,
            details: incidents.details,
            openedAt: incidents.openedAt,
            cause: classificationIncidentDetails.cause,
          })
          .from(incidents)
          .innerJoin(
            classificationIncidentDetails,
            eq(classificationIncidentDetails.incidentId, incidents.id),
          ),
      ).resolves.toStrictEqual([
        {
          kind: 'quota_reached',
          role: 'language_model',
          status: 'open',
          causes: ['limit_reached'],
          details: { waitingArticles: 4 },
          openedAt: ago(0),
          cause: 'limit_reached',
        },
      ]);
    });

    it('dates the last new article of each source of its own at the latest collection of its articles', async () => {
      await load(db, [QUEUE, KEPT, EVENTS]);

      await expect(
        db
          .select({
            outlet: pressSources.outletName,
            lastNewArticleAt: pressSources.lastNewArticleAt,
            lastReadAt: pressSources.lastSuccessfulReadAt,
            latestCollectedAt: max(articles.firstCollectedAt),
          })
          .from(pressSources)
          .innerJoin(articles, eq(articles.firstPressSourceId, pressSources.id))
          .groupBy(pressSources.id)
          .orderBy(asc(pressSources.outletName)),
      ).resolves.toStrictEqual(
        (
          [
            ['Copperfield Courier Sports', 2],
            ['Marlow Bay Sports Wire', 1],
            ['Summit Lane Sports Desk', 2],
          ] as const
        ).map(([outlet, hours]) => ({
          outlet,
          lastNewArticleAt: ago(hours * HOUR_MS),
          lastReadAt: ago(HOUR_MS),
          latestCollectedAt: ago(hours * HOUR_MS),
        })),
      );
    });

    it('follows each scenario player before the oldest of his rows, whatever season another world stored first', async () => {
      // The common scenario stores the games of 2024-25, which come before the season of the events.
      await load(db, ['profiled-player', QUEUE, EVENTS, EXPOSURE]);

      const followed = await db
        .select({ id: followedPlayers.id, addedAt: followedPlayers.addedAt })
        .from(followedPlayers);
      const addedAt = new Map(followed.map((row) => [row.id, row.addedAt]));

      expect([QUEUED, SOURCED, COUNTED].map((id) => addedAt.get(id))).toStrictEqual([
        // An hour before the oldest queue article was published, seven hours ago.
        ago(8 * HOUR_MS),
        // An hour before the day before the first game of the season, the date of his oldest row.
        new Date(FIRST_TIP_OFF - DAY_MS - HOUR_MS),
        // Before the first of the three counted days began, whatever the hour.
        ago(4 * DAY_MS),
      ]);
    });

    it('[DET-11] adopts the classification incident of the language model that is already open, among the incidents beside it', async () => {
      const language = { kind: 'quota_reached', serviceRole: 'language_model' } as const;
      const incidentOf = async (opening: Parameters<typeof open>[1]) =>
        db.transaction(async (tx) => open(tx, opening));
      await incidentOf({ ...language, quotaCauses: ['refused_before_limit'], waitingArticles: 2 });
      await db.transaction(async (tx) => close(tx, language));
      await incidentOf({ kind: 'quota_warning', serviceRole: 'language_model' });
      await incidentOf({
        kind: 'quota_reached',
        serviceRole: 'database',
        quotaCauses: ['refused_before_limit'],
      });
      const adopted = await incidentOf({
        ...language,
        quotaCauses: ['not_answering', 'limit_reached'],
        waitingArticles: 9,
      });
      await db.insert(classificationIncidentDetails).values({
        incidentId: present(adopted, 'the open classification incident'),
        cause: 'not_answering',
      });

      await load(db, [QUEUE]);

      await expect(
        db
          .select({
            kind: incidents.kind,
            role: incidents.serviceRole,
            status: incidents.status,
            causes: incidents.quotaCauses,
            details: incidents.details,
            cause: classificationIncidentDetails.cause,
          })
          .from(incidents)
          .leftJoin(
            classificationIncidentDetails,
            eq(classificationIncidentDetails.incidentId, incidents.id),
          )
          .orderBy(asc(incidents.id)),
      ).resolves.toStrictEqual([
        {
          kind: 'quota_reached',
          role: 'language_model',
          status: 'closed',
          causes: ['refused_before_limit'],
          details: { waitingArticles: 2 },
          cause: null,
        },
        {
          kind: 'quota_warning',
          role: 'language_model',
          status: 'open',
          causes: [],
          details: {},
          cause: null,
        },
        {
          kind: 'quota_reached',
          role: 'database',
          status: 'open',
          causes: ['refused_before_limit'],
          details: {},
          cause: null,
        },
        {
          kind: 'quota_reached',
          role: 'language_model',
          status: 'open',
          causes: ['limit_reached', 'not_answering'],
          details: { waitingArticles: 9 },
          cause: 'limit_reached',
        },
      ]);
      await expect(classificationIncidentSummary(db, [])).resolves.toMatchObject({
        cause: 'limit_reached',
        eligible: 4,
      });
    });

    it('[DET-09] [CL-DET-13] publishes and first collects each queue article before it enters the queue, and fails the failed item after it', async () => {
      await load(db, [QUEUE]);

      const { eligible, failed } = await queue(db);
      const hoursBefore = ({
        retainedPublishedAt,
        firstCollectedAt,
        queuedAt,
      }: Readonly<{ retainedPublishedAt: number; firstCollectedAt: number; queuedAt: number }>) =>
        [retainedPublishedAt, firstCollectedAt, queuedAt].map((at) => (AT - at) / HOUR_MS);
      expect([...eligible, ...failed].map((item) => hoursBefore(item))).toStrictEqual([
        [3, 2, 1],
        [4, 3, 2],
        [5, 4, 3],
        [6, 5, 4],
        [7, 6, 5],
      ]);
      expect(failed.map(({ failedAt, queuedAt }) => failedAt - queuedAt)).toStrictEqual([
        4 * HOUR_MS,
      ]);
    });

    it('[DET-09] recognizes the player in each queue article at the instant it enters the queue', async () => {
      await load(db, [QUEUE]);

      await expect(
        db
          .select({ recognizedAt: articleParts.recognizedAt, queuedAt: articleParts.queuedAt })
          .from(articleParts)
          .orderBy(asc(articleParts.queuedAt)),
      ).resolves.toStrictEqual(
        [5, 4, 3, 2, 1].map((hours) => ({
          recognizedAt: ago(hours * HOUR_MS),
          queuedAt: ago(hours * HOUR_MS),
        })),
      );
    });

    it('[DET-57] loads the exposure counts of a player of its own, one per day', async () => {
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
        { player: COUNTED, day: '2026-11-18', count: 1 },
        { player: COUNTED, day: '2026-11-19', count: 2 },
        { player: COUNTED, day: '2026-11-20', count: 3 },
      ]);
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

      expect(first).toStrictEqual([SOURCE_COUNT, ARTICLES, EVENT_COUNT, EXPOSURE_DAYS]);
      await expect(counts()).resolves.toStrictEqual(first);
    });
  },
);
