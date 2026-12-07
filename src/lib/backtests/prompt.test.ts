import { and, asc, eq } from 'drizzle-orm';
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

import type { PromptCopyOutcome, SheetedType } from './prompt';
import type { Database } from '@/lib/db';
import type { PlayerRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
const COPIED_AT = toEpochMs(Date.UTC(2026, 10, 12, 18, 30));
const SHARED_AT = toEpochMs(Date.UTC(2026, 10, 13, 7, 45));
const HIDDEN_AT = toEpochMs(Date.UTC(2026, 10, 13, 8, 0));
const RECOPIED_AT = toEpochMs(Date.UTC(2026, 10, 14, 7, 0));
// 23:30 UTC on 19 November 2026 is 00:30 on 20 November in Paris, the owner's zone.
const REGENERATED_AT = toEpochMs(Date.UTC(2026, 10, 19, 23, 30));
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
   * Creates a request of two types for the player and one for another player, then takes
   * the feud out of the first one's prompt, changes both sheets and learns the player's
   * first NBA game before regenerating the first prompt at REGENERATED_AT (CL-BKT-07,
   * CL-BKT-08).
   */
  async function regenerateAfterChanges() {
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    const other = await insertPlayer(db, { source: 'p02' });
    const created = await db.transaction(async (tx) => createRequest(tx, player.id));
    const untouched = await db.transaction(async (tx) => createRequest(tx, other.id));
    const id = created.ok ? created.value.id : 0;
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(
        and(
          eq(backtestRequestTypes.backtestRequestId, id),
          eq(backtestRequestTypes.eventTypeId, FEUD),
        ),
      );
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
    return { id, otherId: untouched.ok ? untouched.value.id : 0 };
  }

  async function promptOf(id: number) {
    const [request] = await db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
    return request?.promptText ?? '';
  }

  /** The prompt produced for the player, with these types, on 11 November 2026. */
  async function promptFor(types: readonly SheetedType[]) {
    return producePrompt(db, {
      reference: 'REQ-2026-0001',
      today: '2026-11-11',
      player: { id: player.id, displayName: player.displayName, firstNbaGameOn: null },
      types,
    });
  }

  /** The validated research sheets, by identifier (TAX-33). */
  async function researchSheets() {
    const sheets = await validatedSheets(db, 'research_prompt');
    return new Map(sheets.map((sheet) => [sheet.id, sheet]));
  }

  it('[BKT-20] [CL-BKT-12] records nothing for a share that the owner canceled, nor for another request than the one copied', async () => {
    const request = await insertRequest(db, { playerId: player.id });
    const other = await insertPlayer(db, { source: 'p02' });
    const copied = await insertRequest(db, { playerId: other.id });
    at(COPIED_AT);

    expect(await copy(request.id, 'share_canceled')).toStrictEqual(COPIED);
    expect(await copy(copied.id, 'copied')).toStrictEqual(COPIED);
    expect(await lastCopiedAt(request.id)).toBeNull();
    expect(await copyEntries()).toStrictEqual([
      { backtestRequestId: copied.id, playerId: null, params: {} },
    ]);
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
    const { id } = await regenerateAfterChanges();

    const requests = await db
      .select({
        reference: backtestRequests.reference,
        createdAt: backtestRequests.createdAt,
        promptProducedAt: backtestRequests.promptProducedAt,
      })
      .from(backtestRequests)
      .orderBy(asc(backtestRequests.id));
    expect(requests).toStrictEqual([
      {
        reference: 'REQ-2026-0001',
        createdAt: new Date(CREATED_AT),
        promptProducedAt: new Date(REGENERATED_AT),
      },
      {
        reference: 'REQ-2026-0002',
        createdAt: new Date(CREATED_AT),
        promptProducedAt: new Date(CREATED_AT),
      },
    ]);
    const prompt = await promptOf(id);
    expect(prompt).not.toMatch(PLACEHOLDER);
    expect(prompt).toContain("Request reference: REQ-2026-0001\nToday's date: 2026-11-20\n");
    expect(prompt).toContain(
      `${player.displayName} (ID ${player.id}), first NBA game on 2019-10-23`,
    );
  });

  it('[BKT-20] [CL-BKT-07] [CL-BKT-08] regenerates the prompt from the current sheets of the requested types alone, and records their versions', async () => {
    const { id, otherId } = await regenerateAfterChanges();

    const prompt = await promptOf(id);
    expect(prompt).toContain(NEW_DEFINITION);
    expect(prompt).toContain('["media-storm"]');
    expect(prompt).not.toContain(FEUD);
    expect(prompt).toContain('from his first NBA game to 2026-11-11 inclusive');
    const versions = await db
      .select({
        requestId: backtestRequestTypes.backtestRequestId,
        eventTypeId: backtestRequestTypes.eventTypeId,
        version: backtestRequestTypes.sheetVersionNumber,
      })
      .from(backtestRequestTypes)
      .orderBy(asc(backtestRequestTypes.backtestRequestId), asc(backtestRequestTypes.eventTypeId));
    // The other request keeps the versions its prompt used (TAX-23).
    expect(versions).toStrictEqual([
      { requestId: id, eventTypeId: MEDIA_STORM, version: 2 },
      { requestId: id, eventTypeId: FEUD, version: 1 },
      { requestId: otherId, eventTypeId: MEDIA_STORM, version: 1 },
      { requestId: otherId, eventTypeId: FEUD, version: 1 },
    ]);
  });

  it('[CL-BKT-08] regenerates the prompt with its types in the order of the taxonomy, the order of their creation, whatever the order of their identifiers', async () => {
    const brawl = 'brawl-fallout';
    await db
      .update(eventTypes)
      .set({ createdAt: new Date(CREATED_AT) })
      .where(eq(eventTypes.id, MEDIA_STORM));
    await insertEventType(db, { id: brawl, name: 'Brawl fallout', createdAt: new Date(COPIED_AT) });
    const request = await insertRequest(db, {
      playerId: player.id,
      types: [brawl, MEDIA_STORM].map((eventTypeId) => ({
        eventTypeId,
        startOn: '2025-07-01',
        endOn: '2026-11-08',
      })),
    });

    await db.transaction(async (tx) => regeneratePrompt(tx, request.id));

    expect(await promptOf(request.id)).toContain('["media-storm", "brawl-fallout"]');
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

    await expect(promptFor([])).rejects.toThrow(
      'producePrompt: a request researches one type at least (CL-BKT-03)',
    );
    await expect(
      promptFor(
        calendar.map((sheet) => ({ sheet, periodStartOn: null, periodEndOn: '2026-11-11' })),
      ),
    ).rejects.toThrow('No request researches birthday (CL-BKT-03).');
  });

  it('[BKT-22] writes the overall period from the earliest start of the requested types, his first NBA game first, to their latest end', async () => {
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    const sheets = await researchSheets();
    const typed = (id: string, periodStartOn: string | null, periodEndOn: string) => {
      const sheet = sheets.get(id);
      return sheet === undefined ? [] : [{ sheet, periodStartOn, periodEndOn }];
    };
    const dated = typed(MEDIA_STORM, '2025-07-01', '2026-11-11');
    const earlier = typed(FEUD, '2022-07-01', '2026-11-01');
    const fromFirstGame = typed(FEUD, null, '2026-11-01');

    expect(await promptFor([...dated, ...earlier])).toContain(
      'public from 2022-07-01 to 2026-11-11 inclusive, for each',
    );
    expect(await promptFor([...earlier, ...dated])).toContain(
      'public from 2022-07-01 to 2026-11-11 inclusive, for each',
    );
    expect(await promptFor([...dated, ...fromFirstGame])).toContain(
      'public from his first NBA game to 2026-11-11 inclusive, for each',
    );
    expect(await promptFor([...fromFirstGame, ...dated])).toContain(
      'public from his first NBA game to 2026-11-11 inclusive, for each',
    );
  });

  it('[TAX-33] [CL-TAX-14] writes the coverage threshold of a sheet once, at the end of its dating rule', async () => {
    await insertEventType(db, {
      id: FEUD,
      name: 'Public feud',
      coverageThresholdOutlets: 3,
      coverageThresholdDays: 2,
    });
    const sheets = await researchSheets();
    const feud = sheets.get(FEUD);
    const types =
      feud === undefined ? [] : [{ sheet: feud, periodStartOn: null, periodEndOn: '2026-11-11' }];

    const prompt = await promptFor(types);

    expect(prompt.split('Coverage threshold: 3 distinct outlets within 2 days.')).toHaveLength(2);
  });
});
