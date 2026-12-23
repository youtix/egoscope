import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events } from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { get as getPlayer } from '@/lib/players';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { previewWith, previewWithdrawal } from './preview';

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

  it('[DSN-28] [CL-DSN-19] [CL-DSN-23] asks each entry of the list about the event, and gives their numbers in its order', async () => {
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

    const preview = await previewWith(db, event.id, entries);

    expect(preview?.lines).toStrictEqual(given);
    const target = { kind: 'event', eventId: event.id };
    expect(targets).toStrictEqual([target, target, target]);
  });

  it.each(['1', '2'])(
    '[DSN-28] [CL-DSN-23] shows no Lot 2 line with the lot at %s, whose list no area has filled yet',
    async (lot) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const fresh = await import('./preview');
      const db = await database();
      await insertEventType(db);
      const { event } = await importedEvent(db, 'p01');

      await expect(fresh.previewWithdrawal(db, event.id)).resolves.toMatchObject({ lines: [] });
    },
  );
});
