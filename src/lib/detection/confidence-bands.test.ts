import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, parameterOverrides } from '@/lib/db';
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

import { dismissalRateByBand } from './confidence-bands';

import type { Database } from '@/lib/db';

const P01 = leaguePlayerId('p01');
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PERIOD_START = toEpochMs(Date.UTC(2031, 2, 10));
const PERIOD = { from: PERIOD_START, to: toEpochMs(PERIOD_START + DAY_MS) };

/** The instant `offset` milliseconds after the start of the period. */
const inPeriod = (offset: number): Date => new Date(PERIOD_START + offset);

/** A database of its own with the media storm and the first invented player, at a fixed instant. */
async function seededDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  await insertEventType(opened.db);
  await insertPlayer(opened.db);
  return opened.db;
}

type Seeded = Readonly<{
  confidence: number | null;
  origin?: 'model' | 'user';
  isDismissed?: boolean;
  at?: number;
}>;

/** Writes the detected events, at `at` milliseconds into the period, dismissed or not. */
async function seeded(db: Database, events: readonly Seeded[]): Promise<void> {
  for (const { confidence, origin = 'model', isDismissed = false, at = HOUR_MS } of events) {
    const dismissal = isDismissed
      ? ({
          detectedStatus: 'dismissed',
          dismissalReason: 'not_an_event',
          dismissedAt: inPeriod(at),
        } as const)
      : ({ detectedStatus: 'detected' } as const);
    await insertDetectedEvent(db, {
      playerId: P01,
      overrides: {
        createdAt: inPeriod(at),
        detectionConfidence: confidence,
        classificationOrigin: origin,
        ...dismissal,
      },
    });
  }
}

/** The expected row of a band: `from` null is the user-origin row. */
const row = (expected: {
  from: number | null;
  to: number;
  events: number;
  dismissed: number;
  dismissalRate: number;
}) => ({
  band: expected.from === null ? null : { from: expected.from, to: expected.to },
  events: expected.events,
  dismissed: expected.dismissed,
  dismissalRate: expected.dismissalRate,
});

/** Overrides the width of the bands, as the owner saves it. */
async function widthOf(db: Database, width: number): Promise<void> {
  await db.insert(parameterOverrides).values({
    parameterKey: 'detection.confidenceBandWidth',
    value: width,
    changedAt: new Date(NOW),
  });
}

describe(
  'the dismissal rate by band of detection confidence',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[DET-56] [DET-25] [CL-DET-24] groups the events by bands of ten points, the last one up to 100, shows only the bands that hold an event and gives each its dismissal rate', async () => {
      const db = await seededDatabase();
      await seeded(db, [
        { confidence: 0, isDismissed: true },
        { confidence: 9 },
        { confidence: 10 },
        { confidence: 19 },
        { confidence: 55, isDismissed: true },
        { confidence: 95 },
        { confidence: 100, isDismissed: true },
        { confidence: 30, at: 0 },
        { confidence: 40, at: DAY_MS },
        { confidence: 65, at: -1 },
      ]);

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates).toStrictEqual([
        row({ from: 0, to: 9, events: 2, dismissed: 1, dismissalRate: 0.5 }),
        row({ from: 10, to: 19, events: 2, dismissed: 0, dismissalRate: 0 }),
        row({ from: 30, to: 39, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: 50, to: 59, events: 1, dismissed: 1, dismissalRate: 1 }),
        row({ from: 90, to: 100, events: 2, dismissed: 1, dismissalRate: 0.5 }),
      ]);
    });

    it('[DET-56] [DET-25] [CL-DET-07] [CL-DET-24] adds one user-origin row, last, for the events that the owner classified, and leaves out the events that are not detected', async () => {
      const db = await seededDatabase();
      await seeded(db, [
        { confidence: 85 },
        { confidence: null, origin: 'user' },
        { confidence: null, origin: 'user', isDismissed: true },
        { confidence: null, origin: 'user' },
      ]);
      const origin = await insertImport(db, {
        request: await insertRequest(db, { playerId: P01 }),
      });
      await insertHistoricalEvent(db, {
        playerId: P01,
        originImportId: origin.id,
        overrides: { createdAt: inPeriod(HOUR_MS) },
      });

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates).toStrictEqual([
        row({ from: 80, to: 89, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: null, to: 0, events: 3, dismissed: 1, dismissalRate: 1 / 3 }),
      ]);
    });

    it('[CL-DET-07] [DET-25] puts an event whose classification origin is the owner in the user-origin row, and leaves out a model event that has no confidence instead of putting it there', async () => {
      const db = await seededDatabase();
      await seeded(db, [
        { confidence: 75 },
        { confidence: null, origin: 'user', isDismissed: true },
        { confidence: null, origin: 'user' },
        { confidence: null },
        { confidence: null, isDismissed: true },
      ]);

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates).toStrictEqual([
        row({ from: 70, to: 79, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: null, to: 0, events: 2, dismissed: 1, dismissalRate: 0.5 }),
      ]);
    });

    it('[DET-56] [DET-25] lists the bands from the lowest whatever the order the events were created in', async () => {
      const db = await seededDatabase();
      await seeded(db, [
        { confidence: 95 },
        { confidence: 5 },
        { confidence: 55 },
        { confidence: 15 },
      ]);

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates.map(({ band }) => band?.from)).toStrictEqual([0, 10, 50, 90]);
    });

    it('[DET-56] [CL-DET-24] gives no row at all when no event was created in the period', async () => {
      const db = await seededDatabase();
      await seeded(db, [{ confidence: 50, at: -HOUR_MS }]);

      await expect(dismissalRateByBand(db, PERIOD)).resolves.toStrictEqual([]);
    });

    it('[DET-56] [CL-DET-24] reads the width of the bands from the parameter, the last band taking what remains up to 100', async () => {
      const db = await seededDatabase();
      await widthOf(db, 25);
      await seeded(db, [
        { confidence: 24 },
        { confidence: 25, isDismissed: true },
        { confidence: 74 },
        { confidence: 75 },
        { confidence: 100 },
      ]);

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates).toStrictEqual([
        row({ from: 0, to: 24, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: 25, to: 49, events: 1, dismissed: 1, dismissalRate: 1 }),
        row({ from: 50, to: 74, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: 75, to: 100, events: 2, dismissed: 0, dismissalRate: 0 }),
      ]);
    });

    it('[DET-56] [CL-DET-24] keeps the top value in the last band when the width does not divide the scale', async () => {
      const db = await seededDatabase();
      await widthOf(db, 30);
      await seeded(db, [{ confidence: 89 }, { confidence: 90 }, { confidence: 100 }]);

      const rates = await dismissalRateByBand(db, PERIOD);

      expect(rates).toStrictEqual([
        row({ from: 60, to: 89, events: 1, dismissed: 0, dismissalRate: 0 }),
        row({ from: 90, to: 100, events: 2, dismissed: 0, dismissalRate: 0 }),
      ]);
    });
  },
);
