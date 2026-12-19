import fc from 'fast-check';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { byInstant, coverageGroup, thresholdArticle, waitingFacts } from './grouping-coverage';

import type { DatedArticle, WaitingFact } from './grouping-coverage';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Tuesday 10 November 2026, 12:00 UTC: the first article of every window.
const T0 = toEpochMs(Date.UTC(2026, 10, 10, 12, 0));
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 9, 0));
// Three outlets within two days, as the sheets of the specification state it (CL-DET-27).
const THREE_IN_TWO = { outlets: 3, days: 2 } as const;
const TWO_IN_TWO = { outlets: 2, days: 2 } as const;
const OTHER_TYPE = 'public-feud';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;

const at = (days: number): EpochMs => toEpochMs(T0 + days * DAY_MS);

// An article of one of three outlets, on one of the seven days from T0.
const articleShape = fc.record({
  articleId: fc.integer({ min: 1, max: 1000 }),
  outletName: fc.constantFrom('Outlet A', 'Outlet B', 'Outlet C'),
  days: fc.integer({ min: 0, max: 6 }),
});

/** An article of `outletName`, `days` days after T0. */
const article = (articleId: number, outletName: string, days: number): DatedArticle => ({
  articleId,
  outletName,
  at: at(days),
  precision: 'exact',
});

/** A waiting fact of the article. */
const waiting = (dated: DatedArticle): WaitingFact => ({
  ...dated,
  factId: dated.articleId * 10,
  resultId: dated.articleId * 10,
  partId: dated.articleId * 10,
  link: `https://news.example.test/${String(dated.articleId)}`,
  description: null,
  detectionConfidence: 80,
  injuryReturn: null,
  gameStakes: null,
});

describe('the coverage threshold', () => {
  it('[DET-30] orders by instant, then by the article collected first', () => {
    const later = article(1, 'Outlet A', 1);
    const first = article(5, 'Outlet B', 0);
    const second = article(7, 'Outlet C', 0);
    expect([later, second, first].toSorted(byInstant)).toStrictEqual([first, second, later]);
  });

  it('[CL-DET-27] dates at the article that brings the third outlet within two days', () => {
    const dated = [
      article(1, 'Outlet A', 0),
      article(2, 'Outlet A', 0.5),
      article(3, 'Outlet B', 1),
      article(4, 'Outlet C', 3.5),
      article(5, 'Outlet C', 1.5),
    ];
    expect(thresholdArticle(dated, THREE_IN_TWO)).toBe(dated[4]);
    expect(thresholdArticle(dated.slice(0, 4), THREE_IN_TWO)).toBeNull();
  });

  it('[CL-DET-27] counts an article exactly D days earlier, but not one a millisecond more', () => {
    const first = article(1, 'Outlet A', 0);
    const onTheBound = article(2, 'Outlet B', 2);
    const beyond = { ...onTheBound, at: toEpochMs(onTheBound.at + 1) };
    expect(thresholdArticle([first, onTheBound], TWO_IN_TWO)).toBe(onTheBound);
    expect(thresholdArticle([first, beyond], TWO_IN_TWO)).toBeNull();
  });

  it('[CL-DET-27] counts outlets by name, two articles of one outlet counting once', () => {
    expect(
      thresholdArticle([article(1, 'Outlet A', 0), article(2, 'Outlet A', 1)], TWO_IN_TWO),
    ).toBeNull();
  });

  it('[DET-30] with one outlet, gives the earliest article, the first collected at one instant', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(articleShape, { selector: ({ articleId }) => articleId, minLength: 1 }),
        (shapes) => {
          const dated = shapes.map(({ articleId, outletName, days }) =>
            article(articleId, outletName, days),
          );
          const earliest = dated.toSorted(byInstant)[0];
          expect(thresholdArticle(dated, { outlets: 1, days: 0 })).toBe(earliest);
          const reversed = dated.toReversed();
          expect(thresholdArticle(reversed, THREE_IN_TWO)).toBe(
            thresholdArticle(dated, THREE_IN_TWO),
          );
        },
      ),
    );
  });

  it('[CL-DET-27] groups the waiting facts within D days of the article that reaches it', () => {
    const far = waiting(article(1, 'Outlet A', -3));
    const early = waiting(article(2, 'Outlet A', 0.5));
    const late = waiting(article(3, 'Outlet B', 2));
    const after = waiting(article(5, 'Outlet A', 3.5));
    const newcomer = article(4, 'Outlet C', 1);
    const group = coverageGroup([far, early, late, after], newcomer, THREE_IN_TWO);
    // The newcomer, published before the later fact but collected after it, gives the third
    // outlet within two days of that fact, which dates the event; the fact a day and a half
    // after it joins, the one three days before the newcomer does not.
    expect(group).toStrictEqual({ reference: late, members: [early, late, after] });
  });

  it('[CL-DET-27] waits while the newcomer and the facts near it miss the threshold', () => {
    const far = waiting(article(1, 'Outlet A', -2.5));
    const newcomer = article(2, 'Outlet B', 0);
    expect(coverageGroup([far], newcomer, TWO_IN_TWO)).toBeNull();
    const group = coverageGroup([waiting(article(3, 'Outlet A', -2))], newcomer, TWO_IN_TWO);
    expect(group?.reference).toBe(newcomer);
  });

  it('[CL-DET-27] waits when only facts beyond D days of the newcomer reach the threshold together', () => {
    // Two outlets three days before, an hour apart: a pair that a lowered threshold leaves waiting.
    const first = waiting(article(1, 'Outlet A', -3));
    const second = waiting({ ...article(2, 'Outlet B', -3), at: toEpochMs(at(-3) + HOUR_MS) });
    const newcomer = article(3, 'Outlet C', 0);
    expect(coverageGroup([first, second], newcomer, TWO_IN_TWO)).toBeNull();
  });
});

