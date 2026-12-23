import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { buildPrompt } from '@/lib/ai-exchange';
import {
  backtestCoveragePeriods,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  journalEntries,
  outboxFacts,
  playerIndicators,
  sequenceCounters,
  typeSheetVersions,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { withdraw } from '@/lib/players';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest as insertRequestRow,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { cancelRequestToDo } from './edit';
import { createRequest } from './request';

import type { ProfiledRequestKind } from './request';
import type { PromptPeriod, PromptTypeSheet } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { EventTypeRow, PlayerRow, TypePeriod } from '@/lib/testing';

const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
// 23:30 UTC on 11 November 2026 is 00:30 on 12 November in Paris.
const PARIS_MIDNIGHT_PAST = toEpochMs(Date.UTC(2026, 10, 11, 23, 30));
// 23:30 UTC on 31 December 2026 is 00:30 on 1 January 2027 in Paris.
const PARIS_NEW_YEAR = toEpochMs(Date.UTC(2026, 11, 31, 23, 30));
const TODAY = '2026-11-11';
const FIRST_GAME_ON = '2019-10-23';
const FEUD = 'public-feud';
const RECORD = 'record-approach';
const FIRST_REFERENCE = 'REQ-2026-0001';
// The limits that the prompt writes by default (DSN-20, H-BKT-09).
const DEFAULT_LIMITS = { maxTextLength: 200, maxSources: 3 };
const PLACEHOLDER = /\{\{[A-Z_]+\}\}/u;

/** A type that the prompt asks for, and the days it asks. */
type Asked = Readonly<{ type: EventTypeRow; startOn: string | null; endOn: string }>;

/** A stored sheet as the prompt sends it, its coverage threshold given apart (CL-TAX-14). */
function promptSheet(row: EventTypeRow): PromptTypeSheet {
  const { coverageThresholdOutlets: outlets, coverageThresholdDays: days } = row;
  return {
    id: row.id,
    name: row.name,
    definition: row.definition,
    inclusionCriteria: row.inclusionCriteria,
    exclusionCriteria: row.exclusionCriteria,
    datingRule: row.datingRule,
    knownInAdvance: row.knownInAdvance,
    isCalendarDerived: false,
    coverageThreshold: outlets === null || days === null ? null : { outlets, days },
    genericExample: row.genericExample,
  };
}

/**
 * The prompt that the research-prompt builder writes for the first request under these
 * limits, those in force by default (BKT-22).
 */
function expectedPrompt(
  player: Readonly<{ id: string; displayName: string; firstNbaGameOn: string | null }>,
  asked: Readonly<{ overallPeriod: PromptPeriod; types: readonly Asked[] }>,
  limits = DEFAULT_LIMITS,
): string {
  const built = buildPrompt({
    reference: FIRST_REFERENCE,
    today: TODAY,
    player,
    overallPeriod: asked.overallPeriod,
    requestedTypes: asked.types.map(({ type, startOn, endOn }) => ({
      sheet: promptSheet(type),
      period: { startOn, endOn },
    })),
    ...limits,
  });
  return built.ok ? built.prompt : built.error.kind;
}

/** A requested type of a request, at version 1, as `typesOf` reads it. */
function period(eventTypeId: string, startOn: string | null, endOn = TODAY) {
  return { eventTypeId, version: 1, startOn, endOn, isRequested: true };
}

/** Every validated research type covered from his first NBA game to `endOn`. */
function coveredUpTo(endOn: string): readonly TypePeriod[] {
  return [MEDIA_STORM, FEUD, RECORD].map((eventTypeId) => ({
    eventTypeId,
    startOn: FIRST_GAME_ON,
    endOn,
  }));
}

describe('the creation of backtest requests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(CREATED_AT));
    player = await insertPlayer(db, { source: 'p01' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Validates three research types, the last one known in advance with a coverage threshold. */
  async function validateThreeTypes(): Promise<readonly EventTypeRow[]> {
    return [
      await insertEventType(db),
      await insertEventType(db, { id: FEUD, name: 'Public feud' }),
      await insertEventType(db, {
        id: RECORD,
        name: 'Record approach',
        knownInAdvance: true,
        coverageThresholdOutlets: 3,
        coverageThresholdDays: 2,
      }),
    ];
  }

  /** Stores the player's first NBA game (STA-47, CL-STA-12). */
  async function knowFirstGame(playerId: string, on = FIRST_GAME_ON) {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: on,
      computedAt: new Date(CREATED_AT),
    });
  }

  /** Profiles the player with an imported request covering `covered` (BKT-10). */
  async function profile(covered: readonly TypePeriod[]) {
    const request = await insertRequestRow(db, {
      playerId: player.id,
      types: covered,
      overrides: { createdOn: '2025-06-30' },
    });
    await insertImport(db, { request, covered, importedAt: new Date(CREATED_AT) });
  }

  /**
   * Writes substantive versions 2, 3… of a type's sheet, each broadening it or not, the
   * last one in force (TAX-20, CL-BKT-05).
   */
  async function changeSheet(typeId: string, broadens: readonly boolean[]) {
    for (const [index, isBroadening] of broadens.entries()) {
      await db.insert(typeSheetVersions).values({
        eventTypeId: typeId,
        versionNumber: index + 2,
        kind: 'substantive_change',
        substantiveScope: isBroadening ? 'broadens' : 'narrows',
        isBroadening,
        content: { name: typeId },
      });
    }
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: broadens.length + 1 })
      .where(eq(eventTypes.id, typeId));
  }

  async function create(playerId: string, kind?: ProfiledRequestKind) {
    return db.transaction(async (tx) => createRequest(tx, playerId, kind));
  }

  /** The identifier of the request that the owner's action created. */
  async function createdId(playerId: string, kind?: ProfiledRequestKind): Promise<number> {
    const created = await create(playerId, kind);
    expect(created).toMatchObject({ ok: true, value: { created: true } });
    return created.ok ? created.value.id : 0;
  }

  async function requestOf(id: number) {
    const [row] = await db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
    return row;
  }

  async function kindOf(id: number) {
    const request = await requestOf(id);
    return request?.kind;
  }

  async function promptOf(id: number) {
    const request = await requestOf(id);
    return request?.promptText ?? '';
  }

  /** The types of a request, each with its version and period. */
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

  async function requestCount() {
    const requests = await db.select().from(backtestRequests);
    return requests.length;
  }

  /** The entries that journal the creation of a request (TRV-41). */
  async function creationEntries() {
    return db
      .select({
        backtestRequestId: journalEntries.backtestRequestId,
        playerId: journalEntries.playerId,
        eventTypeId: journalEntries.eventTypeId,
        importId: journalEntries.importId,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'backtest_request_created'));
  }

  it('[BKT-01] [BKT-08] [BKT-20] [BKT-22] [CA-BKT-01] creates a to-do initial request by hand with its three types over the career and its stored prompt', async () => {
    const types = await validateThreeTypes();
    await knowFirstGame(player.id);

    const created = await create(player.id);

    const [request] = await db.select().from(backtestRequests);
    expect(created).toStrictEqual({
      ok: true,
      value: { id: request?.id, reference: FIRST_REFERENCE, created: true },
    });
    expect(request).toMatchObject({
      playerId: player.id,
      kind: 'initial',
      trigger: 'manual_action',
      triggerEventTypeId: null,
      triggerImportId: null,
      status: 'to_do',
      createdAt: new Date(CREATED_AT),
      createdOn: TODAY,
      promptProducedAt: new Date(CREATED_AT),
      lastCopiedAt: null,
    });
    expect(await typesOf(request?.id ?? 0)).toStrictEqual([
      period(MEDIA_STORM, FIRST_GAME_ON),
      period(FEUD, FIRST_GAME_ON),
      period(RECORD, FIRST_GAME_ON),
    ]);
    const prompt = request?.promptText ?? '';
    expect(prompt).toBe(
      expectedPrompt(
        { id: player.id, displayName: player.displayName, firstNbaGameOn: FIRST_GAME_ON },
        {
          overallPeriod: { startOn: FIRST_GAME_ON, endOn: TODAY },
          types: types.map((type) => ({ type, startOn: FIRST_GAME_ON, endOn: TODAY })),
        },
      ),
    );
    expect(prompt).not.toMatch(PLACEHOLDER);
  });

  it('[BKT-01] [BKT-08] creates an initial request for a player without backtest whatever the choice, from his first NBA game while its date is unknown', async () => {
    await insertEventType(db);

    const id = await createdId(player.id, 'full_redo');

    expect(await kindOf(id)).toBe('initial');
    expect(await typesOf(id)).toStrictEqual([period(MEDIA_STORM, null)]);
    const prompt = await promptOf(id);
    expect(prompt).toContain('first NBA game date to be established');
    expect(prompt).toContain('from his first NBA game to 2026-11-11 inclusive');
  });

  it('[BKT-20] writes the limits in force into the prompt', async () => {
    const mediaStorm = await insertEventType(db);
    await db.transaction(async (tx) => {
      await setParam(tx, { key: 'backtests.maxSourcesPerEvent', value: 4, expectedVersion: 0 });
      await setParam(tx, { key: 'events.maxDescriptionLength', value: 150, expectedVersion: 0 });
    });

    const id = await createdId(player.id);

    const prompt = await promptOf(id);
    expect(prompt).toBe(
      expectedPrompt(
        { id: player.id, displayName: player.displayName, firstNbaGameOn: null },
        {
          overallPeriod: { startOn: null, endOn: TODAY },
          types: [{ type: mediaStorm, startOn: null, endOn: TODAY }],
        },
        { maxTextLength: 150, maxSources: 4 },
      ),
    );
    expect(prompt).toContain('of at most 150 characters');
  });

  it('[BKT-01] creates a request for a paused player and refuses a withdrawn or unknown one', async () => {
    await insertEventType(db);
    const paused = await insertPlayer(db, { source: 'p02', overrides: { status: 'paused' } });
    const withdrawn = await insertPlayer(db, { source: 'p03', overrides: { status: 'withdrawn' } });

    expect(await create(paused.id)).toMatchObject({ ok: true, value: { created: true } });
    expect(await create(withdrawn.id)).toStrictEqual({ ok: false, error: 'player_withdrawn' });
    expect(await create('6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f')).toStrictEqual({
      ok: false,
      error: 'player_not_found',
    });
    expect(await create('not-a-player')).toStrictEqual({ ok: false, error: 'player_not_found' });
    expect(await requestCount()).toBe(1);
  });

  /** The withdrawal of a player's page: his status, then his request to do (module map 1.7). */
  async function withdrawAndCancel(playerId: string) {
    return db.transaction(async (tx) => {
      const withdrawn = await withdraw(tx, playerId, { expectedVersion: 1 });
      await cancelRequestToDo(tx, playerId, 'player_withdrawn');
      return withdrawn;
    });
  }

  const canceled = { status: 'canceled', cancellationReasonCode: 'player_withdrawn' };
  it.each([
    ['creation', [create, withdrawAndCancel], [[{ ok: true }, { ok: true }], [canceled]]],
    ['withdrawal', [withdrawAndCancel, create], [[{ ok: true }, err('player_withdrawn')], []]],
  ] as const)(
    '[JOU-19] [CA-JOU-12] [BKT-14] [CA-BKT-09] leaves a withdrawn player no request to do, whichever of a creation and a withdrawal commits first (the %s first)',
    async (_, [first, second], [outcomes, rows]) => {
      await insertEventType(db);
      expect([await first(player.id), await second(player.id)]).toMatchObject(outcomes);
      expect(await db.select().from(backtestRequests)).toMatchObject(
        rows.map((row) => ({ playerId: player.id, ...row })),
      );
    },
  );

  it('[BKT-02] [CL-BKT-03] [CA-TAX-04] creates nothing while no research type is validated, a calendar-derived one included', async () => {
    await insertCalendarType(db);
    await insertEventType(db, { id: 'rivalry-taunt', name: 'Rivalry taunt', status: 'proposed' });

    expect(await create(player.id)).toStrictEqual({ ok: false, error: 'no_research_type' });
    expect(await requestCount()).toBe(0);
    expect(await db.select().from(sequenceCounters)).toStrictEqual([]);
  });

  it('[CA-TAX-04] [CL-BKT-03] leaves a proposed type and a calendar-derived type out of the request and its prompt', async () => {
    await insertEventType(db);
    await insertCalendarType(db);
    await insertEventType(db, { id: 'rivalry-taunt', name: 'Rivalry taunt', status: 'proposed' });

    const id = await createdId(player.id);

    expect(await typesOf(id)).toStrictEqual([period(MEDIA_STORM, null)]);
    const prompt = await promptOf(id);
    expect(prompt).toContain('["media-storm"]');
    expect(prompt).not.toContain('birthday');
    expect(prompt).not.toContain('rivalry-taunt');
  });

  it('[BKT-07] gives back the request to do and creates nothing, drawing no reference', async () => {
    await insertEventType(db);
    const toDo = await insertRequestRow(db, { playerId: player.id });
    const other = await insertPlayer(db, { source: 'p02' });

    expect(await create(player.id, 'full_redo')).toStrictEqual({
      ok: true,
      value: { id: toDo.id, reference: FIRST_REFERENCE, created: false },
    });
    expect(await requestCount()).toBe(1);
    expect(await creationEntries()).toStrictEqual([]);
    expect(await create(other.id)).toMatchObject({ value: { reference: 'REQ-2026-0002' } });
  });

  it('[BKT-07] gives back the request to do that another creation wrote meanwhile (partial unique index)', async () => {
    await insertEventType(db);
    // The other creation commits after this one found no request to do, before its insert.
    await db.execute(
      sql.raw(`create function create_elsewhere() returns trigger language plpgsql as $$
        begin
          insert into backtest_requests (reference, player_id, kind, trigger, created_on, prompt_text, prompt_produced_at)
            values ('REQ-2026-0900', '${player.id}', 'initial', 'manual_action', '2026-11-11', 'Another prompt.', now());
          return new;
        end $$`),
    );
    await db.execute(sql`
      create trigger create_elsewhere after update on sequence_counters
      for each row execute function create_elsewhere()`);

    const created = await create(player.id);

    const [elsewhere] = await db.select().from(backtestRequests);
    expect(created).toStrictEqual({
      ok: true,
      value: { id: elsewhere?.id, reference: 'REQ-2026-0900', created: false },
    });
    expect(await requestCount()).toBe(1);
    expect(await db.select().from(backtestRequestTypes)).toStrictEqual([]);
    expect(await creationEntries()).toStrictEqual([]);
  });

  describe('for a profiled player', () => {
    beforeEach(async () => {
      await validateThreeTypes();
      await knowFirstGame(player.id);
    });

    it('[BKT-09] [CA-BKT-07] fills the gaps by default: each type from 2025-07-01 to 2026-11-11', async () => {
      await profile(coveredUpTo('2025-06-30'));

      const id = await createdId(player.id);

      expect(await kindOf(id)).toBe('supplement');
      expect(await typesOf(id)).toStrictEqual([
        period(MEDIA_STORM, '2025-07-01'),
        period(FEUD, '2025-07-01'),
        period(RECORD, '2025-07-01'),
      ]);
      expect(await promptOf(id)).toContain('from 2025-07-01 to 2026-11-11 inclusive');
    });

    it('[BKT-09] [CL-BKT-05] creates nothing when every type is covered up to today, and offers a full redo', async () => {
      await profile(coveredUpTo(TODAY));

      expect(await create(player.id, 'supplement')).toStrictEqual({
        ok: false,
        error: 'coverage_complete',
      });
      expect(await requestCount()).toBe(1);
    });

    it('[BKT-09] redoes every research type over the whole career', async () => {
      await profile(coveredUpTo(TODAY));

      const id = await createdId(player.id, 'full_redo');

      expect(await kindOf(id)).toBe('full_redo');
      expect(await typesOf(id)).toStrictEqual([
        period(MEDIA_STORM, FIRST_GAME_ON),
        period(FEUD, FIRST_GAME_ON),
        period(RECORD, FIRST_GAME_ON),
      ]);
    });

    it('[CL-BKT-05] asks from the first day of a hole: covered to 2022-06-30 and from 2023-07-01 to 2025-06-30, from 2022-07-01', async () => {
      await profile([
        { eventTypeId: MEDIA_STORM, startOn: FIRST_GAME_ON, endOn: '2022-06-30' },
        ...coveredUpTo(TODAY).filter((covered) => covered.eventTypeId !== MEDIA_STORM),
      ]);
      await profile([{ eventTypeId: MEDIA_STORM, startOn: '2023-07-01', endOn: '2025-06-30' }]);

      const id = await createdId(player.id);

      expect(await typesOf(id)).toStrictEqual([period(MEDIA_STORM, '2022-07-01')]);
    });

    it('[BKT-09] [CL-BKT-05] asks a type broadened since its research over the whole career at its version in force, and leaves a narrowed one its coverage', async () => {
      await profile(coveredUpTo('2025-06-30'));
      await changeSheet(FEUD, [true]);
      await changeSheet(RECORD, [false]);

      const id = await createdId(player.id);

      expect(await typesOf(id)).toStrictEqual([
        period(MEDIA_STORM, '2025-07-01'),
        { ...period(FEUD, FIRST_GAME_ON), version: 2 },
        { ...period(RECORD, '2025-07-01'), version: 2 },
      ]);
    });

    it('[CL-BKT-05] judges a coverage against the latest broadening version: covered under version 3, between broadening versions 2 and 4, it no longer counts', async () => {
      await profile(coveredUpTo('2025-06-30'));
      await changeSheet(MEDIA_STORM, [true, false, true]);
      await db
        .update(backtestCoveragePeriods)
        .set({ sheetVersionNumber: 3 })
        .where(eq(backtestCoveragePeriods.eventTypeId, MEDIA_STORM));

      const id = await createdId(player.id);

      expect(await typesOf(id)).toStrictEqual([
        { ...period(MEDIA_STORM, FIRST_GAME_ON), version: 4 },
        period(FEUD, '2025-07-01'),
        period(RECORD, '2025-07-01'),
      ]);
    });

    it('[BKT-09] leaves out a type covered up to today', async () => {
      await profile([
        ...coveredUpTo(TODAY).filter((covered) => covered.eventTypeId !== FEUD),
        { eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: '2026-11-01' },
      ]);

      const id = await createdId(player.id, 'supplement');

      expect(await typesOf(id)).toStrictEqual([period(FEUD, '2026-11-02')]);
    });
  });

  it('[BKT-08] [CL-BKT-10] creates nothing while his first NBA game comes after today: an initial request or a full redo with its own refusal, “Fill gaps” as complete', async () => {
    await validateThreeTypes();
    await knowFirstGame(player.id, '2026-11-12');

    expect(await create(player.id)).toStrictEqual({ ok: false, error: 'career_not_started' });
    expect(await requestCount()).toBe(0);
    await profile(coveredUpTo('2025-06-30'));
    expect(await create(player.id, 'full_redo')).toStrictEqual(err('career_not_started'));
    expect(await create(player.id, 'supplement')).toStrictEqual(err('coverage_complete'));
    expect(await requestCount()).toBe(1);
  });

  it('[CL-BKT-10] ends the periods on the owner’s day: created at 00:30 Paris time on 12 November 2026, on 2026-11-12', async () => {
    await insertEventType(db);
    await knowFirstGame(player.id);
    onTestFinished(installFakeClock(fixedClock(PARIS_MIDNIGHT_PAST)));

    const id = await createdId(player.id);

    const request = await requestOf(id);
    expect(request?.createdOn).toBe('2026-11-12');
    expect(request?.promptText).toContain("Today's date: 2026-11-12");
    expect(await typesOf(id)).toStrictEqual([period(MEDIA_STORM, FIRST_GAME_ON, '2026-11-12')]);
  });

  it('[BKT-12] [CL-BKT-11] numbers the references once each, canceled requests included, in each year of the owner’s calendar, and writes them into the prompt', async () => {
    await insertEventType(db);
    const second = await insertPlayer(db, { source: 'p02' });
    const third = await insertPlayer(db, { source: 'p03' });
    const first = await create(player.id);
    await db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(CREATED_AT) })
      .where(eq(backtestRequests.playerId, player.id));
    const again = await create(player.id);
    await db
      .update(sequenceCounters)
      .set({ lastValue: 9999 })
      .where(eq(sequenceCounters.name, 'request_reference_2026'));
    const beyond = await create(second.id);
    onTestFinished(installFakeClock(fixedClock(PARIS_NEW_YEAR)));
    const nextYear = await create(third.id);

    const references = [first, again, beyond, nextYear].map((created) =>
      created.ok ? created.value.reference : created.error,
    );
    expect(references).toStrictEqual([
      FIRST_REFERENCE,
      'REQ-2026-0002',
      'REQ-2026-10000',
      'REQ-2027-0001',
    ]);
    const prompts = await db
      .select({ reference: backtestRequests.reference, prompt: backtestRequests.promptText })
      .from(backtestRequests);
    for (const { reference, prompt } of prompts) {
      expect(prompt).toContain(`Request reference: ${reference}\n`);
      expect(prompt).toContain(`"request_reference": "${reference}"`);
    }
  });

  it('[VUE-07] [CA-VUE-07] [CA-TEL-03] [TEL-18] calls nothing out, leaves the request to do, notifies nothing and journals the creation by the request alone', async () => {
    await insertEventType(db);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    onTestFinished(() => {
      fetchSpy.mockRestore();
    });

    const id = await createdId(player.id);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await requestOf(id)).toMatchObject({ status: 'to_do', importedAt: null });
    expect(await db.select().from(outboxFacts)).toStrictEqual([]);
    expect(await creationEntries()).toStrictEqual([
      { backtestRequestId: id, playerId: null, eventTypeId: null, importId: null, params: {} },
    ]);
  });
});
