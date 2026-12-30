import { and, eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as schema from '@/lib/db';
import { fetchProgress } from '@/lib/games';
import { nextAvailableAt } from '@/lib/quotas';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { importSummary } from './summary-queries';

import type {
  ImportSummary,
  SummaryOffer,
  SummaryStatistics,
  SummaryType,
} from './summary-queries';
import type { Database } from '@/lib/db';
import type { FetchProgress } from '@/lib/games';
import type { TypePeriod } from '@/lib/testing';

// The progress of the statistics and the resumption of their source, the real ones unless a
// test gives the state it shows.
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, fetchProgress: vi.fn(original.fetchProgress) };
});
vi.mock(import('@/lib/quotas'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, nextAvailableAt: vi.fn(original.nextAvailableAt) };
});

// Friday 20 November 2026, 00:30 in Paris, still the 19th in UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 19, 23, 30));
const READ = { at: AT, timeZone: 'Europe/Paris' };
const PLAYER = leaguePlayerId('p01');
const FEUD = 'public-feud';
const INJURY = 'injury-return';
const STORM_TYPE = { id: MEDIA_STORM, name: 'Media storm' };
const FEUD_TYPE = { id: FEUD, name: 'Public feud' };
const STORM_PATH = `/types/${MEDIA_STORM}` as const;
const FEUD_PATH = `/types/${FEUD}` as const;
const FIRST_GAME_ON = '2023-10-24';
const NOTHING = {
  added: 0,
  addedWithWarning: 0,
  duplicatesNotAdded: 0,
  sourcesAttached: 0,
  ignored: 0,
  refused: 0,
  deletedByReplacement: 0,
};
// What a refused event keeps of what the result said.
const REFUSED = {
  eventTypeAsRead: FEUD,
  dateAsRead: '2025-02-30',
  reason: 'public_date_nonexistent',
} as const;
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

const november = (day: number) => new Date(Date.UTC(2026, 10, day, 9));
const planned = (...ids: readonly string[]): readonly TypePeriod[] =>
  ids.map((eventTypeId) => ({ eventTypeId, startOn: FIRST_GAME_ON, endOn: '2026-11-02' }));

