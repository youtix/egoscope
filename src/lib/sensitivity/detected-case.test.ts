import { asc, eq, sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { caseHistoryEntries, cases, createTestDatabase, events, recalculationJobs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { createCaseOfDetectedEvent } from './detected-case';

import type { Database } from '@/lib/db';

// Thursday 15 January 2026, 15:00 UTC: the clock of the tests.
const NOW = toEpochMs(Date.UTC(2026, 0, 15, 15, 0));
// 09:30 UTC that day: the reference instant of the detected event, its earliest article.
const PUBLISHED = Date.UTC(2026, 0, 15, 9, 30);
// 14:05 UTC that day, to the microsecond, finer than a JavaScript date: its recording.
const RECORDED = '2026-01-15 14:05:00.123456+00';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const TRADE_RUMOR = 'trade-rumor';
const UNKNOWN_EVENT = 999_999;

/** A database of the test's own at the clock NOW, with the media storm and p01. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  await insertEventType(created.db);
  await insertPlayer(created.db);
  return created.db;
}

/** The message of the bug thrown for `eventId`. */
const refusal = (eventId: number) =>
  `Event ${String(eventId)} is not a detected event without a case`;

const create = async (db: Database, eventId: number) =>
  db.transaction(async (tx) => createCaseOfDetectedEvent(tx, eventId));

/** Every case, with whether it was created at the very instant its events were recorded. */
async function casesOf(db: Database) {
  const rows = await db
    .select({
      id: cases.id,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      origin: cases.origin,
      status: cases.status,
      statusReason: cases.statusReason,
      referenceInstantAt: cases.referenceInstantAt,
      referenceInstantOrigin: cases.referenceInstantOrigin,
      measuredGameId: cases.measuredGameId,
      computedAt: cases.computedAt,
      isCreatedAtRecording: sql<boolean>`${cases.createdAt} = (select ${events.createdAt} from ${events} where ${events.caseId} = ${cases.id})`,
    })
    .from(cases)
    .orderBy(asc(cases.id));
  return rows;
}

describe('the case of a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-37] [SUI-01] [CL-SEN-02] writes the event’s own case, tracked, awaiting its game not played yet, created at the event’s recording, at its reference instant, with no game, and links the event to it, with no history entry and no job', async () => {
    const db = await database();
    await insertPlayer(db, { source: 'p02' });
    await insertEventType(db, { id: TRADE_RUMOR, name: 'Trade rumor' });
    const event = await insertDetectedEvent(db, {
      playerId: P02,
      overrides: {
        // The event keeps the media storm's sheet, as a merge may leave it (CL-TAX-08): the
        // case takes the event's own type.
        eventTypeId: TRADE_RUMOR,
        referenceAt: new Date(PUBLISHED),
      },
    });
    await db
      .update(events)
      .set({ createdAt: sql`${RECORDED}::timestamptz` })
      .where(eq(events.id, event.id));

    const caseId = await create(db, event.id);

    await expect(casesOf(db)).resolves.toStrictEqual([
      {
        id: caseId,
        playerId: P02,
        eventTypeId: TRADE_RUMOR,
        origin: 'tracked',
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantAt: new Date(PUBLISHED),
        referenceInstantOrigin: 'known_instant',
        measuredGameId: null,
        computedAt: new Date(NOW),
        isCreatedAtRecording: true,
      },
    ]);
    const [linked] = await db.select().from(events).where(eq(events.id, event.id));
    expect(linked?.caseId).toBe(caseId);
    await expect(db.select().from(caseHistoryEntries)).resolves.toStrictEqual([]);
    await expect(db.select().from(recalculationJobs)).resolves.toStrictEqual([]);
  });

  it('[DET-37] throws, writing nothing, for an unknown event, an event that is not detected and a detected event that already has its case', async () => {
    const db = await database();
    const request = await insertRequest(db, { playerId: P01 });
    const imported = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: imported.id,
    });
    const detected = await insertDetectedEvent(db, { playerId: P01 });
    const caseId = await create(db, detected.id);
    const written = await casesOf(db);

    await expect(create(db, UNKNOWN_EVENT)).rejects.toThrow(refusal(UNKNOWN_EVENT));
    await expect(create(db, historical.id)).rejects.toThrow(refusal(historical.id));
    await expect(create(db, detected.id)).rejects.toThrow(refusal(detected.id));
    expect(written.map(({ id }) => id)).toStrictEqual([caseId]);
    await expect(casesOf(db)).resolves.toStrictEqual(written);
  });
});
