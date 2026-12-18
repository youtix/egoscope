import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  games,
  journalEntries,
  outboxFacts,
  parameterOverrides,
  playerIndicators,
  seasons,
  typeSheetVersions,
} from '@/lib/db';
import { pause, withdraw } from '@/lib/players';
import { changedElsewhere, err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest as insertRequestRow,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { cancel, cancelRequestToDo, reduce, reductionOptions, update } from './edit';
import { createRequest } from './request';
import { get } from './request-detail';

import type { RequestCancel, RequestReduction } from './edit';
import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { Database, Transaction } from '@/lib/db';
import type { PlayerRow, TypePeriod } from '@/lib/testing';

// The request is created on 2 November 2026 and edited on 12 November, both in Paris: the
// edit at 00:30 in Paris, still 11 November in UTC, so that its day is the owner's (CL-BKT-10).
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 2, 10, 0));
const EDITED_AT = toEpochMs(Date.UTC(2026, 10, 11, 23, 30));
const VALIDATED_BEFORE = Date.UTC(2026, 9, 1, 10, 0);
const VALIDATED_AFTER = Date.UTC(2026, 10, 5, 10, 0);
const CREATED_ON = '2026-11-02';
const EDITED_ON = '2026-11-12';
const FIRST_GAME_ON = '2022-10-18';
const FEUD = 'public-feud';
const RECORD = 'record-approach';
const COMPLETE = 'trade-rumor';
const OLD = 'old-type';
const REFERENCE = 'REQ-2026-0001';
const TO_2022_23 = { removedTypeIds: [], season: '2022-23' } as const;
// A season that no reduction offers, ending before his first NBA game: an edit refused for
// its request, its status or its version is refused before its season is judged (issue #779).
const BEFORE_CAREER = { removedTypeIds: [], season: '2021-22' } as const;
// A value of `events.maxDescriptionLength` below its default of 200, which bounds a
// cancellation's reason, and the longest reason, in code points: a ball is one, two
// UTF-16 units (DSN-20).
const MAX_REASON_LENGTH = 80;
const LONGEST_REASON = '🏀'.repeat(MAX_REASON_LENGTH);
/** A cancellation refused for the one breach of its reason (DSN-20, DSN-21). */
const invalid = (breach: TextRuleBreach) => err({ kind: 'invalid_reason', breaches: [breach] });
// Each stored season with its first and last game days; 2026-27 is in progress.
const SEASONS = [
  ['2021-22', '2021-10-19', '2022-06-16'],
  ['2022-23', '2022-10-18', '2023-06-12'],
  ['2023-24', '2023-10-24', '2024-06-17'],
  ['2024-25', '2024-10-22', '2025-06-22'],
  ['2025-26', '2025-10-21', '2026-06-19'],
  ['2026-27', '2026-10-20', '2026-11-07'],
] as const;

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** A period that a request asks for or an import covers, to the creation day by default. */
function period(eventTypeId: string, startOn: string, endOn = CREATED_ON): TypePeriod {
  return { eventTypeId, startOn, endOn };
}
const STORM = period(MEDIA_STORM, FIRST_GAME_ON);

/** A requested type at version 1 as `typesOf` reads it. */
function planned(eventTypeId: string, startOn: string | null, endOn: string) {
  return { eventTypeId, version: 1, startOn, endOn, isRequested: true };
}

const out = (type: ReturnType<typeof planned>) => ({ ...type, isRequested: false });
const second = (type: ReturnType<typeof planned>) => ({ ...type, version: 2 });

/** The block of the prompt that asks for a type from his first NBA game to `endOn`. */
const asked = (typeId: string, name: string, endOn: string) =>
  `Type "${typeId}": ${name}\nPeriod to cover: from ${FIRST_GAME_ON} to ${endOn} inclusive`;

/** A request canceled by the owner on 12 November, with its reason or none (BKT-14). */
const cancellation = (reason: string | null) => ({
  status: 'canceled',
  canceledAt: new Date(EDITED_AT),
  cancellationReasonCode: null,
  cancellationReasonText: reason,
  rowVersion: 2,
});

