import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { cases, createTestDatabase, eventSources, games, teams } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertCalendarType,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { get } from './sheet-detail';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
const CASE_GAP = 0.35;

/** An instant `hours` after AT, as a column takes it. */
const at = (hours: number): Date => new Date(AT + hours * HOUR_MS);
/** The same instant, as the reads give it. */
const ms = (hours: number) => toEpochMs(AT + hours * HOUR_MS);

describe('the events and the outcomes of a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let gameIds: number[];

  /** The game `gameId` with its home and its visiting team, as the database holds them. */
  async function gameOf(gameId: number) {
    const [game] = await db.select().from(games).where(eq(games.id, gameId));
    const [home] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, game?.homeTeamId ?? 0));
    const [away] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, game?.awayTeamId ?? 0));
    return { start: toEpochMs(game?.scheduledStartAt.getTime() ?? 0), home, away };
  }

  /** A measured case of the player at the game, with the gap given. */
  async function measuredCase(measuredGameId: number): Promise<number> {
    const [row] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: 'media-storm',
        origin: 'tracked',
        status: 'measured',
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt: at(-48),
        measuredGameId,
        performanceIndex: 16.2,
        baselineSeason: '2024-25',
        baselinePhase: 'regular_season',
        baselineGameCount: 9,
        baselineMean: 12.4,
        baselineStandardDeviation: 4.125,
        baselineStatus: 'final',
        baselineIsPartial: false,
        normalizedGap: CASE_GAP,
        gapStatus: 'final',
      })
      .returning({ id: cases.id });
    return row?.id ?? 0;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    await insertLeagueSeason(db, '2024-25');
    const rows = await db
      .select({ id: games.id })
      .from(games)
      .orderBy(asc(games.scheduledStartAt), asc(games.id));
    gameIds = rows.map((row) => row.id);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[ALE-08] [ALE-28] [CL-ALE-10] [CL-ALE-13] reads each event live with its own type, the origin of its classification, its issued confidence, its press sources, or the game it is derived from', async () => {
    const [derivedGameId = 0] = gameIds;
    const { start, home, away } = await gameOf(derivedGameId);
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, derivedGameId));
    await insertCalendarType(db);
    const { id: number } = await insertAlertSheet(db, { playerId });
    const initial = await insertSheetSection(db, { alertSheetId: number });
    const birthday = await insertSheetSection(db, {
      alertSheetId: number,
      overrides: { kind: 'later_event', eventTypeId: BIRTHDAY, addedAt: at(1) },
    });
    // Its type was corrected to another than its section's, by the owner.
    const press = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        eventTypeId: TRADE_REQUEST,
        sheetEventTypeId: TRADE_REQUEST,
        classificationOrigin: 'user',
      },
    });
    const derived = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        eventTypeId: BIRTHDAY,
        sheetEventTypeId: BIRTHDAY,
        origin: 'calendar',
        derivedGameId,
        referenceDateOn: '2024-10-22',
        referenceAt: null,
        referenceDatePrecision: null,
        detectedStatus: null,
        referenceDateRule: null,
        classificationOrigin: null,
        description: 'The player plays on his birthday.',
      },
    });
    const { id: pressSourceId } = await insertPressSource(db);
    const later = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: 'Courtside Daily',
        title: 'A late story',
        retainedPublishedAt: at(-1),
      },
    });
    const earlier = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: 'Hoops Wire',
        title: 'An early story',
        retainedPublishedAt: at(-3),
        retainedPublishedAtPrecision: 'approximate',
      },
    });
    for (const article of [later, earlier]) {
      const part = await insertArticlePart(db, { articleId: article.id, playerId });
      const result = await insertClassificationResult(db, { articlePartId: part.id });
      const fact = await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: { detectionConfidence: 85, outcome: 'attached', notRelevantReason: null },
      });
      await insertArticleAttachment(db, {
        articleId: article.id,
        playerEventId: press.id,
        classificationFactId: fact.id,
      });
    }
    const given = (position: number, title: string) => ({
      playerEventId: press.id,
      position,
      url: `https://owner.example.test/${title}`,
      cleanedUrl: `https://owner.example.test/${title}`,
      outlet: null,
      title,
      publicationDateOn: '2026-11-19',
    });
    await db.insert(eventSources).values([given(2, 'second'), given(1, 'first')]);
    await insertSheetEvent(db, {
      sectionId: initial.id,
      playerEventId: press.id,
      overrides: { addedAt: at(1), detectionConfidenceAtIssue: 72 },
    });
    await insertSheetEvent(db, {
      sectionId: birthday.id,
      playerEventId: derived.id,
      overrides: { detectionConfidenceAtIssue: null },
    });
    // An event that joined the section before the press one, though written after it.
    const joinedFirst = await insertDetectedEvent(db, { playerId });
    await insertSheetEvent(db, { sectionId: initial.id, playerEventId: joinedFirst.id });

    const found = await get(db, number);

    const sections = found.ok ? found.value.sections : [];
    expect(sections.map((section) => section.events)).toStrictEqual([
      [
        expect.objectContaining({
          eventId: joinedFirst.id,
          addedAt: AT,
          detectionConfidenceAtIssue: 85,
          eventTypeName: 'Media storm',
          classificationOrigin: 'model',
          origin: { kind: 'press', sources: [] },
        }),
        {
          eventId: press.id,
          sectionId: initial.id,
          addedAt: ms(1),
          detectionConfidenceAtIssue: 72,
          eventTypeId: TRADE_REQUEST,
          eventTypeName: 'Trade request',
          classificationOrigin: 'user',
          description: press.description,
          referenceAt: AT,
          referencePrecision: 'exact',
          detectedStatus: 'detected',
          dismissalReason: null,
          dismissedAt: null,
          context: {
            injuryReturn: press.injuryReturn,
            injuryReturnOrigin: press.injuryReturnOrigin,
            gameStakes: press.gameStakes,
            gameStakesOrigin: press.gameStakesOrigin,
          },
          origin: {
            kind: 'press',
            sources: [
              {
                outlet: 'Hoops Wire',
                title: 'An early story',
                publishedAt: ms(-3),
                precision: 'approximate',
                link: earlier.link,
              },
              {
                outlet: 'Courtside Daily',
                title: 'A late story',
                publishedAt: ms(-1),
                precision: 'exact',
                link: later.link,
              },
              ...['first', 'second'].map((title) => ({
                outlet: null,
                title,
                publishedAt: null,
                precision: null,
                link: `https://owner.example.test/${title}`,
              })),
            ],
          },
        },
      ],
      [
        expect.objectContaining({
          eventId: derived.id,
          sectionId: birthday.id,
          addedAt: AT,
          detectionConfidenceAtIssue: null,
          eventTypeId: BIRTHDAY,
          eventTypeName: "Player's birthday",
          classificationOrigin: null,
          description: 'The player plays on his birthday.',
          referenceAt: null,
          referencePrecision: null,
          origin: {
            kind: 'calendar',
            game: {
              id: derivedGameId,
              scheduledStartAt: start,
              isStartTimeTbd: true,
              homeTeam: home,
              awayTeam: away,
            },
          },
        }),
      ],
    ]);
  });

  it("[ALE-27] [ALE-28] [CL-ALE-12] reads the outcomes one per case, each live from its event's current case, with the profile after it", async () => {
    const [measuredGameId = 0] = gameIds;
    const caseId = await measuredCase(measuredGameId);
    const { id: number } = await insertAlertSheet(db, {
      playerId,
      overrides: { status: 'closed' },
    });
    const section = await insertSheetSection(db, { alertSheetId: number });
    const first = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    const second = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    // Two events without a case: each shows its own outcome.
    const alone = await insertDetectedEvent(db, { playerId });
    const alsoAlone = await insertDetectedEvent(db, { playerId });
    // Another sheet's event, written first, so that no outcome shares its sheet event's id.
    const { id: otherSheet } = await insertAlertSheet(db, { playerId });
    const otherSection = await insertSheetSection(db, { alertSheetId: otherSheet });
    const elsewhere = await insertDetectedEvent(db, { playerId });
    const placedElsewhere = await insertSheetEvent(db, {
      sectionId: otherSection.id,
      playerEventId: elsewhere.id,
    });
    const outcomes: Awaited<ReturnType<typeof insertSheetOutcome>>[] = [];
    for (const event of [second, first, alone, alsoAlone]) {
      const placed = await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
      const outcome = await insertSheetOutcome(db, {
        sheetEventId: placed.id,
        overrides: { recordedAt: at(5) },
      });
      expect(outcome.id).not.toBe(placed.id);
      outcomes.push(outcome);
    }
    await insertSheetOutcome(db, { sheetEventId: placedElsewhere.id });
    const after = await insertSheetSnapshot(db, {
      owner: { outcomeId: outcomes[1]?.id ?? 0 },
      overrides: { validCount: 8, historicalCount: 7, trackedCount: 1 },
    });

    const found = await get(db, number);

    const detail = found.ok ? found.value : undefined;
    expect(detail?.outcomes).toStrictEqual([
      {
        eventId: first.id,
        caseId,
        recordedAt: ms(5),
        profileAfter: {
          meanGap: after.meanGap,
          rangeLow: after.rangeLow,
          rangeHigh: after.rangeHigh,
          validCount: 8,
          historicalCount: 7,
          trackedCount: 1,
          excludedCount: after.excludedCount,
          playerCount: null,
          verdictLevel: after.verdictLevel,
          verdictDirection: after.verdictDirection,
          profileConfidence: after.profileConfidence,
          fragile: after.fragile,
          validCaseThreshold: after.validCaseThreshold,
          computedAt: AT,
          detail: {},
        },
        currentCase: {
          status: 'measured',
          statusReason: null,
          measuredGameId,
          performanceIndex: 16.2,
          baselineMean: 12.4,
          baselineStandardDeviation: 4.125,
          baselineStatus: 'final',
          normalizedGap: CASE_GAP,
          gapStatus: 'final',
        },
      },
      ...[alone, alsoAlone].map((event) => ({
        eventId: event.id,
        caseId: null,
        recordedAt: ms(5),
        profileAfter: null,
        currentCase: null,
      })),
    ]);
    expect(detail?.updates.map((update) => [update.kind, update.playerEventId])).toStrictEqual([
      ['outcome_recorded', second.id],
      ['outcome_recorded', first.id],
      ['outcome_recorded', alone.id],
      ['outcome_recorded', alsoAlone.id],
    ]);
  });
});
