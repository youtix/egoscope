import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, games } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { insertDetectedEvent } from './events';
import { insertLeagueSeason } from './games';
import { insertPlayer } from './players';
import { insertEventType, MEDIA_STORM } from './taxonomy';
import {
  insertAwaitingCase,
  insertAwaitingCaseWithEvent,
  insertCalendarCase,
  insertCategoryChange,
  insertDetectedTrackedCase,
  insertForecastVersion,
  insertRegroupingExit,
  insertTrackedCase,
  insertTrackedDecision,
  insertTrackedGameResult,
} from './tracking';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const at = new Date(AT);
const EARLIER = new Date(AT - 3_600_000);
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 10, 22, 0));
const PUBLISHED_AT = toEpochMs(Date.UTC(2026, 10, 10, 16, 0));

describe('the tracking factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('writes a tracked case awaiting its game, created now with no forecast chosen, or the values given', async () => {
    const awaiting = await insertAwaitingCase(db, { playerId });
    const other = await insertAwaitingCase(db, {
      playerId,
      overrides: { createdAt: EARLIER, statusReason: 'precedence_to_verify' },
    });

    expect(awaiting).toMatchObject({
      playerId,
      eventTypeId: MEDIA_STORM,
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      referenceInstantOrigin: 'known_instant',
      referenceInstantAt: at,
      createdAt: at,
      computedAt: at,
      measuredGameId: null,
    });
    expect(other).toMatchObject({ createdAt: EARLIER, statusReason: 'precedence_to_verify' });
    await expect(insertTrackedCase(db, { caseId: awaiting.id })).resolves.toMatchObject({
      caseId: awaiting.id,
      forecastState: null,
      forecastSource: null,
      forecastFrozenAt: null,
      awaitingLateForecast: false,
      category: null,
    });
    await expect(
      insertTrackedCase(db, {
        caseId: other.id,
        overrides: {
          forecastState: 'none',
          forecastSource: 'none',
          forecastFrozenAt: at,
          awaitingLateForecast: true,
        },
      }),
    ).resolves.toMatchObject({ forecastState: 'none', awaitingLateForecast: true });
  });

  it('writes the tracked case of a detected event recorded at its case creation and dated by its reference instant', async () => {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId,
      overrides: { createdAt: at, referenceInstantAt: EARLIER },
    });
    const [event] = await db.select().from(events).where(eq(events.caseId, tracked.caseId));

    expect(event).toMatchObject({
      playerId,
      origin: 'detected',
      createdAt: at,
      referenceAt: EARLIER,
    });
  });

  it('writes a forecast version and a category change of now, or the values given', async () => {
    const { id: caseId } = await insertAwaitingCase(db, { playerId });
    const { id: trackedCaseId } = await insertTrackedCase(db, { caseId });

    await expect(insertForecastVersion(db, { trackedCaseId })).resolves.toMatchObject({
      trackedCaseId,
      effectiveAt: at,
      source: 'none',
      level: null,
    });
    await expect(
      insertForecastVersion(db, { trackedCaseId, overrides: { effectiveAt: EARLIER } }),
    ).resolves.toMatchObject({ effectiveAt: EARLIER });
    await expect(insertCategoryChange(db, { trackedCaseId })).resolves.toMatchObject({
      trackedCaseId,
      changedAt: at,
      category: 'no_forecast',
      normalizedGap: null,
      gapStatus: null,
    });
    await expect(
      insertCategoryChange(db, { trackedCaseId, overrides: { category: 'confirmed' } }),
    ).resolves.toMatchObject({ category: 'confirmed' });
  });

  it('writes a result and a decision of now, or the values given', async () => {
    const { id: caseId } = await insertAwaitingCase(db, { playerId });
    const { id: trackedCaseId } = await insertTrackedCase(db, { caseId });

    await expect(insertTrackedGameResult(db, { trackedCaseId })).resolves.toMatchObject({
      trackedCaseId,
      kind: 'final',
      transmittedAt: at,
      content: {},
    });
    await expect(
      insertTrackedGameResult(db, { trackedCaseId, overrides: { kind: 'indicative' } }),
    ).resolves.toMatchObject({ kind: 'indicative' });
    await expect(insertTrackedDecision(db, { trackedCaseId })).resolves.toMatchObject({
      trackedCaseId,
      kind: 'case_excluded',
      effect: 'exit',
      playerEventId: null,
      decidedAt: at,
      replacedGameStartAt: null,
    });
    await expect(
      insertTrackedDecision(db, {
        trackedCaseId,
        overrides: { kind: 'case_reinstated', effect: 'entry' },
      }),
    ).resolves.toMatchObject({ kind: 'case_reinstated', effect: 'entry' });
  });

  it('writes a regrouping exit tied to its event, with no forecast and no gap, or the values given', async () => {
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId });
    const tie = { playerEventId, playerId, eventTypeId: MEDIA_STORM };

    await expect(insertRegroupingExit(db, tie)).resolves.toMatchObject({
      ...tie,
      overallSubrow: null,
      gapInForecastDirection: null,
    });
    await expect(
      insertRegroupingExit(db, {
        ...tie,
        overrides: { overallSubrow: 'possible_profile', gapInForecastDirection: 0.7 },
      }),
    ).resolves.toMatchObject({ overallSubrow: 'possible_profile', gapInForecastDirection: 0.7 });
  });

  it('writes a media-storm case of origin tracked awaiting its game, with its detected event, and the columns it is given', async () => {
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId,
      createdAt: CREATED_AT,
      publishedAt: PUBLISHED_AT,
    });
    const historical = await insertAwaitingCaseWithEvent(db, {
      playerId,
      createdAt: CREATED_AT,
      publishedAt: PUBLISHED_AT,
      overrides: { origin: 'historical', eventTypeId: 'birthday' },
    });

    expect(written.case).toMatchObject({
      playerId,
      eventTypeId: 'media-storm',
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      createdAt: new Date(CREATED_AT),
      referenceInstantAt: new Date(PUBLISHED_AT),
      referenceInstantOrigin: 'known_instant',
    });
    expect(written.event).toMatchObject({
      caseId: written.case.id,
      origin: 'detected',
      eventTypeId: 'media-storm',
      referenceAt: new Date(PUBLISHED_AT),
    });
    expect(historical.case).toMatchObject({ origin: 'historical', eventTypeId: 'media-storm' });
  });

  it("writes an upcoming birthday case of origin tracked, known in advance, with its calendar event on the game's day", async () => {
    const season = await insertLeagueSeason(db, '2026-27');
    const [derivedGameId = 0] = season.values();
    const written = await insertCalendarCase(db, {
      playerId,
      derivedGameId,
      createdAt: CREATED_AT,
    });
    const [derived] = await db.select().from(games).where(eq(games.id, derivedGameId));

    expect(written.case).toMatchObject({
      playerId,
      eventTypeId: 'birthday',
      origin: 'tracked',
      status: 'awaiting_game',
      createdAt: new Date(CREATED_AT),
      referenceInstantAt: null,
      referenceInstantOrigin: 'known_in_advance',
    });
    expect(written.event).toMatchObject({
      caseId: written.case.id,
      origin: 'calendar',
      eventTypeId: 'birthday',
      derivedGameId,
      referenceDateOn: derived?.gameDayOn,
    });
  });
});
