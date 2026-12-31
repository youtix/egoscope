import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetUpdates,
  createTestDatabase,
  games,
  outboxFacts,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetUpdate,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { freezeReplacedGame, freezeStartedGame } from './update-freeze';

import type { AlertSheetRow } from './types';
import type { Database } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th, then on the 13th.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR_MS = 3_600_000;
// 00:00 US Eastern time on 10 November 2026, the deemed start of a game of that day.
const DEEMED_START = Date.UTC(2026, 10, 10, 5, 0);
// An instant at which a sheet was frozen before the call.
const FROZEN_BEFORE = new Date(Date.UTC(2026, 10, 9, 12, 0));

describe('the freeze of the caveats of a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let sheet: AlertSheetRow;
  let gameId: number;
  let start: number;
  let laterGameId: number;
  let laterStart: number;

  type Reason = Parameters<typeof freezeReplacedGame>[1]['reason'];

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    await insertLeagueSeason(db, '2026-27');
    ({ gameId, scheduledStartAt: start } = await teamOneGameOn(db, '2026-11-10'));
    ({ gameId: laterGameId, scheduledStartAt: laterStart } = await teamOneGameOn(db, '2026-11-13'));
    ({ id: playerId } = await insertPlayer(db));
    sheet = await insertAlertSheet(db, { playerId });
    await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind: 'late_sheet' } });
    await insertSheetUpdate(db, { alertSheetId: sheet.id });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the current expected game of the sheet `sheetId`, the game of the 10th unless said otherwise. */
  const expectGame = async (sheetId = sheet.id, expected = gameId) =>
    insertExpectedGame(db, { alertSheetId: sheetId, gameId: expected });

  /** Writes a game of the sheet that another replaced, at the start of the game of the 10th. */
  const supersededGame = async () =>
    insertExpectedGame(db, {
      alertSheetId: sheet.id,
      gameId,
      overrides: {
        state: 'superseded',
        supersededAt: new Date(AT),
        supersessionReason: 'canceled',
      },
    });

  const moveGame = async (moved: number, scheduledStartAt: number) =>
    db
      .update(games)
      .set({ scheduledStartAt: new Date(scheduledStartAt) })
      .where(eq(games.id, moved));

  const moveEntry = async (entryId: number, scheduledStartAt: number) =>
    db
      .update(alertSheetExpectedGames)
      .set({ scheduledStartAt: new Date(scheduledStartAt), isStartTimeTbd: false })
      .where(eq(alertSheetExpectedGames.id, entryId));

  async function sheetOf(sheetId: number) {
    const [row] = await db.select().from(alertSheets).where(eq(alertSheets.id, sheetId));
    return row;
  }

  /** Everything that a freeze must leave as it is: every other sheet, the caveats, the journal and the facts. */
  async function untouchedBy(sheetId: number) {
    const sheets = await db.select().from(alertSheets).orderBy(asc(alertSheets.id));
    return {
      sheets: sheets.filter((row) => row.id !== sheetId),
      caveats: await db.select().from(alertSheetCaveats).orderBy(asc(alertSheetCaveats.id)),
      updates: await db.select().from(alertSheetUpdates).orderBy(asc(alertSheetUpdates.id)),
      facts: await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id)),
    };
  }

  /** What a call leaves of the row of `frozen`: the row it returns, which is the stored one. */
  async function frozenBy(
    frozen: AlertSheetRow,
    call: (
      closure: Parameters<typeof freezeStartedGame>[0],
    ) => ReturnType<typeof freezeStartedGame>,
    at: number,
  ): Promise<AlertSheetRow> {
    const before = await untouchedBy(frozen.id);
    const returned = await db.transaction(async (tx) =>
      call({ tx, sheet: frozen, at: new Date(at) }),
    );
    expect(await untouchedBy(frozen.id)).toStrictEqual(before);
    expect(await sheetOf(frozen.id)).toStrictEqual(returned);
    return returned;
  }

  const ofStartedGame = async (at: number, frozen = sheet) =>
    frozenBy(frozen, freezeStartedGame, at);

  const ofReplacedGame = async (at: number, reason: Reason, frozen = sheet) =>
    frozenBy(frozen, async (closure) => freezeReplacedGame(closure, { gameId, reason }), at);

  /** The sheet with its caveats frozen at `instant`. */
  const frozenAt = (instant: number, row = sheet): AlertSheetRow => ({
    ...row,
    caveatsFrozenAt: new Date(instant),
  });

  /** Another open sheet of the player, whose game of the 10th is expected. */
  async function otherSheet(): Promise<AlertSheetRow> {
    const other = await insertAlertSheet(db, { playerId });
    await expectGame(other.id);
    return other;
  }

  describe('of a started game', () => {
    it('[CL-ALE-07] writes nothing one millisecond before the start', async () => {
      await otherSheet();
      await expectGame();
      expect(await ofStartedGame(start - 1)).toStrictEqual(sheet);
    });

    it.each([
      ['at the start', 0],
      ['an hour after the start', HOUR_MS],
    ])('[CL-ALE-07] writes the start itself %s', async (_when, after) => {
      await otherSheet();
      await supersededGame();
      await expectGame(sheet.id, laterGameId);
      expect(await ofStartedGame(laterStart + after)).toStrictEqual(frozenAt(laterStart));
    });

    it('[CL-ALE-07] writes nothing for a sheet with no known game, whatever game it replaced or another sheet expects', async () => {
      await otherSheet();
      await supersededGame();
      await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: null });
      expect(await ofStartedGame(start + HOUR_MS)).toStrictEqual(sheet);
    });

    it('[CL-ALE-07] leaves a frozen sheet as it is when its game now starts at another time', async () => {
      await db
        .update(alertSheets)
        .set({ caveatsFrozenAt: FROZEN_BEFORE })
        .where(eq(alertSheets.id, sheet.id));
      const frozen = frozenAt(FROZEN_BEFORE.getTime());
      await expectGame();
      expect(await ofStartedGame(start + HOUR_MS, frozen)).toStrictEqual(frozen);
    });

    it('[CL-ALE-07] [CL-ALE-20] takes the new start of an entry moved in place before the old one', async () => {
      const earlier = start - 2 * HOUR_MS;
      const entry = await expectGame();
      await moveGame(gameId, earlier);
      await moveEntry(entry.id, earlier);
      expect(await ofStartedGame(start - HOUR_MS)).toStrictEqual(frozenAt(earlier));
    });

    it('[CL-ALE-07] takes the start from the current entry, not from the row of the game', async () => {
      await expectGame();
      await moveGame(gameId, start + 3 * HOUR_MS);
      expect(await ofStartedGame(start + HOUR_MS)).toStrictEqual(frozenAt(start));
    });

    it('[CL-ALE-07] [CL-STA-14] freezes a game whose time is to be determined at 00:00 US Eastern of its day, and keeps the freeze once a time is published', async () => {
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(DEEMED_START), isStartTimeTbd: true })
        .where(eq(games.id, gameId));
      const entry = await expectGame();
      expect(await ofStartedGame(DEEMED_START - 1)).toStrictEqual(sheet);
      const frozen = await ofStartedGame(DEEMED_START);
      expect(frozen).toStrictEqual(frozenAt(DEEMED_START));
      await moveGame(gameId, start);
      await moveEntry(entry.id, start);
      expect(await ofStartedGame(start + HOUR_MS, frozen)).toStrictEqual(frozen);
    });
  });

  describe('before a game gives way', () => {
    it.each(['player_did_not_play', 'reference_date_moved'] as const)(
      '[CL-ALE-07] writes the start of a game that has started, given way with %s',
      async (reason) => {
        await otherSheet();
        await expectGame();
        expect(await ofReplacedGame(start, reason)).toStrictEqual(frozenAt(start));
      },
    );

    it.each(['postponed', 'brought_forward', 'canceled'] as const)(
      '[CL-ALE-07] writes nothing for a started game given way with %s',
      async (reason) => {
        await expectGame();
        expect(await ofReplacedGame(start + HOUR_MS, reason)).toStrictEqual(sheet);
      },
    );

    it.each(['player_did_not_play', 'reference_date_moved'] as const)(
      '[CL-ALE-07] writes nothing for a game still ahead, given way with %s',
      async (reason) => {
        await expectGame();
        expect(await ofReplacedGame(start - 1, reason)).toStrictEqual(sheet);
      },
    );

    it('[CL-ALE-07] takes the start from the row of the game, not from the entry that recorded it', async () => {
      const moved = start + 3 * HOUR_MS;
      await expectGame();
      await moveGame(gameId, moved);
      expect(await ofReplacedGame(start + HOUR_MS, 'player_did_not_play')).toStrictEqual(sheet);
      expect(await ofReplacedGame(moved + HOUR_MS, 'player_did_not_play')).toStrictEqual(
        frozenAt(moved),
      );
    });

    it('[CL-ALE-07] leaves a frozen sheet as it is, though the game that gives way started at another time', async () => {
      await db
        .update(alertSheets)
        .set({ caveatsFrozenAt: FROZEN_BEFORE })
        .where(eq(alertSheets.id, sheet.id));
      const frozen = frozenAt(FROZEN_BEFORE.getTime());
      await expectGame();
      expect(await ofReplacedGame(start + HOUR_MS, 'player_did_not_play', frozen)).toStrictEqual(
        frozen,
      );
    });

    it('[CL-ALE-07] gives the same freeze when a run froze the started game before it gave way as when none came between', async () => {
      const other = await otherSheet();
      await expectGame();
      const ran = await ofStartedGame(start + HOUR_MS);
      expect(await ofReplacedGame(laterStart, 'player_did_not_play', ran)).toStrictEqual(
        frozenAt(start),
      );
      expect(await ofReplacedGame(laterStart, 'player_did_not_play', other)).toStrictEqual(
        frozenAt(start, other),
      );
    });
  });
});
