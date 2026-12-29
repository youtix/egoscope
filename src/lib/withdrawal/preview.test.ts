import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requestsOfPlayer } from '@/lib/backtests';
import { createTestDatabase, events } from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { get as getPlayer, withdraw } from '@/lib/players';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { previewPlayerDeletion, previewWithdrawal } from './preview';

import type { PreviewEntry, PreviewLine } from './preview';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

// The real read of a player, which one test answers as if he had just been deleted.
vi.mock(import('@/lib/players'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, get: vi.fn(original.get) };
});

// Friday 20 November 2026, 9:00 in Paris: the clock of every preview.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// Past any retention of a draft.
const A_YEAR_LATER = toEpochMs(Date.UTC(2027, 10, 20, 8));
const INSTANCE = '4b7d02e9c1';
// The fingerprint horizon of the default backups: eight weekly ones (CL-DSN-07).
const DEFAULT_HORIZON_DAYS = 56;
const DESCRIPTION = 'Every outlet covered the player on the same day.';
const UNKNOWN_EVENT = 999;
const UNKNOWN_PLAYER = '7c0f6a52-3b1d-4e8a-9f64-2d5b8c1e0a37';

/** A database of the test's own, on the clock `AT`. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** The event of the origin `origin` that the instance wrote. */
async function eventOf(db: Database, origin: EventRow['origin']): Promise<EventRow> {
  const [event] = await db.select().from(events).where(eq(events.origin, origin));
  if (event === undefined) {
    throw new Error(`The instance wrote no ${origin} event.`);
  }
  return event;
}

/**
 * The paused player of `own-player-to-delete`: a historical event with its valid case, his
 * birthday event with its tracked case, a request imported without a draft and one to do
 * with an import draft.
 */
async function seeded(db: Database) {
  await applySeed(db, { scenarios: ['own-player-to-delete'], instance: INSTANCE });
  return {
    historical: await eventOf(db, 'historical'),
    calendar: await eventOf(db, 'calendar'),
  };
}

/** A historical media storm of an invented player, in no case, with the request that brought it. */
async function importedEvent(db: Database, source: 'p01' | 'p02') {
  const player = await insertPlayer(db, { source });
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
  });
  return { player, request, event };
}

/** Saves the import draft of the request `requestId`. */
async function draftOf(db: Database, requestId: number): Promise<void> {
  const saved = await saveDraft(db, {
    target: { kind: 'research_result', requestId },
    text: 'A pasted result.',
    updatedAt: AT,
    knownWithdrawnEventCount: null,
    originDevice: 'phone',
  });
  expect(saved).toMatchObject({ ok: true });
}

/** The module as it loads on a server at the lot `lot`. */
async function atLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  return import('./preview');
}

