import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, eventCorrections, events } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recomputeDetected } from './detected-reference';

import type { DetectedRecomputation } from './detected-reference';
import type { Database } from '@/lib/db';

// Wednesday 25 November 2026, 09:00 UTC; the event was dated by an article of the day before
// at 14:00, and an article published at 11:00 the same day attaches to it.
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const REFERENCE_AT = toEpochMs(Date.UTC(2026, 10, 24, 14, 0));
const EARLIER_AT = toEpochMs(Date.UTC(2026, 10, 24, 11, 0));
const CONFIDENCE = 82;
// An identifier that no event of the test holds.
const UNKNOWN_EVENT_ID = 999_999;

// What the stored event holds: a model's event whose results gave no confidence yet.
const HELD: DetectedRecomputation = {
  reference: { at: REFERENCE_AT, precision: 'exact', rule: 'earliest_source' },
  detectionConfidence: null,
  classificationOrigin: 'model',
};
const EARLIER: DetectedRecomputation = {
  ...HELD,
  reference: { ...HELD.reference, at: EARLIER_AT },
};
// Each recomputation changes one value of the stored event alone.
const CHANGES: readonly (readonly [string, DetectedRecomputation])[] = [
  ['the instant', EARLIER],
  ['the precision', { ...HELD, reference: { ...HELD.reference, precision: 'approximate' } }],
  ['the rule', { ...HELD, reference: { ...HELD.reference, rule: 'coverage_threshold' } }],
  ['the confidence', { ...HELD, detectionConfidence: CONFIDENCE }],
  ['the origin', { ...HELD, classificationOrigin: 'user' }],
];

describe('the recomputation of a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let eventId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    ({ id: eventId } = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        referenceAt: new Date(REFERENCE_AT),
        createdAt: new Date(REFERENCE_AT),
        updatedAt: new Date(REFERENCE_AT),
      },
    }));
  }, DATABASE_TEST_TIMEOUT_MS);

  const recompute = async (id: number, next: DetectedRecomputation) =>
    db.transaction(async (tx) => recomputeDetected(tx, id, next));
  const stored = async () => {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    return row;
  };

  it('[DET-31] moves the reference earlier with no correction row, the version counting the change', async () => {
    const outcome = await recompute(eventId, EARLIER);
    expect(outcome.ok && outcome.value.changed).toBe(true);
    expect(await stored()).toMatchObject({
      referenceAt: new Date(EARLIER_AT),
      referenceDatePrecision: 'exact',
      referenceDateRule: 'earliest_source',
      detectionConfidence: null,
      classificationOrigin: 'model',
      rowVersion: 2,
      updatedAt: new Date(NOW),
    });
    expect(await db.select().from(eventCorrections)).toStrictEqual([]);
  });

  it.each(CHANGES)('[CL-DET-07] [CL-DET-27] writes a change of %s alone', async (_, next) => {
    const outcome = await recompute(eventId, next);
    expect(outcome.ok && outcome.value.changed).toBe(true);
    expect(await stored()).toMatchObject({
      referenceAt: new Date(next.reference.at),
      referenceDatePrecision: next.reference.precision,
      referenceDateRule: next.reference.rule,
      detectionConfidence: next.detectionConfidence,
      classificationOrigin: next.classificationOrigin,
      rowVersion: 2,
    });
  });

  it('[CL-IHM-18] writes nothing and keeps the version when nothing differs', async () => {
    const outcome = await recompute(eventId, HELD);
    expect(outcome.ok && outcome.value).toMatchObject({ changed: false, event: { rowVersion: 1 } });
    expect(await stored()).toMatchObject({ rowVersion: 1, updatedAt: new Date(REFERENCE_AT) });
  });

  it('refuses an event that is gone, or that is not a detected one, and writes nothing', async () => {
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    expect(await recompute(UNKNOWN_EVENT_ID, HELD)).toStrictEqual({
      ok: false,
      error: { kind: 'no_longer_exists' },
    });
    expect(await recompute(historical.id, EARLIER)).toStrictEqual({
      ok: false,
      error: { kind: 'not_detected' },
    });
    const [after] = await db.select().from(events).where(eq(events.id, historical.id));
    expect(after).toMatchObject({ rowVersion: 1, referenceAt: null });
  });
});
