import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  caseHistoryEntries,
  caseManualDecisions,
  caseReviewFlags,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  eventSources,
} from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertPlayer,
  insertValidCase,
  MEDIA_STORM,
  playerWithEveryStatus,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { getCase } from './case-detail';

import type { Database } from '@/lib/db';
import type { PlayerWithEveryStatus } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const HALF_HOUR_MS = HOUR_MS / 2;
/** Far above the ids that the identity gives the other decisions of the file. */
const FIRST_DECISION_ID = 9001;
const SOURCE_URL = 'https://news.example.com/2024/11/11/storm';
const ANY_ID: unknown = expect.any(Number);
const ANY_DAY: unknown = expect.any(String);

/** `value`, which the test expects to be there. */
function present<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

/** The one source of an event, a report under `path`. */
function sourceOf(playerEventId: number, path: string) {
  return {
    playerEventId,
    position: 1,
    url: `https://news.example.com/${path}`,
    cleanedUrl: `https://news.example.com/${path}`,
    publicationDateOn: '2024-10-23',
  };
}

describe('the detail of a case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: PlayerWithEveryStatus;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const database = await createTestDatabase();
    const restoreClock = installFakeClock(fixedClock(AT));
    db = database.db;
    world = await playerWithEveryStatus(db, await profiledPlayer(db));
    close = async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);
  afterAll(async () => close());

  it('[SEN-11] [SEN-12] [SEN-18] [IHM-25] gives an excluded case its criterion with its values, its event with its context indications and their origin, and its calculation', async () => {
    const { excluded } = world;
    const detail = await getCase(db, excluded.id);

    expect(detail).toMatchObject({
      id: excluded.id,
      status: 'excluded',
      criteria: [
        {
          criterion: 'unusual_stakes',
          condition: 'flagged',
          triggeringValues: { gameStakes: 'high' },
        },
      ],
      measuredGameScore: excluded.measuredGameScore,
      hasRoundedMinutes: true,
      playingTimeThresholdMinutes: excluded.playingTimeThresholdMinutes,
      teamGamesMissedBefore: excluded.teamGamesMissedBefore,
      opponentStrengthNotEvaluable: true,
      stakesNotEvaluable: false,
      minutes: excluded.measuredMinutes,
      performanceIndex: excluded.performanceIndex,
      normalizedGap: excluded.normalizedGap,
      reviewFlags: [],
      decisions: [],
      history: [],
    });
    expect(detail?.events).toStrictEqual([
      {
        id: ANY_ID,
        origin: 'historical',
        referenceDateOn: ANY_DAY,
        referenceAt: null,
        description: 'Every outlet covered the player on the same day.',
        sources: [],
        derivedGame: null,
        injuryReturn: 'unknown',
        injuryReturnOrigin: null,
        gameStakes: 'high',
        gameStakesOrigin: 'research',
      },
    ]);
  });

  it('[SEN-02] [IHM-25] [CL-VUE-15] gives a calendar-derived case its derived game and the birthday it was derived from', async () => {
    const { birthday } = world;

    await expect(getCase(db, birthday.tracked.id)).resolves.toMatchObject({
      origin: 'tracked',
      events: [
        {
          id: birthday.event.id,
          origin: 'calendar',
          sources: [],
          derivedGame: {
            id: birthday.gameId,
            gameDay: '2026-10-26',
            basis: { kind: 'birthday', month: 10, day: 26 },
          },
        },
      ],
    });
  });

  it('[SEN-16] [SEN-17] [IHM-25] [CL-VUE-15] gives a case its sources with their links, its review flags, its manual decisions and its history, oldest first', async () => {
    const [measured] = world.profiled.cases;
    const [event] = world.profiled.events;
    const { id: caseId, measuredGameId: gameId } = present(measured);
    const measuredGameId = present(gameId ?? undefined);
    const playerEventId = present(event).id;
    await db.insert(eventSources).values([
      {
        playerEventId,
        position: 2,
        url: `${SOURCE_URL}?ref=feed`,
        cleanedUrl: `${SOURCE_URL}-2`,
        publicationDateOn: '2024-10-22',
        linkStatus: 'not_found',
      },
      {
        playerEventId,
        position: 1,
        url: SOURCE_URL,
        cleanedUrl: SOURCE_URL,
        outlet: 'The Daily Example',
        title: 'A storm around the guard',
        publicationDateOn: '2024-10-21',
      },
    ]);
    await db.insert(caseReviewFlags).values([
      {
        caseId,
        flag: 'ejection',
        measuredGameId,
        raisedAt: new Date(AT),
        acknowledgedAt: new Date(AT),
      },
      {
        caseId,
        flag: 'manual_decision_to_review',
        measuredGameId,
        raisedAt: new Date(AT - HOUR_MS),
      },
    ]);
    await db.insert(caseManualDecisions).values({
      caseId,
      decidedAt: new Date(AT - HOUR_MS),
      kind: 'exclude',
      exclusionReason: 'other_confounding_factor',
      comment: 'A family matter that week.',
      previousStatus: 'measured',
      measuredGameId,
    });
    await db.insert(caseHistoryEntries).values({
      caseId,
      recordedAt: new Date(AT - HOUR_MS),
      status: 'measured',
      measuredGameId,
      normalizedGap: 0.5,
      gapStatus: 'final',
      cause: 'stats_correction',
    });

    const detail = await getCase(db, caseId);

    expect(detail?.events[0]?.sources).toStrictEqual([
      {
        url: SOURCE_URL,
        outlet: 'The Daily Example',
        title: 'A storm around the guard',
        publicationDateOn: '2024-10-21',
        linkStatus: null,
      },
      {
        url: `${SOURCE_URL}?ref=feed`,
        outlet: null,
        title: null,
        publicationDateOn: '2024-10-22',
        linkStatus: 'not_found',
      },
    ]);
    expect(detail?.reviewFlags).toStrictEqual([
      {
        flag: 'manual_decision_to_review',
        measuredGameId,
        raisedAt: AT - HOUR_MS,
        acknowledgedAt: null,
      },
      { flag: 'ejection', measuredGameId, raisedAt: AT, acknowledgedAt: AT },
    ]);
    expect(detail?.decisions).toStrictEqual([
      {
        decidedAt: AT - HOUR_MS,
        kind: 'exclude',
        exclusionReason: 'other_confounding_factor',
        reinstatementReason: null,
        comment: 'A family matter that week.',
        previousStatus: 'measured',
        measuredGameId,
      },
    ]);
    expect(detail?.history).toStrictEqual([
      {
        recordedAt: AT - HOUR_MS,
        status: 'measured',
        statusReason: null,
        measuredGameId,
        normalizedGap: 0.5,
        gapStatus: 'final',
        cause: 'stats_correction',
      },
    ]);
  });

  it('[SEN-17] [CL-SEN-12] gives the manual decisions of a case in the order they were recorded, by id, whatever their instants and the order of their rows', async () => {
    const { id: caseId, measuredGameId: gameId } = present(world.profiled.cases[2]);
    const measuredGameId = present(gameId ?? undefined);
    const exclusion = {
      caseId,
      kind: 'exclude',
      exclusionReason: 'playing_time',
      previousStatus: 'measured',
      measuredGameId,
    } as const;
    // Recorded as 9001 (12:00), 9002 (11:00, the clock stepped back), 9003 (12:30): the id order
    // differs from either order of the instants. The rows are stored as 9002, 9001, 9003, so that
    // a read without an order differs from it too.
    await db
      .insert(caseManualDecisions)
      .overridingSystemValue()
      .values([
        {
          id: FIRST_DECISION_ID + 1,
          caseId,
          decidedAt: new Date(AT - HOUR_MS),
          kind: 'reinstate',
          reinstatementReason: 'incorrect_context_indication',
          previousStatus: 'excluded',
          measuredGameId,
        },
        { ...exclusion, id: FIRST_DECISION_ID, decidedAt: new Date(AT) },
        { ...exclusion, id: FIRST_DECISION_ID + 2, decidedAt: new Date(AT + HALF_HOUR_MS) },
      ]);

    const detail = await getCase(db, caseId);

    expect(detail?.decisions.map(({ kind, decidedAt }) => ({ kind, decidedAt }))).toStrictEqual([
      { kind: 'exclude', decidedAt: AT },
      { kind: 'reinstate', decidedAt: AT - HOUR_MS },
      { kind: 'exclude', decidedAt: AT + HALF_HOUR_MS },
    ]);
  });

  it('[SEN-05] [IHM-25] gives each event of a case that groups two its own sources', async () => {
    const { profiled } = world;
    const caseId = present(profiled.cases[1]).id;
    const first = present(profiled.events.find((event) => event.caseId === caseId));
    const second = await insertHistoricalEvent(db, {
      playerId: profiled.player.id,
      originImportId: profiled.imported.id,
      overrides: { referenceDateOn: first.referenceDateOn, caseId },
    });
    await db
      .insert(eventSources)
      .values([sourceOf(second.id, 'second-report'), sourceOf(first.id, 'first-report')]);

    const detail = await getCase(db, caseId);

    expect(
      detail?.events.map(({ id, sources }) => ({ id, urls: sources.map(({ url }) => url) })),
    ).toStrictEqual([
      { id: first.id, urls: ['https://news.example.com/first-report'] },
      { id: second.id, urls: ['https://news.example.com/second-report'] },
    ]);
  });

  it('[SEN-06] [SEN-18] gives a co-occurring case the other types it shares its game with', async () => {
    const caseId = world.birthday.tracked.id;
    await db.insert(caseTriggeredCriteria).values({
      caseId,
      criterion: 'co_occurring',
      condition: null,
      triggeringValues: { coOccurringTypeIds: ['media-storm', 'trade-rumor'] },
    });

    const detail = await getCase(db, caseId);

    expect(detail?.criteria).toStrictEqual([
      {
        criterion: 'co_occurring',
        condition: null,
        triggeringValues: { coOccurringTypeIds: ['media-storm', 'trade-rumor'] },
      },
    ]);
  });

  it('[SEN-06] [CL-SEN-06] [CL-SEN-29] marks co-occurring the cases of his that share a game with a validated type, whatever their state and the parameter', async () => {
    const { excluded, profiled, notMeasurable } = world;
    const playerId = profiled.player.id;
    const measuredGameId = present(excluded.measuredGameId ?? undefined);
    const proposed = await insertEventType(db, {
      id: 'proposed-rumor',
      name: 'Proposed rumor',
      status: 'proposed',
    });
    const birthdayCase = await insertValidCase(db, {
      playerId,
      measuredGameId,
      overrides: { eventTypeId: BIRTHDAY },
    });
    const proposedCase = await insertValidCase(db, {
      playerId,
      measuredGameId,
      overrides: { eventTypeId: proposed.id },
    });
    const ids = [excluded.id, birthdayCase.id, proposedCase.id, notMeasurable.id];
    const otherGame = present(profiled.cases[0]).id;

    const details = await Promise.all(
      [...ids, otherGame].map(async (caseId) => getCase(db, caseId)),
    );

    expect(
      details.map((detail) => ({
        isCoOccurring: detail?.isCoOccurring,
        types: detail?.coOccurringTypeIds,
      })),
    ).toStrictEqual([
      { isCoOccurring: true, types: [BIRTHDAY] },
      { isCoOccurring: true, types: [MEDIA_STORM] },
      { isCoOccurring: true, types: [BIRTHDAY, MEDIA_STORM] },
      { isCoOccurring: false, types: [] },
      { isCoOccurring: false, types: [] },
    ]);
    expect(details[0]?.criteria.map(({ criterion }) => criterion)).toStrictEqual([
      'unusual_stakes',
    ]);
  });

  it('[SEN-06] [CL-SEN-06] counts no case of another followed player on the same game', async () => {
    const lonely = present(world.profiled.cases[0]);
    const measuredGameId = present(lonely.measuredGameId ?? undefined);
    const teammate = await insertPlayer(db, { source: 'p05' });
    const rumor = await insertEventType(db, { id: 'arena-rumor', name: 'Arena rumor' });
    await db.insert(cases).values({
      playerId: teammate.id,
      eventTypeId: rumor.id,
      origin: 'historical',
      status: 'awaiting_game',
      statusReason: 'statistics_pending',
      referenceInstantOrigin: 'known_in_advance',
      measuredGameId,
      createdAt: new Date(AT),
      computedAt: new Date(AT),
    });

    const detail = await getCase(db, lonely.id);

    expect({
      isCoOccurring: detail?.isCoOccurring,
      types: detail?.coOccurringTypeIds,
    }).toStrictEqual({ isCoOccurring: false, types: [] });
  });

  it('[IHM-25] answers null for a case that does not exist', async () => {
    await expect(getCase(db, 0)).resolves.toBeNull();
  });
});
