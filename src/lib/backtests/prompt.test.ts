import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  journalEntries,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import { getUiSetting } from '@/lib/params';
import { validatedSheets } from '@/lib/taxonomy';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  hideInProgressBanner,
  producePrompt,
  recordPromptCopied,
  regeneratePrompt,
} from './prompt';
import { inProgress } from './queries';
import { createRequest } from './request';

import type { PromptCopyOutcome } from './prompt';
import type { Database } from '@/lib/db';
import type { PlayerRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
const COPIED_AT = toEpochMs(Date.UTC(2026, 10, 12, 18, 30));
const SHARED_AT = toEpochMs(Date.UTC(2026, 10, 13, 7, 45));
const HIDDEN_AT = toEpochMs(Date.UTC(2026, 10, 13, 8, 0));
const RECOPIED_AT = toEpochMs(Date.UTC(2026, 10, 14, 7, 0));
const REGENERATED_AT = toEpochMs(Date.UTC(2026, 10, 20, 9, 0));
const FEUD = 'public-feud';
const NEW_DEFINITION = 'Wide and lasting coverage of one player by the national press.';
const PLACEHOLDER = /\{\{[A-Z_]+\}\}/u;
const COPIED = { ok: true, value: undefined };

describe('the prompt of a backtest request', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;
  let restoreClock: () => void;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    restoreClock = installFakeClock(fixedClock(CREATED_AT));
    await insertEventType(db);
    player = await insertPlayer(db, { source: 'p01' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Moves the clock to `instant`. */
  function at(instant: EpochMs) {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(instant));
  }

  async function copy(requestId: number, outcome: PromptCopyOutcome) {
    return db.transaction(async (tx) => recordPromptCopied(tx, requestId, outcome));
  }

  async function hide() {
    return db.transaction(async (tx) => hideInProgressBanner(tx));
  }

  /** The request that the "backtest in progress" banner shows, if it shows. */
  async function banner() {
    const shown = await inProgress(db);
    return shown?.id ?? null;
  }

  async function lastCopiedAt(requestId: number) {
    const [row] = await db
      .select({ at: backtestRequests.lastCopiedAt })
      .from(backtestRequests)
      .where(eq(backtestRequests.id, requestId));
    return row?.at;
  }

  /** The entries that journal a copy (TRV-41). */
  async function copyEntries() {
    return db
      .select({
        backtestRequestId: journalEntries.backtestRequestId,
        playerId: journalEntries.playerId,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'backtest_prompt_copied'))
      .orderBy(asc(journalEntries.id));
  }

  /** Writes version 2 of a type's sheet, its definition changed (TAX-20). */
  async function changeSheet(typeId: string) {
    await db.insert(typeSheetVersions).values({
      eventTypeId: typeId,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: 'narrows',
      content: { name: typeId },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2, definition: NEW_DEFINITION })
      .where(eq(eventTypes.id, typeId));
  }

  /**
   * Creates a request of two types, then takes the feud out of its prompt, changes both
   * sheets and learns the player's first NBA game before regenerating its prompt at
   * REGENERATED_AT (CL-BKT-07, CL-BKT-08).
   */
  async function regenerateAfterChanges(): Promise<number> {
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    const created = await db.transaction(async (tx) => createRequest(tx, player.id));
    const id = created.ok ? created.value.id : 0;
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.eventTypeId, FEUD));
    await changeSheet(MEDIA_STORM);
    await changeSheet(FEUD);
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: player.id,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: '2019-10-23',
      computedAt: new Date(CREATED_AT),
    });
    at(REGENERATED_AT);
    await db.transaction(async (tx) => regeneratePrompt(tx, id));
    return id;
  }

  async function requestOf(id: number) {
    const [request] = await db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
    return request;
  }

  it('[BKT-20] [CL-BKT-12] records nothing for a share that the owner canceled', async () => {
    const request = await insertRequest(db, { playerId: player.id });
    at(COPIED_AT);

    expect(await copy(request.id, 'share_canceled')).toStrictEqual(COPIED);
    expect(await lastCopiedAt(request.id)).toBeNull();
    expect(await copyEntries()).toStrictEqual([]);
  });

  it('[BKT-20] [CL-BKT-12] records a successful Copy and a completed Share, each journaled by the request alone', async () => {
    const request = await insertRequest(db, { playerId: player.id });

    at(COPIED_AT);
    expect(await copy(request.id, 'copied')).toStrictEqual(COPIED);
    expect(await lastCopiedAt(request.id)).toStrictEqual(new Date(COPIED_AT));
    at(SHARED_AT);
    expect(await copy(request.id, 'shared')).toStrictEqual(COPIED);
    expect(await lastCopiedAt(request.id)).toStrictEqual(new Date(SHARED_AT));

    const journaled = { backtestRequestId: request.id, playerId: null, params: {} };
    expect(await copyEntries()).toStrictEqual([journaled, journaled]);
  });

  it('[BKT-20] refuses the copy of a request that does not exist', async () => {
    expect(await copy(404, 'copied')).toStrictEqual({ ok: false, error: 'request_not_found' });
    expect(await copyEntries()).toStrictEqual([]);
  });

  it('[IHM-40] [CL-IHM-13] hides the banner on every device, keeping the instant in the application', async () => {
    const toDo = await insertRequest(db, { playerId: player.id });
    at(COPIED_AT);
    await copy(toDo.id, 'copied');
    expect(await banner()).toBe(toDo.id);
    at(HIDDEN_AT);

    expect(await hide()).toStrictEqual({ ok: true, value: { version: 1 } });

    expect(await banner()).toBeNull();
    const setting = await getUiSetting(db, 'inProgressBannerHiddenAt');
    expect(setting).toStrictEqual({ value: HIDDEN_AT, version: 1 });
  });

  it('[IHM-40] [CL-IHM-13] shows the banner again at the next copy of any request, until hidden again', async () => {
    const toDo = await insertRequest(db, { playerId: player.id });
    const other = await insertPlayer(db, { source: 'p02' });
    const imported = await insertRequest(db, { playerId: other.id });
    await insertImport(db, { request: imported });
    at(COPIED_AT);
    await copy(toDo.id, 'copied');
    at(HIDDEN_AT);
    await hide();

    at(RECOPIED_AT);
    await copy(imported.id, 'shared');
    expect(await banner()).toBe(toDo.id);
    at(REGENERATED_AT);
    expect(await hide()).toStrictEqual({ ok: true, value: { version: 2 } });
    expect(await banner()).toBeNull();
  });

  it('[BKT-20] [BKT-12] [CL-BKT-08] regenerates the prompt under the same reference, dated the owner’s day and produced anew', async () => {
    const id = await regenerateAfterChanges();

    const request = await requestOf(id);
    expect(request).toMatchObject({
      reference: 'REQ-2026-0001',
      createdAt: new Date(CREATED_AT),
      promptProducedAt: new Date(REGENERATED_AT),
    });
    const prompt = request?.promptText ?? '';
    expect(prompt).not.toMatch(PLACEHOLDER);
    expect(prompt).toContain("Request reference: REQ-2026-0001\nToday's date: 2026-11-20\n");
    expect(prompt).toContain(
      `${player.displayName} (ID ${player.id}), first NBA game on 2019-10-23`,
    );
  });

  it('[BKT-20] [CL-BKT-07] [CL-BKT-08] regenerates the prompt from the current sheets of the requested types alone, and records their versions', async () => {
    const id = await regenerateAfterChanges();

    const request = await requestOf(id);
    const prompt = request?.promptText ?? '';
    expect(prompt).toContain(NEW_DEFINITION);
    expect(prompt).toContain('["media-storm"]');
    expect(prompt).not.toContain(FEUD);
    expect(prompt).toContain('from his first NBA game to 2026-11-11 inclusive');
    const versions = await db
      .select({
        eventTypeId: backtestRequestTypes.eventTypeId,
        version: backtestRequestTypes.sheetVersionNumber,
      })
      .from(backtestRequestTypes)
      .where(eq(backtestRequestTypes.backtestRequestId, id))
      .orderBy(asc(backtestRequestTypes.eventTypeId));
    expect(versions).toStrictEqual([
      { eventTypeId: MEDIA_STORM, version: 2 },
      { eventTypeId: FEUD, version: 1 },
    ]);
  });

  it('[CL-BKT-08] throws for a request that does not exist and for a requested type no longer validated', async () => {
    const request = await insertRequest(db, { playerId: player.id });
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Too vague.' })
      .where(eq(eventTypes.id, MEDIA_STORM));
    const regenerate = async (id: number) => db.transaction(async (tx) => regeneratePrompt(tx, id));

    await expect(regenerate(404)).rejects.toThrow('regeneratePrompt: no request 404');
    await expect(regenerate(request.id)).rejects.toThrow(
      'regeneratePrompt: media-storm is no longer a validated research type',
    );
  });

  it('[CL-BKT-03] refuses to produce a prompt without a type or for a calendar-derived type', async () => {
    await insertCalendarType(db);
    const sheets = await validatedSheets(db, 'calculation');
    const calendar = sheets.filter(({ id }) => id === BIRTHDAY);
    const subject = {
      reference: 'REQ-2026-0001',
      today: '2026-11-11',
      player: { id: player.id, displayName: player.displayName, firstNbaGameOn: null },
    };

    await expect(producePrompt(db, { ...subject, types: [] })).rejects.toThrow(
      'producePrompt: a request researches one type at least (CL-BKT-03)',
    );
    await expect(
      producePrompt(db, {
        ...subject,
        types: calendar.map((sheet) => ({ sheet, periodStartOn: null, periodEndOn: '2026-11-11' })),
      }),
    ).rejects.toThrow('No request researches birthday (CL-BKT-03).');
  });
});
