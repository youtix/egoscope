import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationIncidentDetails,
  classificationResults,
  createTestDatabase,
  eventMarks,
  events,
  eventStatusChanges,
  exposureCounts,
  incidents,
  pressSources,
} from '@/lib/db';
import { classificationIncidentSummary, queue, queueSummary } from '@/lib/detection';
import { expectedGame } from '@/lib/games';
import { close, open } from '@/lib/incidents';
import { isDetectedAfterTipOff } from '@/lib/stats-engine';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertPlayer, leaguePlayerId } from '../factories/players';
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
const SOURCED = leaguePlayerId('p05');
const COUNTED = leaguePlayerId('p10');
const CONFIDENT = 88;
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

    it('[DET-32] [DET-43] loads detected events of one player with each mark, a dismissed one and one born of three articles', async () => {
      await load(db, [EVENTS]);

      const rows = await db
        .select({
          player: events.playerId,
          description: events.description,
          status: events.detectedStatus,
          origin: events.classificationOrigin,
          confidence: events.detectionConfidence,
          created: events.createdAt,
          reason: events.dismissalReason,
          dismissedAt: events.dismissedAt,
        })
        .from(events)
        .orderBy(asc(events.id));
      const ordinary = {
        player: SOURCED,
        status: 'detected',
        origin: 'model',
        confidence: CONFIDENT,
        created: ago(0),
        reason: null,
        dismissedAt: null,
      };
      expect(rows).toStrictEqual([
        { ...ordinary, description: 'Harbor City guard dated by a late report.' },
        { ...ordinary, description: 'Harbor City guard repeats an earlier storm.' },
        { ...ordinary, description: 'Harbor City guard reported with a long description.' },
        {
          ...ordinary,
          description: 'Harbor City guard noticed after his game began.',
          origin: 'user',
          confidence: null,
          created: new Date(FIRST_TIP_OFF + HOUR_MS),
        },
        {
          ...ordinary,
          description: 'Harbor City guard mentioned in passing.',
          status: 'dismissed',
          reason: 'not_an_event',
          created: ago(2 * HOUR_MS),
          dismissedAt: ago(HOUR_MS),
        },
        { ...ordinary, description: 'Harbor City guard covered by three outlets.' },
      ]);
      await expect(
        db
          .select({
            description: events.description,
            mark: eventMarks.mark,
            status: eventMarks.status,
            setAt: eventMarks.setAt,
            resolvedAt: eventMarks.resolvedAt,
          })
          .from(eventMarks)
          .innerJoin(events, eq(events.id, eventMarks.playerEventId))
          .orderBy(asc(eventMarks.id)),
      ).resolves.toStrictEqual(
        (
          [
            ['Harbor City guard dated by a late report.', 'dating_to_verify'],
            ['Harbor City guard repeats an earlier storm.', 'possible_historical_duplicate'],
            ['Harbor City guard reported with a long description.', 'description_to_review'],
          ] as const
        ).map(([description, mark]) => ({
          description,
          mark,
          status: 'set',
          setAt: ago(0),
          resolvedAt: null,
        })),
      );
      await expect(
        db
          .select({
            description: events.description,
            to: eventStatusChanges.toStatus,
            reason: eventStatusChanges.dismissalReason,
            changedAt: eventStatusChanges.changedAt,
          })
          .from(eventStatusChanges)
          .innerJoin(events, eq(events.id, eventStatusChanges.playerEventId)),
      ).resolves.toStrictEqual([
        {
          description: 'Harbor City guard mentioned in passing.',
          to: 'dismissed',
          reason: 'not_an_event',
          changedAt: ago(HOUR_MS),
        },
      ]);
    });

    it('[DET-33] [CL-DET-16] dates the late event a day before the tip-off of the first game of the season and creates it an hour after', async () => {
      await load(db, [EVENTS]);

      await expect(
        db
          .select({ referenceAt: events.referenceAt, createdAt: events.createdAt })
          .from(events)
          .where(eq(events.description, 'Harbor City guard noticed after his game began.')),
      ).resolves.toStrictEqual([
        {
          referenceAt: new Date(FIRST_TIP_OFF - DAY_MS),
          createdAt: new Date(FIRST_TIP_OFF + HOUR_MS),
        },
      ]);
    });

    it('[DET-27] [DET-30] sources the event of three articles by attachments of a source of their own, the first giving the date', async () => {
      await load(db, [EVENTS]);

      await expect(
        db
          .select({
            event: events.description,
            title: articles.title,
            outlet: articles.outletName,
            source: pressSources.outletName,
            status: articles.processingStatus,
            publishedAt: articles.retainedPublishedAt,
            isReference: articleAttachments.isReference,
            outcome: classificationFacts.outcome,
            reason: classificationFacts.notRelevantReason,
            confidence: classificationFacts.detectionConfidence,
            part: articleParts.status,
            kind: articleParts.queueEntryKind,
            player: articleParts.playerId,
          })
          .from(articleAttachments)
          .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
          .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
          .innerJoin(events, eq(events.id, articleAttachments.playerEventId))
          .innerJoin(
            classificationFacts,
            eq(classificationFacts.id, articleAttachments.classificationFactId),
          )
          .innerJoin(
            classificationResults,
            eq(classificationResults.id, classificationFacts.classificationResultId),
          )
          .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
          .orderBy(asc(articleAttachments.id)),
      ).resolves.toStrictEqual(
        ['first', 'second', 'third'].map((rank, index) => ({
          event: 'Harbor City guard covered by three outlets.',
          title: `Three outlets cover the guard, ${rank} report`,
          outlet: 'Marlow Bay Sports Wire',
          source: 'Marlow Bay Sports Wire',
          status: 'attached',
          publishedAt: ago((3 - index) * HOUR_MS),
          isReference: rank === 'first',
          outcome: 'attached',
          reason: null,
          confidence: CONFIDENT,
          part: 'classified',
          kind: null,
          player: SOURCED,
        })),
      );
    });

    it('[DET-33] [CL-DET-16] gives the mark detected after tip-off to the late event alone, read from his expected game of the season, an earlier season being stored too', async () => {
      await insertLeagueSeason(db, '2025-26');
      const player = await insertPlayer(db, { source: 'p05' });
      await insertBoxScores(db, { playerId: player.id, source: 'p05', season: '2025-26' });
      await load(db, [EVENTS]);

      const rows = await db.select().from(events).orderBy(asc(events.id));
      const marks: [string, boolean, string | null][] = [];
      for (const row of rows) {
        const reference = row.referenceAt === null ? null : toEpochMs(row.referenceAt.getTime());
        const expected =
          reference === null ? null : await expectedGame(db, row.playerId, reference);
        const isLate = isDetectedAfterTipOff({
          createdAt: toEpochMs(row.createdAt.getTime()),
          measuredGameStartAt: null,
          expectedGameStartAt: expected === null ? null : expected.game.scheduledStartAt,
        });
        marks.push([row.description, isLate, expected === null ? null : expected.game.season]);
      }

      // The other events are dated now, after every game of the league's season.
      expect(marks).toStrictEqual([
        ['Harbor City guard dated by a late report.', false, null],
        ['Harbor City guard repeats an earlier storm.', false, null],
        ['Harbor City guard reported with a long description.', false, null],
        ['Harbor City guard noticed after his game began.', true, '2026-27'],
        ['Harbor City guard mentioned in passing.', false, null],
        ['Harbor City guard covered by three outlets.', false, null],
      ]);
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
