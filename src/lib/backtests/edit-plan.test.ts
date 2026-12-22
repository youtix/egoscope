import { asc, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backtestRequestEvents,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  events,
  eventTypes,
  eventTypeStatusChanges,
  parameterOverrides,
} from '@/lib/db';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { reduce, update } from './edit';

import type * as Edit from './edit';
import type { Database, Transaction } from '@/lib/db';
import type { RequestRow, TypePeriod } from '@/lib/testing';

// The requests are created on 2 November 2026 and edited on 11 November, in Paris.
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 2, 10, 0));
const EDITED_AT = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
// 05:00 UTC on 12 November: 06:00 that day in Paris, 21:00 on 11 November in Los Angeles.
const EDITED_IN_LOS_ANGELES_AT = toEpochMs(Date.UTC(2026, 10, 12, 5, 0));
const WITHDRAWN_AT = Date.UTC(2026, 10, 4, 10, 0);
const REACTIVATED_AT = Date.UTC(2026, 10, 5, 10, 0);
const START_ON = '2024-07-01';
const CREATED_ON = '2026-11-02';
const EDITED_ON = '2026-11-11';
const FEUD = 'public-feud';
const OLD = 'old-type';
const RUMOR = 'trade-rumor';
const RECORD = 'record-approach';

/** A type asked from 1 July 2024 to the creation day. */
const asked = (eventTypeId: string): TypePeriod => ({
  eventTypeId,
  startOn: START_ON,
  endOn: CREATED_ON,
});

/** A planned type at version 1 as `typesOf` reads it, requested unless taken out. */
const planned = (eventTypeId: string, endOn: string, isRequested = true) => ({
  eventTypeId,
  version: 1,
  startOn: START_ON,
  endOn,
  isRequested,
});

