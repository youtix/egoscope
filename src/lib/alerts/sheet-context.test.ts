import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheets,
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
// The worked example of CA-ALE-14: a sheet produced with +0.62 on 7 cases, then an import
// that brings the profile to +0.40 on 9 cases.
const ISSUED_MEAN_GAP = 0.62;
const ISSUED_VALID_CASES = 7;
const IMPORTED_MEAN_GAP = 0.4;
const IMPORTED_VALID_CASES = 9;
// A dispersion of the gaps, which the example leaves out, for the range around the mean.
const GAP_DISPERSION = 0.2;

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

  /** The figures of the first player's current default-view media storm, as a frozen snapshot would copy them. */
  async function figuresOfCurrentProfile() {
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
    return figuresOfCurrentProfile();
  }

  /**
   * Brings the first player's current media storm to `validCount` valid historical cases
   * of mean gap `meanGap`, as an import does: no other case, no grouped event.
   */
  async function importBringsProfileTo(validCount: number, meanGap: number) {
    await db
      .update(sensitivityProfiles)
      .set({
        eventCount: validCount,
        caseCount: validCount,
        groupedEventCount: 0,
        awaitingCount: 0,
        validCount,
        excludedCount: 0,
        notMeasurableCount: 0,
        historicalValidCount: validCount,
        trackedValidCount: 0,
        meanGap,
        gapDispersion: GAP_DISPERSION,
        rangeLow: meanGap - GAP_DISPERSION,
        rangeHigh: meanGap + GAP_DISPERSION,
      })
      .where(eq(sensitivityProfiles.playerId, p01));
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
    // The lower-numbered sheet moved to the other player and back: each move changes an
    // indexed column, so its row goes to the end of the table and of its index, and only the
    // order by number keeps it first.
    for (const playerId of [p02, p01]) {
      await db.update(alertSheets).set({ playerId }).where(eq(alertSheets.id, canceled));
    }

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

  it('[CA-ALE-14] [ALE-19] still shows +0.62 on 7 cases after an import brings the profile to +0.40 on 9, signals the change and links to the current profile', async () => {
    const number = await sheetOn(p01, null);
    const initial = await insertSheetSection(db, { alertSheetId: number });
    await currentFigures();
    await importBringsProfileTo(ISSUED_VALID_CASES, ISSUED_MEAN_GAP);
    await insertSheetSnapshot(db, {
      owner: { sectionId: initial.id },
      overrides: await figuresOfCurrentProfile(),
    });
    const sectionOf = async () => {
      const detail = await detailOf(number);
      const [section] = detail.sections;
      return {
        meanGap: section?.profile?.meanGap,
        validCount: section?.profile?.validCount,
        profileChangedSinceIssue: section?.profileChangedSinceIssue,
        currentProfileLink: section?.currentProfileLink,
      };
    };
    const atIssue = await sectionOf();
    await importBringsProfileTo(IMPORTED_VALID_CASES, IMPORTED_MEAN_GAP);
    const current = await getProfile(db, { playerId: p01, eventTypeId: 'media-storm' });

    expect([current?.values.gaps.meanGap, current?.values.tally.validCount]).toStrictEqual([
      IMPORTED_MEAN_GAP,
      IMPORTED_VALID_CASES,
    ]);
    expect(atIssue).toStrictEqual({
      meanGap: ISSUED_MEAN_GAP,
      validCount: ISSUED_VALID_CASES,
      profileChangedSinceIssue: false,
      currentProfileLink: `/players/${p01}/profiles/media-storm`,
    });
    await expect(sectionOf()).resolves.toStrictEqual({
      meanGap: ISSUED_MEAN_GAP,
      validCount: ISSUED_VALID_CASES,
      profileChangedSinceIssue: true,
      currentProfileLink: `/players/${p01}/profiles/media-storm`,
    });
  });
});
