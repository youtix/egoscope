import { asc, count, eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  caseHistoryEntries,
  cases,
  createTestDatabase,
  eventCorrections,
  eventImportWarnings,
  events,
  importEventOutcomes,
  tallyExits,
} from '@/lib/db';
import * as schema from '@/lib/db';
import { eraseEvent } from '@/lib/events';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { replacementScope } from './duplicates';
import { deleteReplaced, isScopeSameOnceLocked } from './save-replacement';

import type { ReplacementScope } from './duplicates';
import type { Database, Transaction } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const MINUTE_MS = 60_000;
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// The retained period of each type of the new import: the dispute's is the narrower.
const STORM_PERIOD = { eventTypeId: MEDIA_STORM, startOn: '2021-01-01', endOn: '2021-03-31' };
const DISPUTE_PERIOD = { eventTypeId: DISPUTE, startOn: '2021-02-01', endOn: '2021-02-28' };
const PERIODS = [STORM_PERIOD, DISPUTE_PERIOD];
const DAY = '2021-02-10';
const OUTSIDE_DAY = '2021-05-01';
// The 20 events of CA-IMP-16, 2 of them corrected by hand, from a day on.
const REPLACED = 20;
const CORRECTED = 2;
const RUN_START = toIsoDate('2021-02-01');
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

/** The instant `minutes` after the test's fixed instant, as a column holds it. */
const at = (minutes: number): Date => new Date(START + minutes * MINUTE_MS);

/** Notes in `statements`, in order, every statement that `tx` sends from now on, with its parameters. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

/** What a statement does, a read when it is none of the others. */
function stepOf(statement: string): string {
  const steps: readonly (readonly [RegExp, string])[] = [
    [/^select .* from "events" .* for update /, 'lock the events'],
    [/^select .* from "cases" .* for update /, 'lock the case'],
    [/^delete from "events" /, 'delete the event'],
    [/^delete from "cases" /, 'delete the case'],
    [/^insert into "tally_exits" /, 'write the exit'],
    [/^select /, 'read'],
  ];
  return steps.find(([pattern]) => pattern.test(statement))?.[1] ?? statement;
}