describe(
  'the planned types that the edits of a request write',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let restoreClock: () => void;
    let lot2: typeof Edit;

    // The edits as a build of Lot 2 loads them, where detected events attach to requests; the
    // edits imported above are those of Lot 1.
    beforeAll(async () => {
      vi.resetModules();
      vi.stubEnv('EGOSCOPE_LOT', '2');
      vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
      vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_backtests');
      lot2 = await import('./edit');
    });

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      restoreClock = installFakeClock(fixedClock(CREATED_AT));
      await insertEventType(db);
      for (const id of [FEUD, OLD]) {
        await insertEventType(db, { id, name: id });
      }
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** From now on, the owner edits at `at`, on 11 November by default. */
    function editDay(at = EDITED_AT) {
      restoreClock();
      restoreClock = installFakeClock(fixedClock(at));
    }

    /** A request to do of a new player, created on 2 November with `types`. */
    async function requestOf(source: 'p01' | 'p02', types: readonly TypePeriod[]) {
      const player = await insertPlayer(db, { source });
      const overrides = { createdAt: new Date(CREATED_AT) };
      return insertRequest(db, { playerId: player.id, types, overrides });
    }

    /** Moves a type to `status` at `at`, with the dated change that the taxonomy reads (TAX-10). */
    async function moveTo(id: string, status: 'validated' | 'withdrawn', at: number) {
      const isWithdrawn = status === 'withdrawn';
      await db
        .update(eventTypes)
        .set({
          status,
          withdrawalReasonKind: isWithdrawn ? 'entered' : null,
          withdrawalReason: isWithdrawn ? 'Too rare to research.' : null,
        })
        .where(eq(eventTypes.id, id));
      await db.insert(eventTypeStatusChanges).values({
        eventTypeId: id,
        changedAt: new Date(at),
        fromStatus: isWithdrawn ? 'validated' : 'withdrawn',
        toStatus: status,
      });
    }

    /** A detected event of the request's player, of the type `eventTypeId`, attached to it. */
    async function attach(request: RequestRow, eventTypeId: string): Promise<number> {
      const overrides = { eventTypeId, sheetEventTypeId: eventTypeId };
      const event = await insertDetectedEvent(db, { playerId: request.playerId, overrides });
      await db
        .insert(backtestRequestEvents)
        .values({ backtestRequestId: request.id, playerEventId: event.id });
      return event.id;
    }

    /** Runs `edit` in a transaction that notes in `statements` the text of every statement. */
    async function recorded<T>(statements: string[], edit: (tx: Transaction) => Promise<T>) {
      const logQuery = (query: string) => {
        statements.push(query);
      };
      return db.transaction(async (tx) => {
        Object.assign(tx._.session, { logger: { logQuery } });
        return edit(tx);
      });
    }

    async function typesOf(id: number) {
      return db
        .select({
          eventTypeId: backtestRequestTypes.eventTypeId,
          version: backtestRequestTypes.sheetVersionNumber,
          startOn: backtestRequestTypes.periodStartOn,
          endOn: backtestRequestTypes.periodEndOn,
          isRequested: backtestRequestTypes.isRequested,
        })
        .from(backtestRequestTypes)
        .where(eq(backtestRequestTypes.backtestRequestId, id))
        .orderBy(asc(backtestRequestTypes.eventTypeId));
    }

    it('[CL-BKT-08] [CL-BKT-09] [CL-BKT-07] updates and reduces one request without touching the same types of another, imported one', async () => {
      const types = [MEDIA_STORM, FEUD, OLD].map((id) => asked(id));
      const edited = await requestOf('p01', types);
      const other = await requestOf('p02', types);
      await insertImport(db, { request: other, covered: types });
      const otherTypes = await typesOf(other.id);
      await moveTo(OLD, 'withdrawn', WITHDRAWN_AT);
      editDay();

      const edits = [
        await db.transaction(async (tx) =>
          update(tx, { requestId: edited.id, expectedVersion: 1 }),
        ),
        await db.transaction(async (tx) =>
          reduce(tx, { requestId: edited.id, expectedVersion: 2, removedTypeIds: [FEUD] }),
        ),
      ];

      expect(edits).toStrictEqual([ok({ rowVersion: 2 }), ok({ rowVersion: 3 })]);
      expect({ edited: await typesOf(edited.id), other: await typesOf(other.id) }).toStrictEqual({
        edited: [planned(MEDIA_STORM, EDITED_ON), planned(FEUD, EDITED_ON, false)],
        other: otherTypes,
      });
      expect(otherTypes).toStrictEqual([
        planned(MEDIA_STORM, CREATED_ON),
        planned(OLD, CREATED_ON),
        planned(FEUD, CREATED_ON),
      ]);
    });

    it('[CL-BKT-08] keeps once, with its start, a planned type withdrawn and reactivated after the creation, which an update does not add again', async () => {
      const request = await requestOf('p01', [asked(MEDIA_STORM)]);
      await moveTo(MEDIA_STORM, 'withdrawn', WITHDRAWN_AT);
      await moveTo(MEDIA_STORM, 'validated', REACTIVATED_AT);
      editDay();

      const updated = await db.transaction(async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 1 }),
      );

      expect(updated).toStrictEqual(ok({ rowVersion: 2 }));
      expect(await typesOf(request.id)).toStrictEqual([planned(MEDIA_STORM, EDITED_ON)]);
    });

    it('[CL-BKT-08] keeps the open start of a planned type and gives a type validated since an open start, his first NBA game being unknown', async () => {
      const request = await requestOf('p01', [asked(MEDIA_STORM)]);
      await db
        .update(backtestRequestTypes)
        .set({ periodStartOn: null })
        .where(eq(backtestRequestTypes.backtestRequestId, request.id));
      await moveTo(FEUD, 'validated', REACTIVATED_AT);
      editDay();

      const updated = await db.transaction(async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 1 }),
      );

      expect(updated).toStrictEqual(ok({ rowVersion: 2 }));
      expect(await typesOf(request.id)).toStrictEqual([
        { ...planned(MEDIA_STORM, EDITED_ON), startOn: null },
        { ...planned(FEUD, EDITED_ON), startOn: null },
      ]);
    });

    it('[CL-BKT-08] [CL-BKT-09] [CL-BKT-07] gives the period of a new request to the added type alone: a planned type keeps its start, and one taken out of the prompt stays out', async () => {
      const request = await requestOf('p01', [asked(MEDIA_STORM), asked(FEUD)]);
      editDay();
      const reduced = await db.transaction(async (tx) =>
        reduce(tx, { requestId: request.id, expectedVersion: 1, removedTypeIds: [FEUD] }),
      );
      await moveTo(OLD, 'validated', REACTIVATED_AT);

      const updated = await db.transaction(async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 2 }),
      );

      expect([reduced, updated]).toStrictEqual([ok({ rowVersion: 2 }), ok({ rowVersion: 3 })]);
      // His first NBA game is unknown, so a new request would start every type open.
      expect(await typesOf(request.id)).toStrictEqual([
        planned(MEDIA_STORM, EDITED_ON),
        { ...planned(OLD, EDITED_ON), startOn: null },
        planned(FEUD, EDITED_ON, false),
      ]);
    });

    it('[CL-BKT-08] [CL-IHM-16] adds no type of an attached detected event in Lot 1, and reads none', async () => {
      const request = await requestOf('p01', [asked(MEDIA_STORM)]);
      await attach(request, FEUD);
      editDay();
      const statements: string[] = [];

      const updated = await recorded(statements, async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 1 }),
      );

      expect(updated).toStrictEqual(ok({ rowVersion: 2 }));
      expect(await typesOf(request.id)).toStrictEqual([planned(MEDIA_STORM, EDITED_ON)]);
      expect(statements).not.toHaveLength(0);
      expect(statements.filter((query) => query.includes('backtest_request_events'))).toStrictEqual(
        [],
      );
    });

    it("[CL-BKT-08] [CL-BKT-07] [BKT-14] adds in Lot 2 the type of every detected event attached to the request, neither dismissed nor withdrawn, that it does not plan, read in one statement: a reduced type stays out, and another request's events add nothing", async () => {
      for (const id of [RUMOR, RECORD]) {
        await insertEventType(db, { id, name: id });
      }
      const request = await requestOf('p01', [asked(MEDIA_STORM), asked(OLD)]);
      const other = await requestOf('p02', [asked(MEDIA_STORM)]);
      editDay();
      const reduced = await db.transaction(async (tx) =>
        lot2.reduce(tx, { requestId: request.id, expectedVersion: 1, removedTypeIds: [OLD] }),
      );
      await attach(request, RUMOR);
      await attach(request, OLD);
      const dismissed = await attach(request, FEUD);
      await db
        .update(events)
        .set({
          detectedStatus: 'dismissed',
          dismissalReason: 'not_an_event',
          dismissedAt: new Date(EDITED_AT),
        })
        .where(eq(events.id, dismissed));
      await db.delete(events).where(eq(events.id, await attach(request, RECORD)));
      await attach(other, FEUD);
      await attach(other, RECORD);
      const statements: string[] = [];

      const updated = await recorded(statements, async (tx) =>
        lot2.update(tx, { requestId: request.id, expectedVersion: 2 }),
      );

      expect([reduced, updated]).toStrictEqual([ok({ rowVersion: 2 }), ok({ rowVersion: 3 })]);
      expect(await typesOf(request.id)).toStrictEqual([
        planned(MEDIA_STORM, EDITED_ON),
        planned(OLD, EDITED_ON, false),
        { ...planned(RUMOR, EDITED_ON), startOn: null },
      ]);
      expect(statements.filter((query) => query.includes('backtest_request_events'))).toHaveLength(
        1,
      );
    });

    it("[CL-BKT-10] ends the periods and dates the prompt on the owner's day in the zone of display.timeZone", async () => {
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'display.timeZone', value: 'America/Los_Angeles' });
      const request = await requestOf('p01', [asked(MEDIA_STORM)]);
      editDay(EDITED_IN_LOS_ANGELES_AT);

      const updated = await db.transaction(async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 1 }),
      );

      const [stored] = await db
        .select({ prompt: backtestRequests.promptText })
        .from(backtestRequests)
        .where(eq(backtestRequests.id, request.id));
      expect(updated).toStrictEqual(ok({ rowVersion: 2 }));
      expect(await typesOf(request.id)).toStrictEqual([planned(MEDIA_STORM, EDITED_ON)]);
      expect(stored?.prompt).toContain(`Today's date: ${EDITED_ON}`);
    });
  },
);