describe('the preview of a withdrawal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-28] [IHM-68] [CL-DSN-07] [CL-DSN-22] gives the event, its case, which goes with it, the player whose import draft is discarded and the horizon in days', async () => {
    const db = await database();
    const { historical, calendar } = await seeded(db);

    await expect(previewWithdrawal(db, historical.id)).resolves.toStrictEqual({
      description: `Every outlet covered the player on the same day, instance ${INSTANCE}.`,
      origin: 'historical',
      heldCase: { id: historical.caseId, isRebuilt: false },
      importDraftOf: `Corwin Tallis ${INSTANCE}`,
      horizonDays: DEFAULT_HORIZON_DAYS,
      lines: [],
    });
    await expect(previewWithdrawal(db, calendar.id)).resolves.toStrictEqual({
      description: 'The player plays on his birthday.',
      origin: 'calendar',
      heldCase: { id: calendar.caseId, isRebuilt: false },
      importDraftOf: `Corwin Tallis ${INSTANCE}`,
      horizonDays: DEFAULT_HORIZON_DAYS,
      lines: [],
    });
  });

  it('[DSN-28] [CL-SUI-17] says that a case which holds another event is rebuilt, for either event, and that the case of another event is not', async () => {
    const db = await database();
    const { historical, calendar } = await seeded(db);
    const second = await insertHistoricalEvent(db, {
      playerId: historical.playerId,
      originImportId: historical.originImportId ?? 0,
      overrides: {
        eventTypeId: historical.eventTypeId,
        sheetEventTypeId: historical.sheetEventTypeId,
        caseId: historical.caseId,
      },
    });
    const heldCase = { id: historical.caseId, isRebuilt: true };

    await expect(previewWithdrawal(db, historical.id)).resolves.toMatchObject({ heldCase });
    await expect(previewWithdrawal(db, second.id)).resolves.toMatchObject({ heldCase });
    await expect(previewWithdrawal(db, calendar.id)).resolves.toMatchObject({
      heldCase: { id: calendar.caseId, isRebuilt: false },
    });
  });

  it('[CL-DSN-22] names the player for the draft of a request already imported, and for no draft of another player', async () => {
    const db = await database();
    await insertEventType(db);
    const first = await importedEvent(db, 'p01');
    const second = await importedEvent(db, 'p02');
    await draftOf(db, first.request.id);
    await insertRequest(db, { playerId: first.player.id });

    await expect(previewWithdrawal(db, first.event.id)).resolves.toStrictEqual({
      description: DESCRIPTION,
      origin: 'historical',
      heldCase: null,
      importDraftOf: first.player.displayName,
      horizonDays: DEFAULT_HORIZON_DAYS,
      lines: [],
    });
    await expect(previewWithdrawal(db, second.event.id)).resolves.toMatchObject({
      importDraftOf: null,
    });
  });

  it('[CL-DSN-22] [CL-IHM-11] announces no draft once it has expired, nor for a player deleted meanwhile', async () => {
    const db = await database();
    const { historical } = await seeded(db);
    vi.mocked(getPlayer).mockResolvedValueOnce(null);

    await expect(previewWithdrawal(db, historical.id)).resolves.toMatchObject({
      importDraftOf: null,
    });

    onTestFinished(installFakeClock(fixedClock(A_YEAR_LATER)));
    await expect(previewWithdrawal(db, historical.id)).resolves.toMatchObject({
      importDraftOf: null,
    });
  });

  it('[CL-DSN-07] counts the horizon from the backups in force: three daily ones are three days', async () => {
    const db = await database();
    await insertEventType(db);
    const { event } = await importedEvent(db, 'p01');
    await setOwnerParam(db, 'backups.kept', 3);
    await setOwnerParam(db, 'backups.weekday', 'every_day');

    await expect(previewWithdrawal(db, event.id)).resolves.toMatchObject({ horizonDays: 3 });
  });

  it('[CL-DSN-05] gives null for an event that is gone', async () => {
    const db = await database();

    await expect(previewWithdrawal(db, UNKNOWN_EVENT)).resolves.toBeNull();
  });

  it('[DSN-28] [CL-DSN-19] [CL-DSN-23] asks each entry of the list about the event once Lot 2 is active, gives their numbers in its order, and asks none while the lot is 1', async () => {
    const db = await database();
    await insertEventType(db);
    const { event } = await importedEvent(db, 'p01');
    const given: readonly PreviewLine[] = [
      { kind: 'messages', sentCount: 2 },
      { kind: 'alertSheets', erasedCount: 1, keptCount: 3 },
      { kind: 'articles', erasedCount: 4, keptCount: 5 },
    ];
    const targets: unknown[] = [];
    const entries = given.map((line): PreviewEntry => async (_db, target) => {
      targets.push(target);
      await Promise.resolve();
      return line;
    });

    const first = await atLot('1');
    await expect(first.previewWith(db, event.id, entries)).resolves.toMatchObject({
      lines: [],
    });
    expect(targets).toStrictEqual([]);

    const second = await atLot('2');
    await expect(second.previewWith(db, event.id, entries)).resolves.toMatchObject({
      lines: given,
    });
    const target = { kind: 'event', eventId: event.id };
    expect(targets).toStrictEqual([target, target, target]);
  });
});

// The version of the player of `own-player-to-delete`: added, then paused.
const PAUSED_VERSION = 2;

/** Withdraws the player `playerId`, whose row is at the version `expectedVersion`. */
async function withdrawn(db: Database, playerId: string, expectedVersion: number): Promise<void> {
  const result = await db.transaction(async (tx) => withdraw(tx, playerId, { expectedVersion }));
  expect(result).toStrictEqual({ ok: true, value: undefined });
}