describe('what a replacement deletes', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let earlierId: number;
  let othersId: number;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: earlierId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: PLAYER }),
    }));
    ({ id: othersId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: OTHER_PLAYER }),
    }));
    ({ id: importId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: PLAYER }),
      mode: 'replacement',
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves a historical event of the player on `on`, of the earlier import, and gives its identifier. */
  async function saved(
    on: string,
    {
      eventTypeId = MEDIA_STORM,
      ...overrides
    }: Readonly<{ eventTypeId?: string; caseId?: number; createdAt?: Date }> = {},
  ): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: earlierId,
      overrides: {
        eventTypeId,
        sheetEventTypeId: eventTypeId,
        referenceDateOn: on,
        ...overrides,
      },
    });
    return id;
  }

  /** Marks the event `playerEventId` corrected by hand. */
  const correct = async (playerEventId: number) =>
    db.insert(eventCorrections).values({ playerEventId, field: 'description' });

  /** A historical case of the player's media storm that awaits its game, with one history row. */
  async function insertCase(): Promise<number> {
    const [row] = await db
      .insert(cases)
      .values({
        playerId: PLAYER,
        eventTypeId: MEDIA_STORM,
        origin: 'historical',
        createdAt: at(0),
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantAt: at(0),
        referenceInstantOrigin: 'date_only',
      })
      .returning();
    const caseId = row?.id ?? 0;
    await db.insert(caseHistoryEntries).values({
      caseId,
      recordedAt: at(0),
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      cause: 'new_cases',
    });
    return caseId;
  }

  /** The cases and their history, in the order recorded. */
  async function caseRows() {
    return {
      cases: await db.select().from(cases).orderBy(asc(cases.id)),
      history: await db.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
    };
  }

  const scopeNow = async (): Promise<ReplacementScope> => replacementScope(db, PLAYER, PERIODS);

  /** Whether the scope `replacement` is still the same, as a save asks it in its transaction. */
  const isSame = async (replacement: ReplacementScope): Promise<boolean> =>
    db.transaction(async (tx) =>
      isScopeSameOnceLocked(tx, { playerId: PLAYER, retainedPeriods: PERIODS, replacement }),
    );

  /** Deletes the scope as it stands, in a transaction of its own. */
  async function replace(): Promise<void> {
    const replacement = await scopeNow();
    await db.transaction(async (tx) => deleteReplaced(tx, { importId, replacement }));
  }

  /** The identifiers of the events left, in the order recorded. */
  async function eventsLeft(): Promise<readonly number[]> {
    const rows = await db.select({ id: events.id }).from(events).orderBy(asc(events.id));
    return rows.map((row) => row.id);
  }

  /** How many rows each table holds. */
  async function rowCounts(): Promise<Readonly<Record<string, number>>> {
    const counted = [];
    for (const table of TABLES) {
      const [row] = await db.select({ total: count() }).from(table);
      counted.push([getTableName(table), row?.total ?? 0] as const);
    }
    return Object.fromEntries(counted);
  }

  it('[CA-IMP-16] [IMP-29] [SEN-33] deletes the 20 events announced, 2 of them corrected, with one exit each that names the new import, and writes nothing else', async () => {
    const before = await rowCounts();
    const typeIds = Array.from({ length: REPLACED }, (_, index) =>
      index % 2 === 0 ? MEDIA_STORM : DISPUTE,
    );
    for (const [index, eventTypeId] of typeIds.entries()) {
      const playerEventId = await saved(addDays(RUN_START, index), { eventTypeId });
      await insertEventSource(db, { playerEventId });
      await db.insert(eventImportWarnings).values({
        playerEventId,
        importId: earlierId,
        kind: 'possible_statistics',
        field: 'description',
      });
      if (index < CORRECTED) {
        await correct(playerEventId);
      }
    }
    expect(await scopeNow()).toMatchObject({ deletedCount: REPLACED, correctedCount: CORRECTED });

    await replace();

    // The events went with their sources, warnings and corrections; no journal entry, no
    // recalculation, no fingerprint and no withdrawn event: the exits alone are new.
    expect(await rowCounts()).toStrictEqual({ ...before, [getTableName(tallyExits)]: REPLACED });
    const exits = await db.select().from(tallyExits).orderBy(asc(tallyExits.id));
    expect(exits).toStrictEqual(
      exits.map(({ id }, index) => ({
        id,
        playerId: PLAYER,
        eventTypeId: typeIds[index],
        exitReason: 'replaced_at_import',
        exitedAt: null,
        importId,
        deletionReason: null,
        deletionDetail: null,
        publicDateOn: null,
        publicAt: null,
      })),
    );
  });

  it('[IMP-29] [CL-IMP-20] deletes each type on its own period, bounds included, and leaves every other event', async () => {
    const season = await insertLeagueSeason(db, '2024-25');
    const [derivedGameId = 0] = season.values();
    await saved(STORM_PERIOD.startOn);
    await saved(STORM_PERIOD.endOn);
    await saved(DISPUTE_PERIOD.startOn, { eventTypeId: DISPUTE });
    await saved(DISPUTE_PERIOD.endOn, { eventTypeId: DISPUTE });
    const kept = [
      await saved('2020-12-31'),
      await saved('2021-04-01'),
      await saved('2021-01-31', { eventTypeId: DISPUTE }),
      await saved('2021-03-01', { eventTypeId: DISPUTE }),
      await saved(DAY, { eventTypeId: RUMOR }),
    ];
    const others = await insertHistoricalEvent(db, {
      playerId: OTHER_PLAYER,
      originImportId: othersId,
      overrides: { referenceDateOn: DAY },
    });
    const detected = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: { referenceAt: new Date(Date.UTC(2021, 1, 10, 12)) },
    });
    const [calendar] = await db
      .insert(events)
      .values({
        playerId: PLAYER,
        eventTypeId: MEDIA_STORM,
        sheetEventTypeId: MEDIA_STORM,
        sheetVersionNumber: 1,
        origin: 'calendar',
        description: 'The player plays that day.',
        referenceDateOn: DAY,
        derivedGameId,
      })
      .returning({ id: events.id });

    await replace();

    expect(await eventsLeft()).toStrictEqual([...kept, others.id, detected.id, calendar?.id]);
  });

  it('[IMP-29] [CL-VUE-03] deletes a case left without an event, and leaves one that keeps a detected event as it was, its origin and history included', async () => {
    const shared = await insertCase();
    await saved(DAY, { caseId: shared, createdAt: at(0) });
    await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: { caseId: shared, createdAt: at(5) },
    });
    const before = await caseRows();
    const emptied = await insertCase();
    await saved('2021-01-10', { caseId: emptied, createdAt: at(0) });
    await saved('2021-01-11', { caseId: emptied, createdAt: at(1) });

    await replace();

    expect(before.cases).toMatchObject([{ id: shared, origin: 'historical' }]);
    expect(before.history).toHaveLength(1);
    expect(await caseRows()).toStrictEqual(before);
  });

  it('[IMP-31] [IMP-29] keeps the outcome that an earlier import gave a deleted event, its reference null', async () => {
    const playerEventId = await saved(DAY);
    const [outcome] = await db
      .insert(importEventOutcomes)
      .values({ importId: earlierId, outcome: 'added', playerEventId })
      .returning();

    await replace();

    expect(await db.select().from(importEventOutcomes)).toStrictEqual([
      { ...outcome, playerEventId: null },
    ]);
  });

  it('[IMP-29] throws for an event of the scope that no longer exists', async () => {
    const playerEventId = await saved(DAY);
    const replacement = await scopeNow();
    await db.delete(events).where(eq(events.id, playerEventId));

    await expect(
      db.transaction(async (tx) => deleteReplaced(tx, { importId, replacement })),
    ).rejects.toThrow(`The replaced event ${String(playerEventId)}, locked by the save, is gone.`);
  });

  it('[IMP-29] locks every event in ascending id, in one statement, before any deletion and any case lock', async () => {
    const caseId = await insertCase();
    const dispute = await saved(DAY, { eventTypeId: DISPUTE });
    const first = await saved(DAY, { caseId });
    const last = await saved('2021-02-11', { caseId });
    const replacement = await scopeNow();
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await isScopeSameOnceLocked(tx, { playerId: PLAYER, retainedPeriods: PERIODS, replacement });
      await deleteReplaced(tx, { importId, replacement });
    });

    expect(statements[0]).toBe(
      `select "id" from "events" where "events"."id" in ($1, $2, $3) order by "events"."id" asc for update [${String(dispute)},${String(first)},${String(last)}]`,
    );
    // The lock and the scope read again after it, then the dispute, which has no case, and the
    // two storms, the last of which empties their case.
    expect(statements.map((statement) => stepOf(statement))).toStrictEqual([
      'lock the events',
      'read',
      'delete the event',
      'write the exit',
      'delete the event',
      'write the exit',
      'lock the case',
      'read',
      'delete the event',
      'write the exit',
      'lock the case',
      'read',
      'delete the case',
    ]);
  });

  it('[IMP-29] sends no lock for an empty scope, and tells when an event entered it', async () => {
    const replacement = await scopeNow();
    const statements: string[] = [];

    const isStillEmpty = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return isScopeSameOnceLocked(tx, { playerId: PLAYER, retainedPeriods: PERIODS, replacement });
    });

    expect(isStillEmpty).toBe(true);
    expect(statements.map((statement) => stepOf(statement))).toStrictEqual(['read']);
    await saved(DAY);
    expect(await isSame(replacement)).toBe(false);
  });

  describe('a scope that changes before the save', () => {
    let corrected: number;
    let intact: number;
    let replacement: ReplacementScope;

    beforeEach(async () => {
      corrected = await saved(DAY);
      intact = await saved('2021-02-20');
      await saved(DAY, { eventTypeId: DISPUTE });
      await correct(corrected);
      replacement = await scopeNow();
    }, DATABASE_TEST_TIMEOUT_MS);

    /** Withdraws the event left intact, as another device does. */
    const withdraw = async () =>
      db.transaction(async (tx) => eraseEvent(tx, intact, { kind: 'withdrawal' }));

    it('[IMP-29] is the same when nothing moved', async () => {
      expect(replacement).toMatchObject({ deletedCount: 3, correctedCount: 1 });
      expect(await isSame(replacement)).toBe(true);
    });

    it.each<readonly [string, () => Promise<unknown>]>([
      ['an event of it was corrected for the first time', async () => correct(intact)],
      ['an event of it was withdrawn', withdraw],
      [
        'the date of an event of it moved out of the period',
        async () =>
          db.update(events).set({ referenceDateOn: OUTSIDE_DAY }).where(eq(events.id, intact)),
      ],
      ['another event entered it', async () => saved(DAY)],
      [
        'an event took the place of another, the counts staying the same',
        async () => {
          await withdraw();
          await saved('2021-02-20');
        },
      ],
      [
        'an event of it moved to another type of it, the totals staying the same',
        async () => db.update(events).set({ eventTypeId: DISPUTE }).where(eq(events.id, intact)),
      ],
    ])('[IMP-29] [CL-IHM-18] is no longer the same after %s', async (_, change) => {
      await change();

      expect(await isSame(replacement)).toBe(false);
    });
  });
});
