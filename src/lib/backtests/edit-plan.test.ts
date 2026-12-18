import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequestEvents,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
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

import type { Database } from '@/lib/db';
import type { TypePeriod } from '@/lib/testing';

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
      const overrides = { eventTypeId: FEUD, sheetEventTypeId: FEUD };
      const event = await insertDetectedEvent(db, { playerId: request.playerId, overrides });
      await db
        .insert(backtestRequestEvents)
        .values({ backtestRequestId: request.id, playerEventId: event.id });
      editDay();
      const statements: string[] = [];
      Object.assign(db._.session, {
        logger: {
          logQuery: (query: string) => {
            statements.push(query);
          },
        },
      });

      const updated = await db.transaction(async (tx) =>
        update(tx, { requestId: request.id, expectedVersion: 1 }),
      );

      expect(updated).toStrictEqual(ok({ rowVersion: 2 }));
      expect(await typesOf(request.id)).toStrictEqual([planned(MEDIA_STORM, EDITED_ON)]);
      expect(statements.filter((query) => query.includes('backtest_request_events'))).toStrictEqual(
        [],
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
