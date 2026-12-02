import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  caseHistoryEntries,
  caseReviewFlags,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  importEventOutcomes,
  journalEntries,
  recalculationJobs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const MINUTE_MS = 60_000;
const CAUSE = 'event_corrected_or_removed';

/** The instant `minutes` after the test's fixed instant, as a column holds it. */
const at = (minutes: number): Date => new Date(AT + minutes * MINUTE_MS);

/** The job that recalculates the player's profiles of the media storm type. */
function jobOf(playerId: string) {
  return {
    scope: 'event_or_case_change',
    playerIds: [playerId],
    eventTypeIds: [MEDIA_STORM],
    cause: CAUSE,
  };
}

/** The historical-edit module, over a fresh fake of the runtime cache that the wake plan writes to. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_historical_delete');
  return import('./historical-edit');
}

describe('the deletion of a historical event that belongs to a case', () => {
  let db: Database;
  let playerId: string;
  let importId: number;
  let gameId: number;
  let edit: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(AT)));
    edit = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    ({ id: importId } = await insertImport(db, {
      request: await insertRequest(db, { playerId }),
    }));
    const games = await insertLeagueSeason(db, '2024-25');
    [gameId = 0] = games.values();
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A case of the player created at `at(0)`, with a criterion, a history row and a review flag, each dated `at(0)`. */
  async function caseWithTraces() {
    const [row] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: MEDIA_STORM,
        origin: 'tracked',
        createdAt: at(0),
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantOrigin: 'known_in_advance',
      })
      .returning();
    const caseId = row?.id ?? 0;
    await db
      .insert(caseTriggeredCriteria)
      .values({ caseId, criterion: 'manual', triggeringValues: {} });
    await db.insert(caseHistoryEntries).values({
      caseId,
      recordedAt: at(0),
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      cause: 'new_cases',
    });
    await db
      .insert(caseReviewFlags)
      .values({ caseId, flag: 'ejection', measuredGameId: gameId, raisedAt: at(0) });
    return caseId;
  }

  /** A historical event of the player in `caseId`, recorded at `createdAt`. */
  async function eventIn(caseId: number, createdAt: Date, publicDate = '2024-11-20') {
    return insertHistoricalEvent(db, {
      playerId,
      originImportId: importId,
      overrides: { caseId, createdAt, referenceDateOn: publicDate },
    });
  }

  /** What a case holds: its row, its criteria, its history rows and its review flags. */
  async function caseHeld(caseId: number) {
    return {
      row: await db.select().from(cases).where(eq(cases.id, caseId)),
      criteria: await db
        .select()
        .from(caseTriggeredCriteria)
        .where(eq(caseTriggeredCriteria.caseId, caseId)),
      history: await db
        .select()
        .from(caseHistoryEntries)
        .where(eq(caseHistoryEntries.caseId, caseId))
        .orderBy(asc(caseHistoryEntries.id)),
      flags: await db
        .select()
        .from(caseReviewFlags)
        .where(eq(caseReviewFlags.caseId, caseId))
        .orderBy(asc(caseReviewFlags.id)),
    };
  }

  /** Deletes `event` in a transaction of its own, with the version it holds. */
  async function remove(event: EventRow) {
    return db.transaction(async (tx) =>
      edit.deleteHistorical(tx, event.id, {
        reason: 'duplicate',
        detail: null,
        expectedVersion: event.rowVersion,
      }),
    );
  }

  async function jobs() {
    return db
      .select({
        scope: recalculationJobs.scope,
        playerIds: recalculationJobs.playerIds,
        eventTypeIds: recalculationJobs.eventTypeIds,
        cause: recalculationJobs.cause,
      })
      .from(recalculationJobs)
      .orderBy(asc(recalculationJobs.id));
  }

  it('[IMP-33] deletes the case that its only event leaves empty, with its criteria, history and flags, then journals and recalculates', async () => {
    const caseId = await caseWithTraces();
    const only = await eventIn(caseId, at(1));

    const outcome = await remove(only);

    expect(outcome).toStrictEqual({
      ok: true,
      value: { playerId, eventTypeId: MEDIA_STORM, caseId },
    });
    expect(await caseHeld(caseId)).toStrictEqual({ row: [], criteria: [], history: [], flags: [] });
    const journal = await db
      .select({ messageKey: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'historical_event_deleted'));
    expect(journal).toStrictEqual([{ messageKey: 'historical_event_deleted' }]);
    expect(await jobs()).toStrictEqual([jobOf(playerId)]);
  });

  it('[IMP-33] [CL-VUE-03] [CL-SUI-17] leaves a case that keeps another event exactly as it was, its origin, creation instant, history and flags included', async () => {
    const caseId = await caseWithTraces();
    const earliest = await eventIn(caseId, at(1));
    await eventIn(caseId, at(30), '2024-11-21');
    const before = await caseHeld(caseId);

    const outcome = await remove(earliest);

    expect(outcome).toStrictEqual({
      ok: true,
      value: { playerId, eventTypeId: MEDIA_STORM, caseId },
    });
    expect(before.row).toHaveLength(1);
    expect(await caseHeld(caseId)).toStrictEqual(before);
    expect(await jobs()).toStrictEqual([jobOf(playerId)]);
  });

  it('[IMP-31] [IMP-33] keeps the import’s outcome row of the deleted event, its event reference now null', async () => {
    const caseId = await caseWithTraces();
    const only = await eventIn(caseId, at(1));
    await db
      .insert(importEventOutcomes)
      .values({ importId, outcome: 'added', playerEventId: only.id });

    await remove(only);

    const outcomes = await db
      .select({
        importId: importEventOutcomes.importId,
        outcome: importEventOutcomes.outcome,
        playerEventId: importEventOutcomes.playerEventId,
      })
      .from(importEventOutcomes);
    expect(outcomes).toStrictEqual([{ importId, outcome: 'added', playerEventId: null }]);
  });
});
