import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { cases, createTestDatabase, events, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertHistoricalEvent,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { eraseEventData } from './erase';
import { rebuiltCaseOf } from './rebuilt-case';

import type { RebuiltCase } from './rebuilt-case';
import type { CaseRow } from './types';
import type { Database } from '@/lib/db';
import type { EventRow, ProfiledPlayer } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The instants the tests record events at, a minute apart.
const RECORDING_DAY = Date.UTC(2026, 10, 2, 12);
const MINUTE_MS = 60_000;
// An instant with microseconds, which a copy through a JavaScript date would lose.
const RECORDED = '2026-11-02 12:01:00.123456+00';
// Identifiers of our own, far above those the database generates.
const LOW_ID = 900_001;
const HIGH_ID = 900_002;

/** The instant `minutes` after the recording day's noon. */
const at = (minutes: number): Date => new Date(toEpochMs(RECORDING_DAY + minutes * MINUTE_MS));

describe('what the rebuild of a case will write', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: ProfiledPlayer;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    world = await profiledPlayer(db);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The profiled player's first case and its one imported event, recorded at `createdAt`. */
  async function profiledCase(
    createdAt: Date,
  ): Promise<Readonly<{ row: CaseRow; event: EventRow }>> {
    const row = world.cases.at(0);
    if (row === undefined) {
      throw new Error('The first profiled case');
    }
    const event = world.events.find((candidate) => candidate.caseId === row.id);
    if (event === undefined) {
      throw new Error('The event of the first profiled case');
    }
    await db.update(events).set({ createdAt }).where(eq(events.id, event.id));
    return { row, event };
  }

  /** A case of the profiled player for `eventTypeId` that no event names yet. */
  async function emptyCase(eventTypeId: string): Promise<number> {
    const [row] = await db
      .insert(cases)
      .values({
        playerId: world.player.id,
        eventTypeId,
        origin: 'tracked',
        createdAt: at(0),
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantOrigin: 'known_in_advance',
      })
      .returning();
    if (row === undefined) {
      throw new Error('The case written');
    }
    return row.id;
  }

  /** A detected media storm of the profiled player in `caseId`, recorded at `createdAt`. */
  async function detectedIn(caseId: number, createdAt: Date): Promise<EventRow> {
    return insertDetectedEvent(db, {
      playerId: world.player.id,
      overrides: { caseId, createdAt },
    });
  }

  /** An imported media storm of the profiled player in `caseId`, recorded at `createdAt`. */
  async function importedIn(caseId: number, createdAt: Date): Promise<EventRow> {
    return insertHistoricalEvent(db, {
      playerId: world.player.id,
      originImportId: world.imported.id,
      overrides: { caseId, createdAt },
    });
  }

  /** The detected media storm `id` in `caseId`, recorded at `at(0)`, to insert with its identifier. */
  function detectedRow(id: number, caseId: number): typeof events.$inferInsert & { id: number } {
    return {
      id,
      caseId,
      playerId: world.player.id,
      eventTypeId: MEDIA_STORM,
      sheetEventTypeId: MEDIA_STORM,
      sheetVersionNumber: 1,
      description: 'Every outlet covered the player on the same day.',
      origin: 'detected',
      referenceAt: at(0),
      referenceDatePrecision: 'exact',
      detectedStatus: 'detected',
      referenceDateRule: 'earliest_source',
      classificationOrigin: 'model',
      createdAt: at(0),
    };
  }

  /** The read of `caseId` without the event `withoutEventId`, in a transaction of its own. */
  async function read(caseId: number, withoutEventId: number | null): Promise<RebuiltCase | null> {
    return db.transaction(async (tx) => rebuiltCaseOf(tx, caseId, withoutEventId));
  }

  it.each([
    { without: 'a', earliest: 'b', origin: 'tracked' },
    { without: 'b', earliest: 'a', origin: 'historical' },
    { without: null, earliest: 'a', origin: 'historical' },
  ] as const)(
    '[CL-SUI-17] gives the earliest-recorded event left, leaving out $without',
    async ({ without, earliest, origin }) => {
      // The case's own event is recorded last and stored first, then b, then a, so that an
      // order by identifier alone would answer otherwise.
      const { row } = await profiledCase(at(2));
      const b = await detectedIn(row.id, at(1));
      const a = await importedIn(row.id, at(0));
      const ids = { a: a.id, b: b.id };

      const rebuilt = await read(row.id, without === null ? null : ids[without]);

      expect(rebuilt).toStrictEqual({ earliestEventId: ids[earliest], origin });
    },
  );

  it.each([
    { stored: 'first', order: [LOW_ID, HIGH_ID] },
    { stored: 'last', order: [HIGH_ID, LOW_ID] },
  ])(
    '[CL-SUI-17] gives the lower identifier of two events recorded at the same instant, stored $stored',
    async ({ order }) => {
      const caseId = await emptyCase(MEDIA_STORM);
      await db
        .insert(events)
        .overridingSystemValue()
        .values(order.map((id) => detectedRow(id, caseId)));

      expect(await read(caseId, null)).toStrictEqual({
        earliestEventId: LOW_ID,
        origin: 'tracked',
      });
    },
  );

  it('[CL-SUI-17] gives nothing when the only event of the case is left out', async () => {
    const { row, event } = await profiledCase(at(0));

    expect(await read(row.id, event.id)).toBeNull();
  });

  it.each([
    { recorded: 'a detected event', write: detectedIn, origin: 'tracked' },
    { recorded: 'an imported event', write: importedIn, origin: 'historical' },
  ] as const)(
    '[CL-SUI-17] [CL-VUE-13] gives a case the $origin origin of $recorded',
    async ({ write, origin }) => {
      const caseId = await emptyCase(MEDIA_STORM);
      const event = await write(caseId, at(0));

      expect(await read(caseId, null)).toStrictEqual({ earliestEventId: event.id, origin });
    },
  );

  it.each([
    { recorded: 'a millisecond before its game’s tip-off', offsetMs: -1, origin: 'tracked' },
    { recorded: 'at its game’s tip-off', offsetMs: 0, origin: 'historical' },
  ] as const)(
    '[CL-SUI-17] [CL-VUE-13] gives a case the $origin origin of a calendar-derived event recorded $recorded',
    async ({ offsetMs, origin }) => {
      await insertCalendarType(db);
      const [game] = await db.select().from(games).orderBy(asc(games.scheduledStartAt)).limit(1);
      const tipOff = game?.scheduledStartAt.getTime() ?? 0;
      const caseId = await emptyCase(BIRTHDAY);
      const [event] = await db
        .insert(events)
        .values({
          caseId,
          playerId: world.player.id,
          eventTypeId: BIRTHDAY,
          sheetEventTypeId: BIRTHDAY,
          sheetVersionNumber: 1,
          origin: 'calendar',
          description: 'The player plays on his birthday.',
          referenceDateOn: gameDay(toEpochMs(tipOff)),
          derivedGameId: game?.id,
          createdAt: new Date(toEpochMs(tipOff + offsetMs)),
        })
        .returning();

      expect(await read(caseId, null)).toStrictEqual({ earliestEventId: event?.id, origin });
    },
  );

  it('[CL-SUI-17] reads what the eraser then writes, the creation instant to the microsecond', async () => {
    const { row, event } = await profiledCase(at(0));
    const detected = await detectedIn(row.id, at(1));
    await db
      .update(events)
      .set({ createdAt: sql`${RECORDED}::timestamptz` })
      .where(eq(events.id, detected.id));

    const rebuilt = await db.transaction(async (tx) => {
      const answer = await rebuiltCaseOf(tx, row.id, event.id);
      await tx.delete(events).where(eq(events.id, event.id));
      await eraseEventData(tx, row.id, 'withdrawal');
      return answer;
    });

    expect(row.origin).toBe('historical');
    expect(rebuilt).toStrictEqual({ earliestEventId: detected.id, origin: 'tracked' });
    const held = await db
      .select({
        origin: cases.origin,
        hasEventInstant: sql<boolean>`${cases.createdAt} = ${events.createdAt}`,
      })
      .from(cases)
      .innerJoin(events, eq(events.id, detected.id))
      .where(eq(cases.id, row.id));
    expect(held).toStrictEqual([{ origin: 'tracked', hasEventInstant: true }]);
  });
});
