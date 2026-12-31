import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetExpectedGames,
  alertSheetUpdates,
  createTestDatabase,
  events,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recomputeCaveats } from './update-caveats';

import type { AlertSheetRow } from './types';
import type { Database } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR_MS = 3_600_000;

describe('the recomputation of a sheet’s caveats', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let sheet: AlertSheetRow;
  let playerEventId: number;
  let tipOff: number;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const game = await teamOneGameOn(db, '2026-11-10');
    tipOff = game.scheduledStartAt;
    const { id: playerId } = await insertPlayer(db);
    sheet = await insertAlertSheet(db, { playerId });
    const { id: sectionId } = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId } });
    ({ id: playerEventId } = await insertDetectedEvent(db, { playerId }));
    await insertSheetEvent(db, { sectionId, playerEventId });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game.gameId });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const recompute = async (at: number, row: AlertSheetRow = sheet) =>
    db.transaction(async (tx) => recomputeCaveats(tx, row, new Date(at)));
  const storedCaveats = async () =>
    db.select().from(alertSheetCaveats).orderBy(asc(alertSheetCaveats.id));
  /** The direction caveat that the sheet's production stored, the whole set of the sheet as it starts. */
  const storeDirection = async () =>
    insertSheetCaveat(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'effect_direction', eventTypeId: MEDIA_STORM },
    });
  /** The input that changes: the event's game is now one of high stakes. */
  const raiseStakes = async () =>
    db
      .update(events)
      .set({ gameStakes: 'high', gameStakesOrigin: 'user' })
      .where(eq(events.id, playerEventId));

  const entryAt = (at: number) => ({
    alertSheetId: sheet.id,
    occurredAt: new Date(at),
    kind: 'caveats_changed',
  });
  const highStakesAt = (id: number | undefined, at: number) => ({
    id,
    alertSheetId: sheet.id,
    kind: 'known_context',
    eventTypeId: null,
    playerEventId: null,
    knownContextReasons: ['high_stakes'],
    computedAt: new Date(at),
  });

  it('[CL-ALE-07] writes the new set before the start, the rows that still apply as they were, with one entry that it does not insert; then, with nothing changed, neither', async () => {
    const kept = await storeDirection();
    await insertSheetCaveat(db, {
      alertSheetId: sheet.id,
      overrides: { eventTypeId: MEDIA_STORM },
    });
    await raiseStakes();

    expect(await recompute(AT + HOUR_MS)).toStrictEqual(entryAt(AT + HOUR_MS));
    const written = await storedCaveats();
    expect(written).toStrictEqual([kept, highStakesAt(written[1]?.id, AT + HOUR_MS)]);

    expect(await recompute(AT + HOUR_MS + HOUR_MS)).toBeNull();
    expect(await storedCaveats()).toStrictEqual(written);
    expect(await db.select().from(alertSheetUpdates)).toStrictEqual([]);
  });

  it('[CL-ALE-07] recomputes one millisecond before the start of the expected game', async () => {
    const kept = await storeDirection();
    await raiseStakes();

    expect(await recompute(tipOff - 1)).toStrictEqual(entryAt(tipOff - 1));
    const written = await storedCaveats();
    expect(written).toStrictEqual([kept, highStakesAt(written[1]?.id, tipOff - 1)]);
  });

  it('[CL-ALE-07] writes nothing from the start of the expected game on, though no task has recorded the freeze', async () => {
    const kept = await storeDirection();
    await raiseStakes();

    expect(sheet.caveatsFrozenAt).toBeNull();
    expect(await recompute(tipOff)).toBeNull();
    expect(await storedCaveats()).toStrictEqual([kept]);
  });

  it('[CL-ALE-07] writes nothing once the freeze is recorded, even while the start of the game is still ahead', async () => {
    const kept = await storeDirection();
    await raiseStakes();

    expect(await recompute(AT + 1, { ...sheet, caveatsFrozenAt: new Date(AT) })).toBeNull();
    expect(await storedCaveats()).toStrictEqual([kept]);
  });

  it('[CL-ALE-07] recomputes while no game is known', async () => {
    await db
      .delete(alertSheetExpectedGames)
      .where(eq(alertSheetExpectedGames.alertSheetId, sheet.id));
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: null });
    const kept = await storeDirection();
    await raiseStakes();

    expect(await recompute(tipOff + HOUR_MS)).toStrictEqual(entryAt(tipOff + HOUR_MS));
    const written = await storedCaveats();
    expect(written).toStrictEqual([kept, highStakesAt(written[1]?.id, tipOff + HOUR_MS)]);
  });

  it('[CL-ALE-07] follows the late mark of the row it is given: the late caveat comes with it and goes without it', async () => {
    const kept = await storeDirection();
    const late = { ...sheet, isLate: true };

    const came = await recompute(AT + 1, late);
    const withLate = await storedCaveats();
    const stayed = await recompute(AT + 2, late);
    expect([came, stayed]).toStrictEqual([entryAt(AT + 1), null]);
    expect(withLate).toStrictEqual([
      kept,
      {
        ...highStakesAt(withLate[1]?.id, AT + 1),
        kind: 'late_sheet',
        knownContextReasons: null,
      },
    ]);

    expect(await recompute(AT + 2)).toStrictEqual(entryAt(AT + 2));
    expect(await storedCaveats()).toStrictEqual([kept]);
  });
});
