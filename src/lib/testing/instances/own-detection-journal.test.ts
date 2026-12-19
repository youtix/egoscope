import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { articleParts, createTestDatabase, followedPlayers, pressSources } from '@/lib/db';
import { dismissalRateByBand, qualityIndicators, runs } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { setOwnerParam } from '../factories/params';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownDetectionJournal } from './own-detection-journal';

import type { JsonValue } from '../instance-scenario';
import type { OwnDetectionJournal } from './own-detection-journal';
import type { Database } from '@/lib/db';

// 20 November 2026, 03:00 UTC: 04:00 on the 20th in Paris, 22:00 on the 19th in New York,
// after the earliest game of the 2026-27 season of the invented league.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 3));
// The owner's day of AT in Paris, from its first instant to the next day's.
const PARIS_DAY = {
  from: toEpochMs(Date.UTC(2026, 10, 19, 23)),
  to: toEpochMs(Date.UTC(2026, 10, 20, 23)),
};
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// The counters that every instance writes, the articles received apart: the n-th counts n.
const COUNTERS = {
  articlesNotPrefilteredIn: 1,
  articlesClassified: 2,
  articlesClassifiedWithoutFact: 3,
  articlesFailed: 4,
  articlesStillQueued: 5,
  factsAttachedToExistingEvent: 6,
  factsBelowThreshold: 7,
  factsBelowCoverageThreshold: 8,
  factsOld: 9,
  factsAlreadyReportedByBacktest: 10,
  proposalsSubmitted: 11,
  occurrencesAdded: 12,
  descriptionsReplaced: 13,
  eventsCreated: 14,
  quotaCallsUsed: 15,
  quotaCallsLeft: 16,
};
// The row of the quality indicators that the model of an instance gets.
const MODEL_ROW = {
  eventsDetected: 5,
  dismissals: [
    { reason: 'not_an_event', beforeTipOff: 1, afterTipOff: 0 },
    { reason: 'old_fact', beforeTipOff: 0, afterTipOff: 1 },
  ],
  corrections: 1,
  rescues: 1,
  proposalsSubmitted: 0,
};

describe('ownDetectionJournal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnDetectionJournal>().toExtend<JsonValue>();
    expectTypeOf(ownDetectionJournal.write).returns.resolves.toEqualTypeOf<OwnDetectionJournal>();
  });

  it('[DET-55] writes a run of the detection started now, whose journal entry holds counters that all differ, the articles received the key’s own', async () => {
    const written = await ownDetectionJournal.write(db, A);

    const counters = { articlesReceived: 7279, ...COUNTERS };
    expect(written).toStrictEqual({
      day: '2026-11-20',
      counters,
      modelId: 'Invented/journal-model-188785e9f1',
    });
    await expect(runs(db)).resolves.toMatchObject([
      { taskKey: 'detection', startedAt: AT, counters },
    ]);
    expect(new Set(Object.values(counters)).size).toBe(Object.keys(counters).length);
  });

  it('[DET-56] [CL-DET-15] gives the model of the key a row of its own: five events, one dismissed before tip-off and one after, one corrected and one rescued, and leaves the owner’s event to the row of no model', async () => {
    await ownDetectionJournal.write(db, A);

    await expect(qualityIndicators(db, PARIS_DAY)).resolves.toStrictEqual([
      { modelId: 'Invented/journal-model-188785e9f1', ...MODEL_ROW },
      {
        modelId: null,
        eventsDetected: 1,
        dismissals: [],
        corrections: 0,
        rescues: 0,
        proposalsSubmitted: 0,
      },
    ]);
  });

  it('[DET-25] [CL-DET-24] puts the events of the model in four bands, and the owner’s event in the user-origin row', async () => {
    await ownDetectionJournal.write(db, A);

    await expect(dismissalRateByBand(db, PARIS_DAY)).resolves.toStrictEqual([
      { band: { from: 60, to: 69 }, events: 1, dismissed: 0, dismissalRate: 0 },
      { band: { from: 70, to: 79 }, events: 1, dismissed: 1, dismissalRate: 1 },
      { band: { from: 80, to: 89 }, events: 2, dismissed: 1, dismissalRate: 0.5 },
      { band: { from: 90, to: 100 }, events: 1, dismissed: 0, dismissalRate: 0 },
      { band: null, events: 1, dismissed: 0, dismissalRate: 0 },
    ]);
  });

  it('writes the player paused and the source withdrawn, and leaves no article waiting in the queue', async () => {
    await ownDetectionJournal.write(db, A);

    await expect(
      db
        .select({ name: followedPlayers.displayName, status: followedPlayers.status })
        .from(followedPlayers),
    ).resolves.toStrictEqual([{ name: 'Ilmar Quenby 188785e9f1', status: 'paused' }]);
    await expect(
      db
        .select({ outlet: pressSources.outletName, status: pressSources.activationStatus })
        .from(pressSources),
    ).resolves.toStrictEqual([{ outlet: 'Quenby Courier 188785e9f1', status: 'withdrawn' }]);
    await expect(
      db.select().from(articleParts).where(eq(articleParts.status, 'pending')),
    ).resolves.toStrictEqual([]);
  });

  it('answers the owner’s day in the zone of display.timeZone', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');

    await expect(ownDetectionJournal.write(db, A)).resolves.toMatchObject({ day: '2026-11-19' });
  });

  it('writes one instance per key, each with its own model and articles received, and knows which keys it wrote', async () => {
    await expect(ownDetectionJournal.exists(db, A)).resolves.toBe(false);

    await ownDetectionJournal.write(db, A);
    const second = await ownDetectionJournal.write(db, B);

    await expect(
      Promise.all([ownDetectionJournal.exists(db, A), ownDetectionJournal.exists(db, B)]),
    ).resolves.toStrictEqual([true, true]);
    expect(second.counters.articlesReceived).toBe(56_673);
    const rows = await qualityIndicators(db, PARIS_DAY);
    expect(rows.map((row) => row.modelId)).toStrictEqual([
      'Invented/journal-model-188785e9f1',
      'Invented/journal-model-d97933a0b4',
      null,
    ]);
    await expect(runs(db)).resolves.toHaveLength(2);
  });
});
