import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  backtestCoveragePeriods,
  backtestRequests,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
} from '@/lib/db';
import { checklistFor } from '@/lib/taxonomy';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeToSplit } from './own-type-to-split';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeToSplit } from './own-type-to-split';
import type { Database } from '@/lib/db';
import type { SplitSheet } from '@/lib/taxonomy';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '3f0c8a12b4';
const B = '9e41d7c0a6';
const A_UUID: unknown = expect.any(String);

/** A complete sheet named `name`, its eight points confirmed, as the split journey writes it. */
function sheetNamed(name: string): SplitSheet {
  return {
    sheet: {
      name,
      definition: 'A public answer of the player to one person.',
      inclusionCriteria: 'The player names the person in public.',
      exclusionCriteria: 'A private message that the press reports.',
      datingRule: 'The day of the first article that reports the answer.',
      genericExample: 'A player answers a columnist after a game.',
      documentationDifficulty: 'medium',
    },
    confirmed: checklistFor({ calendarDerivation: null }),
  };
}

/** The rows of the instance that `written` answers, read as the database holds them. */
async function rowsOf(db: Database, written: OwnTypeToSplit) {
  return {
    type: await db.select().from(eventTypes).where(eq(eventTypes.id, written.eventType.id)),
    player: await db
      .select()
      .from(followedPlayers)
      .where(eq(followedPlayers.id, written.player.id)),
    requests: await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.playerId, written.player.id)),
    coverage: await db
      .select()
      .from(backtestCoveragePeriods)
      .where(eq(backtestCoveragePeriods.eventTypeId, written.eventType.id)),
    events: await db
      .select()
      .from(events)
      .where(eq(events.eventTypeId, written.eventType.id))
      .orderBy(asc(events.referenceDateOn)),
  };
}

describe('ownTypeToSplit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnTypeToSplit>().toExtend<JsonValue>();
    expectTypeOf(ownTypeToSplit.write).returns.resolves.toEqualTypeOf<OwnTypeToSplit>();
  });

  it('[TAX-29] writes a validated research type of its own, a paused player whose import covers it, and two events of it, and answers what it wrote', async () => {
    const written = await ownTypeToSplit.write(db, A);

    expect(written).toStrictEqual({
      eventType: { id: 'own-split-3f0c8a12b4', name: 'Type to split 3f0c8a12b4' },
      player: { id: A_UUID, name: 'Linden Marrow 3f0c8a12b4', status: 'paused' },
      eventCount: 2,
    });
    await expect(rowsOf(db, written)).resolves.toMatchObject({
      type: [{ status: 'validated', calendarDerivation: null, currentVersionNumber: 1 }],
      player: [{ displayName: written.player.name, status: 'paused' }],
      requests: [{ status: 'imported' }],
      coverage: [{ playerId: written.player.id, startOn: '2023-10-24', endOn: '2026-11-08' }],
      events: [
        {
          origin: 'historical',
          sheetEventTypeId: written.eventType.id,
          referenceDateOn: '2024-11-20',
          description: 'The player answered a columnist in public, time 1, instance 3f0c8a12b4.',
        },
        {
          origin: 'historical',
          sheetEventTypeId: written.eventType.id,
          referenceDateOn: '2025-02-11',
          description: 'The player answered a columnist in public, time 2, instance 3f0c8a12b4.',
        },
      ],
    });
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeToSplit.exists(db, A)).resolves.toBe(false);

    await ownTypeToSplit.write(db, A);

    await expect(ownTypeToSplit.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeToSplit.exists(db, B)).resolves.toBe(false);
  });

  it('[TAX-29] lets a journey split the type of its instance, marking its two events, without touching the type of another', async () => {
    const mine = await ownTypeToSplit.write(db, A);
    const other = await ownTypeToSplit.write(db, B);
    // The split wakes the recalculation through the wake plan, which the process's fake holds.
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    const { split } = await import('@/lib/taxonomy');

    const made = await db.transaction(async (tx) =>
      split(tx, mine.eventType.id, {
        sheets: [sheetNamed(`Answer to a coach ${A}`), sheetNamed(`Answer to a columnist ${A}`)],
        coversMore: false,
        expectedVersion: 1,
      }),
    );

    expect(made).toMatchObject({ ok: true, value: { markedToDistribute: mine.eventCount } });
    await expect(rowsOf(db, other)).resolves.toMatchObject({
      type: [{ status: 'validated' }],
      events: [{ typeLinkMark: null }, { typeLinkMark: null }],
    });
  });
});