describe(
  'the facts waiting for their coverage threshold',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let pressSourceId: number;
    const playerId = leaguePlayerId('p01');

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(NOW)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
      await insertEventType(db);
      await insertEventType(db, { id: OTHER_TYPE, name: 'Public feud' });
      await insertPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      ({ id: pressSourceId } = await insertPressSource(db));
    }, DATABASE_TEST_TIMEOUT_MS);

    /** A fact of the player's part of an article published at `published`. */
    async function factAt(
      published: EpochMs,
      overrides: Readonly<{
        playerId?: string;
        eventTypeId?: string;
        reason?: 'below_threshold';
      }> = {},
    ): Promise<number> {
      const { id: articleId } = await insertArticle(db, {
        pressSourceId,
        overrides: { retainedPublishedAt: new Date(published), outletName: 'Outlet A' },
      });
      const part = await insertArticlePart(db, {
        articleId,
        playerId: overrides.playerId ?? playerId,
        overrides: CLASSIFIED,
      });
      const result = await insertClassificationResult(db, { articlePartId: part.id });
      const fact = await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: {
          eventTypeId: overrides.eventTypeId ?? 'media-storm',
          notRelevantReason: overrides.reason ?? 'below_coverage_threshold',
        },
      });
      return fact.id;
    }

    it('[CL-DET-27] reads the player’s waiting facts of the type within twice D days, bounds included', async () => {
      const earliest = await factAt(at(-4));
      const latest = await factAt(at(4));
      await factAt(toEpochMs(at(-4) - 1));
      await factAt(toEpochMs(at(4) + 1));
      await factAt(at(0), { reason: 'below_threshold' });
      await factAt(at(0), { eventTypeId: OTHER_TYPE });
      await factAt(at(0), { playerId: leaguePlayerId('p02') });
      const found = await db.transaction(async (tx) =>
        waitingFacts(tx, { playerId, eventTypeId: 'media-storm', around: at(0), days: 2 }),
      );
      expect(
        found.map(({ factId }) => factId).toSorted((left, right) => left - right),
      ).toStrictEqual([earliest, latest]);
      expect(found.find(({ factId }) => factId === earliest)).toMatchObject({
        outletName: 'Outlet A',
        at: at(-4),
        precision: 'exact',
        detectionConfidence: 40,
        description: 'Several outlets covered the guard after his record night.',
      });
    });
  },
);