describe('the preview of the deletion of a player', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-24] [CL-JOU-06] [CL-DSN-07] gives the name and the version of a withdrawn player, the numbers of their events, cases and requests, and the horizon in days', async () => {
    const db = await database();
    const { historical } = await seeded(db);
    await withdrawn(db, historical.playerId, PAUSED_VERSION);

    await expect(previewPlayerDeletion(db, historical.playerId)).resolves.toStrictEqual({
      ok: true,
      value: {
        displayName: `Corwin Tallis ${INSTANCE}`,
        rowVersion: PAUSED_VERSION + 1,
        eventCount: 2,
        caseCount: 2,
        requestCount: 2,
        horizonDays: DEFAULT_HORIZON_DAYS,
        lines: [],
      },
    });
  });

  it('[JOU-24] counts a case that holds two events once, and an event in no case for none', async () => {
    const db = await database();
    await insertEventType(db);
    const { player, event } = await importedEvent(db, 'p01');
    const shared = await insertAwaitingCase(db, { playerId: player.id });
    const inShared = {
      playerId: player.id,
      originImportId: event.originImportId ?? 0,
      overrides: { caseId: shared.id },
    };
    await insertHistoricalEvent(db, inShared);
    await insertHistoricalEvent(db, inShared);
    await withdrawn(db, player.id, player.rowVersion);

    await expect(previewPlayerDeletion(db, player.id)).resolves.toMatchObject({
      ok: true,
      value: { eventCount: 3, caseCount: 1 },
    });
  });

  it('[JOU-24] counts nothing for a withdrawn player with no event, case or request, whatever another player has', async () => {
    const db = await database();
    await seeded(db);
    const player = await insertPlayer(db, { source: 'p02' });
    await withdrawn(db, player.id, player.rowVersion);

    await expect(previewPlayerDeletion(db, player.id)).resolves.toMatchObject({
      ok: true,
      value: {
        displayName: player.displayName,
        eventCount: 0,
        caseCount: 0,
        requestCount: 0,
      },
    });
  });

  it('[JOU-24] [CL-JOU-06] counts the requests of every status: to do, imported and canceled', async () => {
    const db = await database();
    await insertEventType(db);
    const { player } = await importedEvent(db, 'p01');
    await insertRequest(db, { playerId: player.id });
    await insertRequest(db, {
      playerId: player.id,
      overrides: { status: 'canceled', canceledAt: new Date(AT) },
    });
    const requests = await requestsOfPlayer(db, player.id);
    expect(requests.map(({ status }) => status)).toStrictEqual(['canceled', 'to_do', 'imported']);
    await withdrawn(db, player.id, player.rowVersion);

    await expect(previewPlayerDeletion(db, player.id)).resolves.toMatchObject({
      ok: true,
      value: { requestCount: 3 },
    });
  });

  it('[JOU-24] [CA-JOU-15] refuses an active and a paused player with their own status, and invites the owner to withdraw them first', async () => {
    const db = await database();
    const active = await insertPlayer(db, { source: 'p01' });
    const paused = await insertPlayer(db, { source: 'p02', overrides: { status: 'paused' } });

    await expect(previewPlayerDeletion(db, active.id)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_withdrawn', status: 'active', wayOut: 'withdraw_player' },
    });
    await expect(previewPlayerDeletion(db, paused.id)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_withdrawn', status: 'paused', wayOut: 'withdraw_player' },
    });
  });

  it('[CL-IHM-19] refuses a player gone and a malformed identifier as no longer existing', async () => {
    const db = await database();
    const gone = { ok: false, error: { kind: 'no_longer_exists' } };

    await expect(previewPlayerDeletion(db, UNKNOWN_PLAYER)).resolves.toStrictEqual(gone);
    await expect(previewPlayerDeletion(db, 'not-an-identifier')).resolves.toStrictEqual(gone);
  });

  it('[JOU-24] [CL-DSN-23] asks each entry of the list once about a withdrawn player when Lot 2 is active, gives their numbers in its order, and asks none at lot 1 nor for a player refused', async () => {
    const db = await database();
    const player = await insertPlayer(db, { source: 'p01' });
    const active = await insertPlayer(db, { source: 'p02' });
    await withdrawn(db, player.id, player.rowVersion);
    const given: readonly PreviewLine[] = [
      { kind: 'messages', sentCount: 2 },
      { kind: 'alertSheets', erasedCount: 1, keptCount: 3 },
      { kind: 'articles', erasedCount: 4, keptCount: 5 },
    ];
    const asked: unknown[] = [];
    const entries = given.map((line): PreviewEntry => async (_db, target) => {
      asked.push([line.kind, target]);
      await Promise.resolve();
      return line;
    });

    const first = await atLot('1');
    await expect(first.previewPlayerWith(db, player.id, entries)).resolves.toMatchObject({
      ok: true,
      value: { lines: [] },
    });
    const second = await atLot('2');
    await expect(second.previewPlayerWith(db, active.id, entries)).resolves.toMatchObject({
      ok: false,
    });
    expect(asked).toStrictEqual([]);

    await expect(second.previewPlayerWith(db, player.id, entries)).resolves.toMatchObject({
      ok: true,
      value: { lines: given },
    });
    const target = { kind: 'player', playerId: player.id };
    expect(asked).toStrictEqual([
      ['messages', target],
      ['alertSheets', target],
      ['articles', target],
    ]);
  });
});
