import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetSnapshots,
  createTestDatabase,
  followedPlayers,
  games,
  sensitivityProfiles,
} from '@/lib/db';
import { getProfile } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertSheetSection,
  insertSheetSnapshot,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { get } from './sheet-detail';

import type { AlertSheetRow, AlertSheetSnapshotRow } from './types';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const TRADE_REQUEST = 'trade-request';
const WITHDRAWN_TYPE = 'withdrawn-rumor';
const UNCOMPARED_THRESHOLD = 99;

describe('what a sheet derives on read', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let p01: string;
  let p02: string;
  let gameIds: number[];

  /** An open sheet of the player with its live game, or an unknown one, then the superseded games given. */
  async function sheetOn(
    playerId: string,
    gameId: number | null,
    columns: Partial<AlertSheetRow> = {},
  ): Promise<number> {
    const { id } = await insertAlertSheet(db, { playerId, overrides: columns });
    await insertExpectedGame(db, { alertSheetId: id, gameId });
    return id;
  }

  /** The detail of the sheet, which must be found. */
  async function detailOf(number: number) {
    const found = await get(db, number);
    if (!found.ok) {
      throw new Error(`the sheet ${String(number)} is not found`);
    }
    return found.value;
  }

  /**
   * The first player's current default-view media storm, with no case and a possible
   * increase, as a frozen snapshot would copy it: the threshold, which the sheet does not
   * compare, set apart.
   */
  async function currentFigures() {
    await insertProfile(db, { playerId: p01 });
    await db
      .update(sensitivityProfiles)
      .set({ verdictLevel: 'possible', verdictDirection: 'increase' })
      .where(eq(sensitivityProfiles.playerId, p01));
    const current = await getProfile(db, { playerId: p01, eventTypeId: 'media-storm' });
    if (current === null) {
      throw new Error('the profile written is not found');
    }
    const { gaps, tally, profileConfidence, isFragile } = current.values;
    return {
      meanGap: gaps.meanGap,
      rangeLow: gaps.rangeLow,
      rangeHigh: gaps.rangeHigh,
      validCount: tally.validCount,
      historicalCount: tally.historicalValidCount,
      trackedCount: tally.trackedValidCount,
      excludedCount: tally.excludedCount,
      verdictLevel: 'possible',
      verdictDirection: 'increase',
      profileConfidence,
      fragile: isFragile,
      validCaseThreshold: UNCOMPARED_THRESHOLD,
    } satisfies Partial<AlertSheetSnapshotRow>;
  }

  /** The sheets related to the sheet. */
  async function relatedOf(number: number) {
    const detail = await detailOf(number);
    return detail.relatedSheets;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: p01 } = await insertPlayer(db));
    ({ id: p02 } = await insertPlayer(db, { source: 'p02' }));
    await insertLeagueSeason(db, '2024-25');
    const rows = await db
      .select({ id: games.id })
      .from(games)
      .orderBy(asc(games.scheduledStartAt), asc(games.id));
    gameIds = rows.map((row) => row.id);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it("[ALE-03] [H-ALE-02] relates the other sheets of the player whose current expected game is the sheet's own, none while its game is unknown", async () => {
    const [shared = 0, other = 0] = gameIds;
    const own = await sheetOn(p01, shared);
    const canceled = await sheetOn(p01, shared, {
      status: 'canceled',
      cancellationReason: 'all_events_dismissed',
    });
    const closed = await sheetOn(p01, shared, { status: 'closed' });
    // A sheet moved off the shared game: its superseded entry, written first, is no longer its game.
    const { id: moved } = await insertAlertSheet(db, { playerId: p01 });
    await insertExpectedGame(db, {
      alertSheetId: moved,
      gameId: shared,
      overrides: {
        state: 'superseded',
        supersededAt: new Date(AT),
        supersessionReason: 'postponed',
      },
    });
    await insertExpectedGame(db, { alertSheetId: moved, gameId: other });
    await sheetOn(p02, shared);
    const unknown = await sheetOn(p01, null);
    await sheetOn(p01, null);

    await expect(relatedOf(own)).resolves.toStrictEqual([
      { number: canceled, status: 'canceled', cancellationReason: 'all_events_dismissed' },
      { number: closed, status: 'closed', cancellationReason: null },
    ]);
    await expect(relatedOf(moved)).resolves.toStrictEqual([]);
    await expect(relatedOf(unknown)).resolves.toStrictEqual([]);
  });

  it('[ALE-28] notices a paused or withdrawn player and each withdrawn type, and nothing of an active player', async () => {
    await insertEventType(db, {
      id: WITHDRAWN_TYPE,
      name: 'Withdrawn rumor',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Covered by another type.',
    });
    const number = await sheetOn(p01, null);
    for (const eventTypeId of ['media-storm', WITHDRAWN_TYPE, TRADE_REQUEST]) {
      await insertSheetSection(db, {
        alertSheetId: number,
        overrides: { kind: eventTypeId === 'media-storm' ? 'initial' : 'later_event', eventTypeId },
      });
    }
    const noticesAs = async (status: 'active' | 'paused' | 'withdrawn') => {
      await db.update(followedPlayers).set({ status }).where(eq(followedPlayers.id, p01));
      const detail = await detailOf(number);
      return detail.subjectNotices;
    };

    await expect(noticesAs('active')).resolves.toStrictEqual([
      { kind: 'type_withdrawn', eventTypeId: WITHDRAWN_TYPE },
    ]);
    await expect(noticesAs('paused')).resolves.toStrictEqual([
      { kind: 'player_paused' },
      { kind: 'type_withdrawn', eventTypeId: WITHDRAWN_TYPE },
    ]);
    await expect(noticesAs('withdrawn')).resolves.toStrictEqual([
      { kind: 'player_withdrawn' },
      { kind: 'type_withdrawn', eventTypeId: WITHDRAWN_TYPE },
    ]);
  });

  it('[ALE-19] [CL-ALE-07] marks a profile changed since issue when its mark is set or the current default-view profile shows other figures', async () => {
    const number = await sheetOn(p01, null);
    const initial = await insertSheetSection(db, { alertSheetId: number });
    await insertSheetSection(db, {
      alertSheetId: number,
      overrides: {
        kind: 'later_event',
        eventTypeId: TRADE_REQUEST,
        profileChangedSinceIssueAt: new Date(AT),
      },
    });
    const same = await currentFigures();
    const { id: snapshotId } = await insertSheetSnapshot(db, {
      owner: { sectionId: initial.id },
      overrides: same,
    });
    const changedOf = async (patch: Partial<AlertSheetSnapshotRow>) => {
      await db
        .update(alertSheetSnapshots)
        .set({ ...same, ...patch })
        .where(eq(alertSheetSnapshots.id, snapshotId));
      const detail = await detailOf(number);
      return detail.sections.map((section) => section.profileChangedSinceIssue);
    };
    const patches: Partial<AlertSheetSnapshotRow>[] = [
      { meanGap: 0.9 },
      { rangeLow: -2 },
      { rangeHigh: 2 },
      { validCount: same.validCount + 1 },
      { historicalCount: 40 },
      { trackedCount: 40 },
      { excludedCount: 40 },
      { verdictLevel: 'probable' },
      { verdictDirection: 'decrease' },
      { profileConfidence: same.profileConfidence === 'high' ? 'low' : 'high' },
      { fragile: !same.fragile },
    ];
    const changes: boolean[][] = [];
    for (const patch of patches) {
      changes.push(await changedOf(patch));
    }
    const unchanged = await changedOf({});
    await db.delete(sensitivityProfiles).where(eq(sensitivityProfiles.playerId, p01));

    // The marked section has no frozen profile: its mark alone says it changed.
    expect(unchanged).toStrictEqual([false, true]);
    expect(changes).toStrictEqual(patches.map(() => [true, true]));
    await expect(changedOf({ meanGap: 0.9 })).resolves.toStrictEqual([false, true]);
  });
});