describe('importSummary', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await schema.createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    vi.mocked(fetchProgress)
      .mockReset()
      .mockResolvedValue(err({ kind: 'not_configured' }));
    vi.mocked(nextAvailableAt).mockClear();
    await insertEventType(db);
    await insertEventType(db, FEUD_TYPE);
    // His first NBA game, from which his coverage counts.
    await insertPlayer(db, { overrides: { displayName: 'Tobin Ashgrove' } });
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(schema.playerIndicators).values({
      playerId: PLAYER,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: FIRST_GAME_ON,
      computedAt: new Date(AT),
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A request of the player made on 2 November, asking `ids` from his first game to that day. */
  const requestOf = async (...ids: readonly string[]) =>
    insertRequest(db, {
      playerId: PLAYER,
      types: planned(...ids),
      overrides: { createdAt: november(2) },
    });

  /** A refused event of an import, at `position` of its result. */
  const refusal = (importId: number, position: number) =>
    ({ importId, position, outcome: 'refused', ...REFUSED }) as const;

  /**
   * Three imports: the first of `request` covers the storm to June 2025, that of `other` the
   * storm since then, and the last one, of `request` again, the feud to June 2026.
   */
  async function threeImports() {
    const request = await requestOf(MEDIA_STORM, FEUD);
    const first = await insertImport(db, {
      request,
      covered: [{ eventTypeId: MEDIA_STORM, startOn: FIRST_GAME_ON, endOn: '2025-06-30' }],
      importedAt: november(3),
    });
    const other = await requestOf(MEDIA_STORM);
    const between = await insertImport(db, {
      request: other,
      covered: [{ eventTypeId: MEDIA_STORM, startOn: '2025-07-01', endOn: '2026-11-02' }],
      importedAt: november(5),
    });
    const last = await insertImport(db, {
      request,
      covered: [{ eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: '2026-06-30' }],
      importedAt: november(10),
    });
    await db
      .insert(schema.importEventOutcomes)
      .values([
        refusal(first.id, 1),
        { importId: between.id, outcome: 'added' },
        { importId: last.id, outcome: 'added' },
        { importId: last.id, outcome: 'added' },
        { importId: last.id, outcome: 'added_with_warning' },
        { importId: last.id, outcome: 'duplicate_not_added' },
        { importId: last.id, outcome: 'ignored', position: 5, reason: 'type_not_requested' },
        refusal(last.id, 6),
        refusal(last.id, 8),
      ]);
    return { request, other, first, between, last };
  }

  /** The summary of an import that exists. */
  async function summaryOf(requestId: number, importId: number): Promise<ImportSummary> {
    const summary = await importSummary(db, { requestId, importId }, READ);
    if (summary === null) {
      throw new Error('No summary.');
    }
    return summary;
  }

  /** An import that leaves the feud uncovered since July 2026, whose summary offers the supplement. */
  async function incompleteImport() {
    const request = await requestOf(MEDIA_STORM, FEUD);
    const saved = await insertImport(db, {
      request,
      covered: [
        ...planned(MEDIA_STORM),
        { eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: '2026-06-30' },
      ],
      importedAt: november(3),
    });
    return { requestId: request.id, importId: saved.id };
  }

  it('[IMP-35] [IMP-24] [CL-BKT-07] [IHM-17] gives this import alone: its tally, an event added with a warning counted once, its periods, its supplement and its refusals', async () => {
    const { request, last } = await threeImports();

    const summary = await importSummary(db, { requestId: request.id, importId: last.id }, READ);

    expect(summary).toStrictEqual<ImportSummary>({
      importId: last.id,
      sequenceNumber: last.sequenceNumber,
      player: { id: PLAYER, displayName: 'Tobin Ashgrove', path: `/players/${PLAYER}` },
      tally: {
        ...NOTHING,
        added: 3,
        addedWithWarning: 1,
        duplicatesNotAdded: 1,
        ignored: 1,
        refused: 2,
      },
      types: [
        // The storm, which the two imports before it covered.
        { eventTypeId: MEDIA_STORM, name: 'Media storm', path: STORM_PATH, covered: null },
        {
          eventTypeId: FEUD,
          name: 'Public feud',
          path: FEUD_PATH,
          covered: { startOn: FIRST_GAME_ON, endOn: '2026-06-30' },
        },
      ],
      supplement: {
        types: [
          { eventType: STORM_TYPE, firstUncoveredOn: '2026-11-03', path: STORM_PATH },
          { eventType: FEUD_TYPE, firstUncoveredOn: '2026-07-01', path: FEUD_PATH },
        ],
        offer: { action: 'create' },
      },
      remainingRefusals: [
        { position: 6, ...REFUSED },
        { position: 8, ...REFUSED },
      ],
      statistics: { kind: 'not_configured' },
      isRecalculating: false,
      day: '2026-11-20',
    });
  });

  it('[IMP-35] [CL-IMP-24] gives an earlier import its own tally and periods, without the refusals that a later import of its request replaced nor the supplement of another import', async () => {
    const { request, first } = await threeImports();

    const summary = await summaryOf(request.id, first.id);

    expect(summary).toMatchObject({
      tally: { ...NOTHING, refused: 1 },
      supplement: null,
      remainingRefusals: [],
    });
    expect(summary.types).toStrictEqual<SummaryType[]>([
      {
        eventTypeId: MEDIA_STORM,
        name: 'Media storm',
        path: STORM_PATH,
        covered: { startOn: FIRST_GAME_ON, endOn: '2025-06-30' },
      },
      { eventTypeId: FEUD, name: 'Public feud', path: FEUD_PATH, covered: null },
    ]);
  });

  it('[IMP-24] [CL-IMP-24] keeps the refusals of an import that a later import of another request follows', async () => {
    const { requestId, importId } = await incompleteImport();
    await db.insert(schema.importEventOutcomes).values(refusal(importId, 4));
    await insertImport(db, { request: await requestOf(MEDIA_STORM), covered: [] });

    await expect(summaryOf(requestId, importId)).resolves.toMatchObject({
      remainingRefusals: [{ position: 4, ...REFUSED }],
    });
  });

  it('[IMP-35] gives null for an unknown import, for an unknown request and for an import of another request of the player', async () => {
    const { request, other, last } = await threeImports();
    const targets = [
      { requestId: request.id, importId: last.id + 1 },
      { requestId: other.id + 1, importId: last.id },
      { requestId: other.id, importId: last.id },
    ];

    for (const target of targets) {
      await expect(importSummary(db, target, READ)).resolves.toBeNull();
    }
  });

  it('[IMP-35] leaves out a type taken out of the prompt and a requested type withdrawn since', async () => {
    await insertEventType(db, { id: INJURY, name: 'Injury return' });
    const request = await requestOf(MEDIA_STORM, FEUD, INJURY);
    const saved = await insertImport(db, { request, covered: planned(MEDIA_STORM, FEUD, INJURY) });
    await db
      .update(schema.backtestRequestTypes)
      .set({ isRequested: false })
      .where(
        and(
          eq(schema.backtestRequestTypes.backtestRequestId, request.id),
          eq(schema.backtestRequestTypes.eventTypeId, FEUD),
        ),
      );
    await db
      .update(schema.eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare.' })
      .where(eq(schema.eventTypes.id, INJURY));

    const { types } = await summaryOf(request.id, saved.id);

    expect(types.map((type) => type.eventTypeId)).toStrictEqual([MEDIA_STORM]);
  });

  it('[IMP-35] [BKT-06] offers no supplement for a complete import, though one is proposed for a type it never asked', async () => {
    const request = await requestOf(MEDIA_STORM);
    const saved = await insertImport(db, { request, covered: planned(MEDIA_STORM) });

    await expect(summaryOf(request.id, saved.id)).resolves.toMatchObject({ supplement: null });
  });

  it.each([
    ['wait for', 'wait', [MEDIA_STORM, FEUD]],
    ['update', 'update', [MEDIA_STORM]],
  ] as const)(
    '[IMP-35] [BKT-07] [CL-BKT-26] offers to %s the request to do, with its reference and its address',
    async (_name, action, ids) => {
      const target = await incompleteImport();
      const toDo = await requestOf(...ids);
      // The feud, validated after the request to do, joins it by an update when it lacks it.
      await db.insert(schema.eventTypeStatusChanges).values({
        eventTypeId: FEUD,
        changedAt: november(12),
        fromStatus: 'proposed',
        toStatus: 'validated',
      });

      const { supplement } = await summaryOf(target.requestId, target.importId);

      expect(supplement?.offer).toStrictEqual<SummaryOffer>({
        action,
        reference: toDo.reference,
        path: `/backtests/${String(toDo.id)}`,
      });
    },
  );

  it('[IHM-30] says that a calculation runs as soon as one requested type is touched, and not for another type of another player', async () => {
    const { requestId, importId } = await incompleteImport();
    const other = await insertPlayer(db, { source: 'p02' });
    const recalculate = async (eventTypeId: string) =>
      db.insert(schema.recalculationJobs).values({
        scope: 'import',
        cause: 'new_cases',
        playerIds: [other.id],
        eventTypeIds: [eventTypeId],
      });

    await recalculate(INJURY);
    await expect(summaryOf(requestId, importId)).resolves.toMatchObject({ isRecalculating: false });

    await recalculate(FEUD);
    await expect(summaryOf(requestId, importId)).resolves.toMatchObject({ isRecalculating: true });
  });

  const COUNTS = {
    seasonsRead: 9,
    seasonsTotal: 14,
    estimatedEndAt: toEpochMs(Date.UTC(2026, 10, 28)),
  };
  const HALFWAY: FetchProgress = { ...COUNTS, isFinished: false };
  const IN_PROGRESS = { kind: 'in_progress', ...COUNTS, resumesAt: null } as const;

  /** The statistics of a summary read while the fetch is at `progress`. */
  async function statisticsAt(progress: FetchProgress): Promise<SummaryStatistics> {
    const { requestId, importId } = await incompleteImport();
    vi.mocked(fetchProgress).mockResolvedValue(ok(progress));
    const { statistics } = await summaryOf(requestId, importId);
    expect(fetchProgress).toHaveBeenCalledExactlyOnceWith(db, PLAYER);
    return statistics;
  }

  it.each([
    [
      'no season known, though nothing is left to read',
      { seasonsRead: 0, seasonsTotal: 0, isFinished: true, estimatedEndAt: null },
      { kind: 'no_season_known' },
    ],
    [
      'finished',
      { seasonsRead: 14, seasonsTotal: 14, isFinished: true, estimatedEndAt: null },
      { kind: 'finished', seasonsTotal: 14 },
    ],
  ] as const)('[IHM-30] [STA-41] says of the statistics: %s', async (_name, progress, expected) => {
    await expect(statisticsAt(progress)).resolves.toStrictEqual(expected);
  });

  it.each([
    ['the instant of the reset of a quota', toEpochMs(Date.UTC(2026, 10, 21))],
    ['no resumption when no reset is known', null],
  ])(
    '[IHM-30] [STA-41] [CL-STA-15] gives the seasons read, the estimated end and %s',
    async (_name, resumesAt) => {
      vi.mocked(nextAvailableAt).mockResolvedValueOnce(resumesAt);

      await expect(statisticsAt(HALFWAY)).resolves.toStrictEqual({ ...IN_PROGRESS, resumesAt });
    },
  );

  it('[IHM-30] [STA-41] gives no resumption while nothing holds the source back, on a clock that moves at each reading', async () => {
    let current = AT;
    const moving = {
      now: () => {
        current = toEpochMs(current + 1);
        return current;
      },
    };
    onTestFinished(installFakeClock(moving));

    await expect(statisticsAt(HALFWAY)).resolves.toStrictEqual(IN_PROGRESS);

    // The real answer: the instant of the reading, later than that of the summary.
    const [answer] = vi.mocked(nextAvailableAt).mock.results;
    await expect(answer?.value).resolves.toBeGreaterThan(AT);
  });

  /** Every row of every table, by table. */
  async function everyRow(): Promise<Readonly<Record<string, unknown>>> {
    const read = [];
    for (const table of TABLES) {
      read.push([getTableName(table), await db.select().from(table)] as const);
    }
    return Object.fromEntries(read);
  }

  it('[IMP-35] writes nothing', async () => {
    const { request, last } = await threeImports();
    const before = await everyRow();
    expect(before['imports']).toHaveLength(3);

    await summaryOf(request.id, last.id);

    await expect(everyRow()).resolves.toStrictEqual(before);
  });
});
