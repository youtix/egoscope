import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestCoveragePeriods,
  createTestDatabase,
  eventTypes,
  imports,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { coverage } from './coverage';
import { inheritCoverage } from './coverage-inheritance';

import type { CoverageInheritance } from './coverage-inheritance';
import type { Database, Transaction } from '@/lib/db';
import type { RequestRow } from '@/lib/testing';

const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const MERGED_AT = toEpochMs(Date.UTC(2026, 10, 25, 10, 0));
const FEUD = 'public-feud';
const SLUMP = 'scoring-slump';
const PRESS_FEUD = 'press-feud';
const FIRST_GAME_ON = '2019-10-23';
const SEASONS = ['2023-10-24', '2025-06-30'] as const;
// The merge of the public feud into the media storm, at its first version (TAX-27).
const MERGE = {
  kind: 'merge',
  survivorTypeId: MEDIA_STORM,
  absorbedTypeIds: [FEUD],
  survivorVersionBeforeMerge: 1,
} as const;
// The split of the media storm into the public feud and the press feud (TAX-29).
const SPLIT = {
  kind: 'split',
  originalTypeId: MEDIA_STORM,
  resultingTypeIds: [FEUD, PRESS_FEUD],
} as const;

/** A statement that the database received, its text and its parameters kept apart. */
type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `tx`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(tx: Transaction, statements: Statement[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

describe(
  'the coverage carried over a merge or a split',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let player = '';
    let other = '';
    let sequence = 0;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(IMPORTED_AT));
      await insertEventType(db);
      await insertEventType(db, { id: FEUD, name: 'Public feud' });
      ({ id: player } = await insertPlayer(db, { source: 'p01' }));
      ({ id: other } = await insertPlayer(db, { source: 'p02' }));
      sequence = 0;
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** Writes the import row that a save writes for `request`. */
    async function saveImport(request: RequestRow): Promise<number> {
      sequence += 1;
      const [row] = await db
        .insert(imports)
        .values({
          sequenceNumber: sequence,
          backtestRequestId: request.id,
          playerId: request.playerId,
          importedAt: new Date(IMPORTED_AT),
          mode: 'first_import',
        })
        .returning({ id: imports.id });
      return row?.id ?? 0;
    }

    /** The stored periods of `typeId`, as tuples in the order they were written. */
    async function storedPeriods(typeId: string) {
      const rows = await db
        .select()
        .from(backtestCoveragePeriods)
        .where(eq(backtestCoveragePeriods.eventTypeId, typeId))
        .orderBy(asc(backtestCoveragePeriods.id));
      return rows.map((row) => [
        row.playerId,
        row.startOn,
        row.endOn,
        row.sheetVersionNumber,
        row.origin,
        row.importId,
        row.recordedAt.getTime(),
      ]);
    }

    /** Writes a period of `typeId`, from an import of `request`, under version 1 unless given. */
    async function covered(
      request: RequestRow,
      typeId: string,
      [startOn, endOn, version = 1]: readonly [string, string, number?],
    ): Promise<number> {
      const importId = await saveImport(request);
      await db.insert(backtestCoveragePeriods).values({
        playerId: request.playerId,
        eventTypeId: typeId,
        startOn,
        endOn,
        sheetVersionNumber: version,
        origin: 'import',
        importId,
        recordedAt: new Date(IMPORTED_AT),
      });
      return importId;
    }

    /** Per listed type: whether it is included, only under an earlier version, its first uncovered day. */
    async function situations(playerId: string) {
      const entries = await coverage(db, playerId);
      return Object.fromEntries(
        entries.map((entry) => [
          entry.eventTypeId,
          [entry.isIncluded, entry.isCoveredUnderEarlierVersion, entry.firstUncoveredOn],
        ]),
      );
    }

    /** Records a merge or a split as its screen does, in a transaction of its own. */
    async function inherit(inheritance: CoverageInheritance) {
      await db.transaction(async (tx) => inheritCoverage(tx, inheritance));
    }

    /** Records a merge or a split at `MERGED_AT`. */
    async function inheritAtMergeTime(inheritance: CoverageInheritance) {
      const restore = installFakeClock(fixedClock(MERGED_AT));
      await inherit(inheritance);
      restore();
    }

    /** Marks the first version of `typeId`, born of a split, as broadening (CL-BKT-06). */
    async function broadenAtBirth(typeId: string) {
      await db
        .update(typeSheetVersions)
        .set({ isBroadening: true })
        .where(eq(typeSheetVersions.eventTypeId, typeId));
    }

    /** Gives `typeId` a later version of its sheet, broadening or not (TAX-20, TAX-24). */
    async function addVersion(typeId: string, versionNumber: number, isBroadening: boolean) {
      await db.insert(typeSheetVersions).values({
        eventTypeId: typeId,
        versionNumber,
        kind: 'substantive_change',
        substantiveScope: isBroadening ? 'broadens' : 'narrows',
        isBroadening,
        content: { name: typeId },
      });
      await db
        .update(eventTypes)
        .set({ currentVersionNumber: versionNumber })
        .where(eq(eventTypes.id, typeId));
    }

    /** Withdraws the public feud as merged into the media storm (TAX-27). */
    async function withdrawMergedFeud() {
      await db
        .update(eventTypes)
        .set({
          status: 'withdrawn',
          withdrawalReasonKind: 'merged_into',
          mergedIntoTypeId: MEDIA_STORM,
        })
        .where(eq(eventTypes.id, FEUD));
    }

    /** Stores the player's first NBA game, on `FIRST_GAME_ON` (STA-47). */
    async function knowFirstGame(playerId: string) {
      const games = await insertLeagueSeason(db, '2024-25');
      const [gameId = 0] = games.values();
      await db.insert(playerIndicators).values({
        playerId,
        indicatorSeason: '2024-25',
        gamesPlayedThisSeason: 0,
        firstNbaGameId: gameId,
        firstNbaGameOn: FIRST_GAME_ON,
        computedAt: new Date(IMPORTED_AT),
      });
    }

    describe('every period counting', () => {
      it('[CL-BKT-06] gives the survivor of a merge the days covered for every merged type, under its version before the merge', async () => {
        await insertEventType(db, { id: SLUMP, name: 'Scoring slump' });
        await addVersion(MEDIA_STORM, 2, false);
        await addVersion(MEDIA_STORM, 3, false);
        const request = await insertRequest(db, { playerId: player });
        // Neither version 1 nor the rows' own version 2: the one given before the merge.
        await covered(request, MEDIA_STORM, ['2023-10-24', '2024-10-31', 2]);
        await covered(request, FEUD, ['2025-03-01', '2025-04-30']);
        await covered(request, FEUD, ['2024-07-01', '2024-12-31']);
        await covered(request, FEUD, ['2023-01-01', '2024-03-31']);
        await covered(request, FEUD, ['2023-02-01', '2023-03-01']);
        await covered(request, FEUD, ['2024-03-31', '2024-05-31']);
        await covered(request, SLUMP, ['2020-01-01', '2026-06-30']);
        await covered(await insertRequest(db, { playerId: other }), MEDIA_STORM, SEASONS);
        const restore = installFakeClock(fixedClock(MERGED_AT));

        await inherit({ ...MERGE, survivorVersionBeforeMerge: 3 });

        restore();
        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2023-10-24', '2024-05-31', 3, 'merge', null, MERGED_AT],
          [player, '2024-07-01', '2024-10-31', 3, 'merge', null, MERGED_AT],
        ]);
        await expect(storedPeriods(FEUD)).resolves.toHaveLength(5);
        await expect(storedPeriods(SLUMP)).resolves.toHaveLength(1);
      });

      it('[CL-BKT-06] [TAX-27] keeps for a merge of three types the days that each covered, down to a single day', async () => {
        await insertEventType(db, { id: SLUMP, name: 'Scoring slump' });
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2024-01-01', '2024-12-31']);
        await covered(request, FEUD, ['2024-03-01', '2024-12-31']);
        await covered(request, SLUMP, ['2024-01-01', '2024-03-01']);

        await inherit({ ...MERGE, absorbedTypeIds: [FEUD, SLUMP] });

        // Without the scoring slump, the days would run to 2024-12-31.
        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2024-03-01', '2024-03-01', 1, 'merge', null, IMPORTED_AT],
        ]);
      });

      it('[CL-BKT-06] [CL-BKT-05] stops the inherited days counting when the merge broadened the survivor', async () => {
        await knowFirstGame(player);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, [FIRST_GAME_ON, '2025-06-30']);
        await covered(request, FEUD, [FIRST_GAME_ON, '2025-06-30']);
        await inherit(MERGE);
        await db.insert(typeSheetVersions).values({
          eventTypeId: MEDIA_STORM,
          versionNumber: 2,
          kind: 'merge',
          mergeCoversUnion: true,
          isBroadening: true,
          content: { name: MEDIA_STORM },
        });
        await db
          .update(eventTypes)
          .set({
            status: 'withdrawn',
            withdrawalReasonKind: 'merged_into',
            mergedIntoTypeId: MEDIA_STORM,
          })
          .where(eq(eventTypes.id, FEUD));

        await expect(situations(player)).resolves.toStrictEqual({
          [MEDIA_STORM]: [true, true, FIRST_GAME_ON],
        });
      });

      it('[CL-BKT-06] gives each type born of a split the periods of the split type under version 0', async () => {
        await insertEventType(db, { id: SLUMP, name: 'Scoring slump' });
        await insertEventType(db, { id: PRESS_FEUD, name: 'Press feud' });
        await addVersion(MEDIA_STORM, 2, false);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2023-10-24', '2024-06-30']);
        await covered(request, MEDIA_STORM, ['2024-07-01', '2025-06-30', 2]);
        await covered(request, SLUMP, ['2020-01-01', '2026-06-30']);

        await inherit(SPLIT);

        const inherited = [
          [player, '2023-10-24', '2024-06-30', 0, 'split', null, IMPORTED_AT],
          [player, '2024-07-01', '2025-06-30', 0, 'split', null, IMPORTED_AT],
        ];
        await expect(storedPeriods(FEUD)).resolves.toStrictEqual(inherited);
        await expect(storedPeriods(PRESS_FEUD)).resolves.toStrictEqual(inherited);
        await expect(storedPeriods(MEDIA_STORM)).resolves.toHaveLength(2);
        await expect(storedPeriods(SLUMP)).resolves.toHaveLength(1);
      });

      it('[CL-BKT-06] counts the periods a split type inherited before its broadening version 1 only', async () => {
        await insertEventType(db, { id: PRESS_FEUD, name: 'Press feud' });
        await broadenAtBirth(PRESS_FEUD);
        await covered(await insertRequest(db, { playerId: player }), MEDIA_STORM, SEASONS);
        await inherit(SPLIT);

        await db
          .update(eventTypes)
          .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
          .where(eq(eventTypes.id, MEDIA_STORM));

        await expect(situations(player)).resolves.toStrictEqual({
          [FEUD]: [true, false, '2025-07-01'],
          [PRESS_FEUD]: [true, true, null],
        });
      });

      it('[CL-BKT-06] gives the survivor every day that both merged types covered, period by period', async () => {
        await addVersion(FEUD, 2, true);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, SEASONS);
        await covered(request, FEUD, ['2023-10-24', '2024-06-30', 2]);
        await covered(request, FEUD, ['2024-07-01', '2025-06-30', 2]);

        await inheritAtMergeTime(MERGE);

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2023-10-24', '2024-06-30', 1, 'merge', null, MERGED_AT],
          [player, '2024-07-01', '2025-06-30', 1, 'merge', null, MERGED_AT],
        ]);
      });
    });

    describe('the days that had stopped counting', () => {
      it('[CL-BKT-06] reads the stored periods of the merged types only', async () => {
        await insertEventType(db, { id: SLUMP, name: 'Scoring slump' });
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2020-01-01', '2026-06-30']);
        await covered(request, FEUD, ['2020-01-01', '2026-06-30']);
        await covered(request, SLUMP, ['2020-01-01', '2026-06-30']);
        await covered(await insertRequest(db, { playerId: other }), SLUMP, [
          '2020-01-01',
          '2026-06-30',
        ]);
        const statements: Statement[] = [];
        const restore = installFakeClock(fixedClock(MERGED_AT));

        await db.transaction(async (tx) => {
          recordStatements(tx, statements);
          await inheritCoverage(tx, MERGE);
        });

        restore();
        const reads = statements.filter(
          ({ query }) =>
            query.startsWith('select') && query.includes('from "backtest_coverage_periods"'),
        );
        expect(reads).toHaveLength(1);
        expect(reads[0]?.params).toStrictEqual([MEDIA_STORM, FEUD]);
        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2020-01-01', '2026-06-30', 1, 'import', expect.any(Number), IMPORTED_AT],
          [player, '2020-01-01', '2026-06-30', 1, 'merge', null, MERGED_AT],
        ]);
        await expect(storedPeriods(SLUMP)).resolves.toStrictEqual([
          [player, '2020-01-01', '2026-06-30', 1, 'import', expect.any(Number), IMPORTED_AT],
          [other, '2020-01-01', '2026-06-30', 1, 'import', expect.any(Number), IMPORTED_AT],
        ]);
      });

      it('[CL-BKT-06] [CL-BKT-05] carries over no day of an absorbed type recorded before its latest broadening', async () => {
        await addVersion(FEUD, 2, true);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, SEASONS);
        const older = await covered(request, FEUD, ['2023-10-24', '2024-06-30']);
        const newer = await covered(request, FEUD, ['2024-07-01', '2025-06-30', 2]);

        await inheritAtMergeTime(MERGE);

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2024-07-01', '2025-06-30', 1, 'merge', null, MERGED_AT],
        ]);
        await expect(storedPeriods(FEUD)).resolves.toStrictEqual([
          [player, '2023-10-24', '2024-06-30', 1, 'import', older, IMPORTED_AT],
          [player, '2024-07-01', '2025-06-30', 2, 'import', newer, IMPORTED_AT],
        ]);
      });

      it('[CL-BKT-06] [BKT-10] keeps the survivor stale period as it was, the type still included under an earlier version', async () => {
        await knowFirstGame(player);
        await addVersion(MEDIA_STORM, 2, true);
        const request = await insertRequest(db, { playerId: player });
        const stale = await covered(request, MEDIA_STORM, [FIRST_GAME_ON, '2025-06-30']);
        await covered(request, FEUD, [FIRST_GAME_ON, '2025-06-30']);
        await expect(situations(player)).resolves.toStrictEqual({
          [MEDIA_STORM]: [true, true, FIRST_GAME_ON],
          [FEUD]: [true, false, '2025-07-01'],
        });

        await inheritAtMergeTime({ ...MERGE, survivorVersionBeforeMerge: 2 });
        await withdrawMergedFeud();

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, FIRST_GAME_ON, '2025-06-30', 1, 'import', stale, IMPORTED_AT],
        ]);
        await expect(situations(player)).resolves.toStrictEqual({
          [MEDIA_STORM]: [true, true, FIRST_GAME_ON],
        });
      });

      it('[CL-BKT-06] replaces the survivor counting period and keeps its stale one beside it', async () => {
        await addVersion(MEDIA_STORM, 2, true);
        const request = await insertRequest(db, { playerId: player });
        const stale = await covered(request, MEDIA_STORM, ['2023-10-24', '2024-06-30']);
        await covered(request, MEDIA_STORM, ['2024-07-01', '2025-06-30', 2]);
        await covered(request, FEUD, SEASONS);

        await inheritAtMergeTime({ ...MERGE, survivorVersionBeforeMerge: 2 });

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2023-10-24', '2024-06-30', 1, 'import', stale, IMPORTED_AT],
          [player, '2024-07-01', '2025-06-30', 2, 'merge', null, MERGED_AT],
        ]);
      });

      it('[CL-BKT-06] [CL-BKT-05] gives each type born of a split only the periods that count for the split type', async () => {
        await insertEventType(db, { id: PRESS_FEUD, name: 'Press feud' });
        await addVersion(MEDIA_STORM, 2, true);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2023-10-24', '2024-06-30']);
        await covered(request, MEDIA_STORM, ['2024-07-01', '2025-06-30', 2]);

        await inherit(SPLIT);

        const inherited = [[player, '2024-07-01', '2025-06-30', 0, 'split', null, IMPORTED_AT]];
        await expect(storedPeriods(FEUD)).resolves.toStrictEqual(inherited);
        await expect(storedPeriods(PRESS_FEUD)).resolves.toStrictEqual(inherited);
        await expect(storedPeriods(MEDIA_STORM)).resolves.toHaveLength(2);
      });

      it('[CL-BKT-06] [CL-BKT-05] keeps a single day, the period of the latest broadening version counting and the older one not', async () => {
        await addVersion(FEUD, 2, true);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2024-03-01', '2024-06-30']);
        await covered(request, FEUD, ['2024-01-01', '2024-03-01', 2]);
        await covered(request, FEUD, ['2024-03-02', '2024-12-31']);

        await inherit(MERGE);

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2024-03-01', '2024-03-01', 1, 'merge', null, IMPORTED_AT],
        ]);
      });

      it('[CL-BKT-06] judges the survivor by its versions up to the one before the merge, its merge version already written', async () => {
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2024-01-01', '2024-12-31']);
        await covered(request, FEUD, ['2024-03-01', '2024-12-31']);
        await db.insert(typeSheetVersions).values({
          eventTypeId: MEDIA_STORM,
          versionNumber: 2,
          kind: 'merge',
          mergeCoversUnion: true,
          isBroadening: true,
          content: { name: MEDIA_STORM },
        });

        await inherit(MERGE);

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([
          [player, '2024-03-01', '2024-12-31', 1, 'merge', null, IMPORTED_AT],
        ]);
      });

      it('[CL-BKT-06] loses the survivor counting days outside the intersection, its coverage no longer including the type', async () => {
        await knowFirstGame(player);
        const request = await insertRequest(db, { playerId: player });
        await covered(request, MEDIA_STORM, ['2023-10-24', '2024-06-30']);
        await covered(request, FEUD, ['2024-07-01', '2025-06-30']);

        await inherit(MERGE);
        await withdrawMergedFeud();

        await expect(storedPeriods(MEDIA_STORM)).resolves.toStrictEqual([]);
        await expect(situations(player)).resolves.toStrictEqual({
          [MEDIA_STORM]: [false, false, FIRST_GAME_ON],
        });
      });
    });
  },
);