describe('the edits of backtest requests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let player: PlayerRow;
  let restoreClock: () => void;

  /** Stores two games of each season; gives the first game of 2022-23, his first. */
  async function storeSeasons(): Promise<number> {
    const at = new Date(CREATED_AT);
    const statsSource = 'sportsdataverse_espn' as const;
    await db.insert(seasons).values(SEASONS.map(([season]) => ({ season, statsSource })));
    const days = SEASONS.flatMap(([season, ...ends]) => ends.map((on) => ({ season, on })));
    const rows = await db
      .insert(games)
      .values(
        days.map(({ season, on }) => ({
          statsSource,
          sourceGameRef: `${season}:${on}`,
          season,
          phase: 'regular_season' as const,
          status: 'scheduled' as const,
          scheduledStartAt: at,
          gameDayOn: on,
          lastFetchedAt: at,
          scheduleChangedAt: at,
        })),
      )
      .returning({ id: games.id, on: games.gameDayOn });
    return rows.find(({ on }) => on === FIRST_GAME_ON)?.id ?? 0;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    restoreClock = installFakeClock(fixedClock(CREATED_AT));
    player = await insertPlayer(db, { source: 'p01' });
    await db.insert(playerIndicators).values({
      playerId: player.id,
      indicatorSeason: '2022-23',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: await storeSeasons(),
      firstNbaGameOn: FIRST_GAME_ON,
      computedAt: new Date(CREATED_AT),
    });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** From now on, the owner edits on 12 November, at 00:30 in Paris. */
  function editDay() {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(EDITED_AT));
  }

  /** Dates the validation of a type, or its reactivation from withdrawn, at `at` (TAX-10). */
  async function validatedAt(id: string, at: number, fromStatus: 'proposed' | 'withdrawn') {
    const changedAt = new Date(at);
    await db
      .insert(eventTypeStatusChanges)
      .values({ eventTypeId: id, changedAt, fromStatus, toStatus: 'validated' });
  }

  async function validated(id: string, at: number) {
    await insertEventType(db, { id, name: id });
    await validatedAt(id, at, 'proposed');
  }

  async function setStatus(id: string, status: 'validated' | 'withdrawn') {
    await db
      .update(eventTypes)
      .set({
        status,
        withdrawalReasonKind: status === 'withdrawn' ? 'entered' : null,
        withdrawalReason: status === 'withdrawn' ? 'Too rare to research.' : null,
      })
      .where(eq(eventTypes.id, id));
  }

  /** Writes version 2 of a type's sheet, a substantive change, in force (TAX-20). */
  async function secondVersion(id: string, isBroadening: boolean) {
    await db.insert(typeSheetVersions).values({
      eventTypeId: id,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: isBroadening ? 'broadens' : 'narrows',
      isBroadening,
      content: { name: id },
    });
    await db.update(eventTypes).set({ currentVersionNumber: 2 }).where(eq(eventTypes.id, id));
  }

  /** A request to do written by the factory on 2 November, its prompt copied then. */
  async function requestOf(types: readonly TypePeriod[] = [STORM], playerId = player.id) {
    const at = new Date(CREATED_AT);
    const overrides = { lastCopiedAt: at, createdAt: at };
    return insertRequestRow(db, { playerId, types, overrides });
  }

  async function created(kind?: 'supplement') {
    const result = await db.transaction(async (tx) => createRequest(tx, player.id, kind));
    return result.ok ? result.value.id : 0;
  }

  async function row(id: number) {
    const [request] = await db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
    return request;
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

  async function journalOf(id: number) {
    const entries = await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.backtestRequestId, id))
      .orderBy(asc(journalEntries.id));
    return entries.map(({ key }) => key);
  }

  /** What the request screen reads of a request: outdated types, copy state and prompt. */
  async function screenOf(id: number) {
    const request = await get(db, id, EDITED_AT);
    const outdated = request?.types.filter((type) => type.isSheetOutdated) ?? [];
    return {
      outdated: outdated.map((type) => type.eventTypeId),
      isCopiedTextStale: request?.isCopiedTextStale,
      reference: request?.reference,
      prompt: request?.prompt.text ?? '',
      producedAt: request?.prompt.producedAt,
    };
  }

  const edit = {
    update: async (requestId: number, expectedVersion = 1) =>
      db.transaction(async (tx) => update(tx, { requestId, expectedVersion })),
    reduce: async (change: Omit<RequestReduction, 'expectedVersion'>, expectedVersion = 1) =>
      db.transaction(async (tx) => reduce(tx, { ...change, expectedVersion })),
    cancel: async (change: Omit<RequestCancel, 'expectedVersion'>, expectedVersion = 1) =>
      db.transaction(async (tx) => cancel(tx, { ...change, expectedVersion })),
  };

  it('[BKT-15] [CL-BKT-08] [CA-BKT-16] [CL-BKT-10] updates a request whose prompt used version 1: version 2 recorded, a type validated since added over the career, one validated before left out, one withdrawn removed, every end on the update day', async () => {
    await insertEventType(db);
    await validated(OLD, VALIDATED_BEFORE);
    const id = await created();
    await secondVersion(MEDIA_STORM, false);
    await validated(FEUD, VALIDATED_AFTER);
    await validated(RECORD, VALIDATED_BEFORE);
    await setStatus(OLD, 'withdrawn');
    editDay();
    expect(await screenOf(id)).toMatchObject({ outdated: [MEDIA_STORM] });

    expect(await edit.update(id)).toStrictEqual(ok({ rowVersion: 2 }));

    expect(await typesOf(id)).toStrictEqual([
      second(planned(MEDIA_STORM, FIRST_GAME_ON, EDITED_ON)),
      planned(FEUD, FIRST_GAME_ON, EDITED_ON),
    ]);
    const { prompt, ...screen } = await screenOf(id);
    expect({ ...screen, journal: await journalOf(id) }).toStrictEqual({
      outdated: [],
      isCopiedTextStale: false,
      reference: REFERENCE,
      producedAt: EDITED_AT,
      journal: ['backtest_request_created', 'backtest_request_updated'],
    });
    expect([
      prompt.includes(`Request reference: ${REFERENCE}`),
      prompt.includes(`Today's date: ${EDITED_ON}`),
      prompt.includes(asked(FEUD, FEUD, EDITED_ON)),
      prompt.includes(asked(MEDIA_STORM, 'Media storm', EDITED_ON)),
      prompt.includes(OLD),
    ]).toStrictEqual([true, true, true, true, false]);
  });

  it('[CL-BKT-08] [CL-BKT-05] gives a type reactivated in a supplement the period of a new supplement: from its first uncovered day, over the career once broadened, and not at all once covered up to today', async () => {
    const types = [
      period(MEDIA_STORM, FIRST_GAME_ON, '2025-06-30'),
      period(FEUD, FIRST_GAME_ON, '2024-06-30'),
      period(RECORD, FIRST_GAME_ON, EDITED_ON),
      period(COMPLETE, FIRST_GAME_ON, EDITED_ON),
    ];
    for (const { eventTypeId } of types) {
      await insertEventType(db, { id: eventTypeId, name: eventTypeId });
    }
    const overrides = { createdOn: '2025-06-30' };
    const profile = await insertRequestRow(db, { playerId: player.id, types, overrides });
    await insertImport(db, { request: profile, covered: types });
    for (const typeId of [FEUD, RECORD, COMPLETE]) {
      await setStatus(typeId, 'withdrawn');
    }
    const id = await created('supplement');
    for (const typeId of [FEUD, RECORD, COMPLETE]) {
      await setStatus(typeId, 'validated');
      await validatedAt(typeId, VALIDATED_AFTER, 'withdrawn');
    }
    await secondVersion(RECORD, true);
    editDay();

    expect(await edit.update(id)).toStrictEqual(ok({ rowVersion: 2 }));

    expect(await typesOf(id)).toStrictEqual([
      planned(MEDIA_STORM, '2025-07-01', EDITED_ON),
      planned(FEUD, '2024-07-01', EDITED_ON),
      second(planned(RECORD, FIRST_GAME_ON, EDITED_ON)),
    ]);
  });

  it('[BKT-15] [CL-BKT-09] [CA-BKT-10] [BKT-20] reduces a copied request to the end of 2022-23: the prompt is produced again under its reference, the copy is out of date, and a type left with no day stays planned', async () => {
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    const request = await requestOf([STORM, period(FEUD, '2024-07-01')]);
    editDay();
    expect(await screenOf(request.id)).toMatchObject({ isCopiedTextStale: false });

    const reduced = await edit.reduce({ requestId: request.id, ...TO_2022_23 });

    expect(reduced).toStrictEqual(ok({ rowVersion: 2 }));
    expect(await typesOf(request.id)).toStrictEqual([
      planned(MEDIA_STORM, FIRST_GAME_ON, '2023-06-12'),
      out(planned(FEUD, '2024-07-01', CREATED_ON)),
    ]);
    const { prompt, ...screen } = await screenOf(request.id);
    expect({ ...screen, journal: await journalOf(request.id) }).toStrictEqual({
      outdated: [],
      isCopiedTextStale: true,
      reference: request.reference,
      producedAt: EDITED_AT,
      journal: ['backtest_request_reduced'],
    });
    expect([
      prompt.includes(`Request reference: ${request.reference}`),
      prompt.includes(asked(MEDIA_STORM, 'Media storm', '2023-06-12')),
      prompt.includes('Public feud'),
    ]).toStrictEqual([true, true, false]);
  });

  it('[BKT-15] [CL-BKT-09] [CL-BKT-07] takes types out, one no longer validated with them, refuses a reduction that leaves none or a season not offered, and an update leaves a type taken out of the prompt', async () => {
    for (const typeId of [MEDIA_STORM, FEUD, RECORD]) {
      await insertEventType(db, { id: typeId, name: typeId });
    }
    const request = await requestOf(
      [MEDIA_STORM, FEUD, RECORD].map((id) => period(id, '2024-07-01')),
    );
    const before = { row: await row(request.id), types: await typesOf(request.id) };
    editDay();
    const reduceBy = async (change: Partial<RequestReduction>) =>
      edit.reduce({ requestId: request.id, removedTypeIds: [], ...change });

    const refusals = [
      await reduceBy({ removedTypeIds: [MEDIA_STORM, FEUD, RECORD] }),
      await reduceBy({ season: '2022-23' }),
      await reduceBy({ season: '2021-22' }),
      await reduceBy({ season: '2026-27' }),
    ];
    const [noneLeft, notOffered] = [err('no_type_left'), err('season_not_offered')];
    expect(refusals).toStrictEqual([noneLeft, noneLeft, notOffered, notOffered]);
    expect({ row: await row(request.id), types: await typesOf(request.id) }).toStrictEqual(before);
    await setStatus(RECORD, 'withdrawn');

    expect(await reduceBy({ removedTypeIds: [FEUD] })).toStrictEqual(ok({ rowVersion: 2 }));

    const reducedTypes = await typesOf(request.id);
    expect(await edit.update(request.id, 2)).toStrictEqual(ok({ rowVersion: 3 }));
    expect({ reducedTypes, updatedTypes: await typesOf(request.id) }).toStrictEqual({
      reducedTypes: before.types.map((type) =>
        type.eventTypeId === MEDIA_STORM ? type : out(type),
      ),
      updatedTypes: [
        planned(MEDIA_STORM, '2024-07-01', EDITED_ON),
        out(planned(FEUD, '2024-07-01', EDITED_ON)),
      ],
    });
  });

  it('[CL-BKT-09] [CL-BKT-08] refuses an update that would leave no type to research and changes nothing', async () => {
    await insertEventType(db);
    const id = await created();
    await setStatus(MEDIA_STORM, 'withdrawn');
    const before = await row(id);
    editDay();

    expect(await edit.update(id)).toStrictEqual(err('no_type_left'));

    expect(await row(id)).toStrictEqual(before);
    expect(await typesOf(id)).toStrictEqual([planned(MEDIA_STORM, FIRST_GAME_ON, CREATED_ON)]);
  });

  it('[CL-BKT-09] offers the finished seasons of his career whose last game is stored and that end before the current period end', async () => {
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: FEUD });
    const request = await requestOf();
    const newcomer = await insertPlayer(db, { source: 'p02' });
    const other = await requestOf(
      [period(MEDIA_STORM, '2021-10-19', '2025-06-22'), period(FEUD, '2021-10-19')],
      newcomer.id,
    );
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.eventTypeId, FEUD));
    const seasonsOf = async (id: number) => {
      const options = await reductionOptions(db, id);
      return options.map(({ season, endOn }) => `${season} ${endOn}`);
    };

    expect(await seasonsOf(request.id)).toStrictEqual([
      '2022-23 2023-06-12',
      '2023-24 2024-06-17',
      '2024-25 2025-06-22',
      '2025-26 2026-06-19',
    ]);
    // His first NBA game unknown, every finished season ending before 2025-06-22.
    expect(await seasonsOf(other.id)).toStrictEqual([
      '2021-22 2022-06-16',
      '2022-23 2023-06-12',
      '2023-24 2024-06-17',
    ]);
    await insertImport(db, { request });
    expect(await seasonsOf(request.id)).toStrictEqual([]);
    expect(await seasonsOf(request.id + other.id)).toStrictEqual([]);
  });

  it('[BKT-14] [TEL-18] [CL-IHM-18] [DSN-10] [DSN-20] [DSN-21] cancels a request to do with an optional reason, trimmed, refused beyond events.maxDescriptionLength code points or with a quotation mark; then a new request can be created; a canceled or imported request is neither updated, reduced nor canceled, an edit sent at the version before its cancellation being refused for its status before its version', async () => {
    await insertEventType(db);
    const first = await created();
    const p02 = await insertPlayer(db, { source: 'p02' });
    const blank = await requestOf([STORM], p02.id);
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'events.maxDescriptionLength', value: MAX_REASON_LENGTH });
    editDay();

    // Refused one code point over the parameter or with a quotation mark, then saved.
    const cancellations = [
      await edit.cancel({ requestId: first, reason: `${LONGEST_REASON}x` }),
      await edit.cancel({ requestId: first, reason: 'Said "no".' }),
      await edit.cancel({ requestId: first, reason: ` ${LONGEST_REASON}\n` }),
      await edit.cancel({ requestId: blank.id, reason: ' \t ' }),
    ];

    expect(cancellations).toStrictEqual([
      invalid({ kind: 'too_long', length: MAX_REASON_LENGTH + 1, maxLength: MAX_REASON_LENGTH }),
      invalid({ kind: 'quotation_mark', character: '"' }),
      ok({ rowVersion: 2 }),
      ok({ rowVersion: 2 }),
    ]);
    expect(await row(blank.id)).toMatchObject(cancellation(null));
    const next = await db.transaction(async (tx) => createRequest(tx, player.id));
    const p03 = await insertPlayer(db, { source: 'p03' });
    const imported = await requestOf([STORM], p03.id);
    await insertImport(db, { request: imported });
    // Each at version 1. The status is judged before the version: the screen of the
    // canceled request still showing version 1, the owner learns that it is no longer to
    // do (issue #779).
    const allEdits = async (requestId: number) => [
      await edit.update(requestId),
      await edit.reduce({ requestId, ...BEFORE_CAREER }),
      await edit.cancel({ requestId }),
    ];
    const refusals = [...(await allEdits(first)), ...(await allEdits(imported.id))];
    expect({
      next,
      journal: await journalOf(first),
      refusals,
      outbox: await db.select().from(outboxFacts),
    }).toMatchObject({
      next: { ok: true, value: { created: true, reference: 'REQ-2026-0003' } },
      journal: ['backtest_request_created', 'backtest_request_canceled'],
      refusals: Array.from({ length: 6 }, () => err('request_not_to_do')),
      outbox: [],
    });
    expect(await row(first)).toMatchObject(cancellation(LONGEST_REASON));
  });

  it('[BKT-14] [CA-BKT-09] cancels the request to do of a player withdrawn with the reason "player withdrawn", leaves it to do when he is paused, and does nothing without one', async () => {
    await insertEventType(db);
    const id = await created();
    editDay();
    const paused = await db.transaction(async (tx) =>
      pause(tx, player.id, { expectedVersion: player.rowVersion }),
    );
    const whilePaused = await row(id);

    const withdrawn = await db.transaction(async (tx) => {
      const result = await withdraw(tx, player.id, { expectedVersion: player.rowVersion + 1 });
      await cancelRequestToDo(tx, player.id, 'player_withdrawn');
      return result;
    });

    expect({ paused, withdrawn, whilePaused }).toMatchObject({
      paused: ok(undefined),
      withdrawn: ok(undefined),
      whilePaused: { status: 'to_do', rowVersion: 1 },
    });
    expect(await row(id)).toMatchObject({
      status: 'canceled',
      canceledAt: new Date(EDITED_AT),
      cancellationReasonCode: 'player_withdrawn',
      cancellationReasonText: null,
      rowVersion: 2,
    });
    await db.transaction(async (tx) => cancelRequestToDo(tx, player.id, 'player_withdrawn'));
    expect([await row(id), await journalOf(id)]).toMatchObject([
      { rowVersion: 2 },
      ['backtest_request_created', 'backtest_request_canceled'],
    ]);
  });

  it('[CL-IHM-18] refuses an update, a reduction or a cancellation sent with an older row version and gives the request as it stands, before it judges a content that is wrong too; an unknown request is not found', async () => {
    await insertEventType(db);
    const request = await requestOf();
    editDay();
    expect(await edit.update(request.id)).toStrictEqual(ok({ rowVersion: 2 }));
    const stored = await row(request.id);
    // Each content is wrong too: no type left to research, a season not offered, and a
    // reason with a quotation mark.
    await setStatus(MEDIA_STORM, 'withdrawn');

    const stale = [
      await edit.update(request.id),
      await edit.reduce({ requestId: request.id, ...BEFORE_CAREER }),
      await edit.cancel({ requestId: request.id, reason: 'Said "no".' }),
    ];

    expect(stored).toMatchObject({ rowVersion: 2, status: 'to_do' });
    expect(stale).toStrictEqual(Array.from({ length: 3 }, () => err(changedElsewhere(stored))));
    expect(await row(request.id)).toStrictEqual(stored);
    const missing = await edit.cancel({ requestId: request.id + 1 });
    expect(missing).toStrictEqual(err('request_not_found'));
  });

  it('[CL-IHM-18] [BKT-14] locks the request before it reads its version, its status or the seasons a reduction offers, so that no import or other edit slips in', async () => {
    await insertEventType(db);
    const request = await requestOf();
    const stale = { requestId: request.id, expectedVersion: 2 };
    const statements: Statement[] = [];

    // Each stale edit sends its lock alone, so that any read before it would come first.
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await update(tx, stale);
      await reduce(tx, { ...stale, ...BEFORE_CAREER });
      await cancel(tx, stale);
      await cancelRequestToDo(tx, player.id, 'player_withdrawn');
    });

    const wheres = (list: readonly Statement[]) =>
      list.map(({ query, params }) => [query.slice(query.indexOf(' where ')), params]);
    const byId = [' where "backtest_requests"."id" = $1 for update', [request.id]];
    const byPlayer = [
      ' where ("backtest_requests"."player_id" = $1 and "backtest_requests"."status" = $2) for update',
      [player.id, 'to_do'],
    ];
    expect(wheres(statements.slice(0, 4))).toStrictEqual([byId, byId, byId, byPlayer]);
  });
});
