import { asc, eq, min } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  eventMarks,
  events,
  eventStatusChanges,
  pressSources,
} from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { isDetectedAfterTipOff } from '@/lib/stats-engine';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertPlayer, leaguePlayerId } from '../factories/players';
import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// The tip-off of the first game of the league's 2026-27 season (19:30 US Eastern, 20 October).
const FIRST_TIP_OFF = Date.UTC(2026, 9, 20, 23, 30);
const EVENTS = 'detected-events-with-every-mark';
const SOURCED = leaguePlayerId('p05');
const CONFIDENT = 88;

/** The instant `ms` before the clock, as a column holds it. */
const ago = (ms: number): Date => new Date(AT - ms);

/** Applies the scenarios, which must all be known. */
async function load(db: Database, names: readonly string[]): Promise<void> {
  await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
}

describe(
  'the detected events of the world of collection and detection, Lot 2',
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

    it('[DET-30] [CA-DET-15] dates the event of three articles at the earliest publication of its articles', async () => {
      await load(db, [EVENTS]);

      const sourced = await db
        .select({ referenceAt: events.referenceAt, earliest: min(articles.retainedPublishedAt) })
        .from(events)
        .innerJoin(articleAttachments, eq(articleAttachments.playerEventId, events.id))
        .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
        .where(eq(events.description, 'Harbor City guard covered by three outlets.'))
        .groupBy(events.referenceAt);

      expect(sourced).toStrictEqual([
        { referenceAt: ago(3 * HOUR_MS), earliest: ago(3 * HOUR_MS) },
      ]);
    });

    it('[DET-43] creates the dismissed event before its dismissal, which the status change records at the same instant', async () => {
      await load(db, [EVENTS]);

      await expect(
        db
          .select({
            referenceAt: events.referenceAt,
            createdAt: events.createdAt,
            dismissedAt: events.dismissedAt,
            changedAt: eventStatusChanges.changedAt,
          })
          .from(events)
          .innerJoin(eventStatusChanges, eq(eventStatusChanges.playerEventId, events.id))
          .where(eq(events.description, 'Harbor City guard mentioned in passing.')),
      ).resolves.toStrictEqual([
        {
          referenceAt: ago(2 * HOUR_MS),
          createdAt: ago(2 * HOUR_MS),
          dismissedAt: ago(HOUR_MS),
          changedAt: ago(HOUR_MS),
        },
      ]);
    });
  },
);
