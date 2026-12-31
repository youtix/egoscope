import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetCaveats, alertSheets, createTestDatabase, games, teams } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { get } from './sheet-detail';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';

/** An instant `hours` after AT, as a column takes it. */
const at = (hours: number): Date => new Date(AT + hours * HOUR_MS);
/** The same instant, as the reads give it. */
const ms = (hours: number) => toEpochMs(AT + hours * HOUR_MS);

describe('one alert sheet in full', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let gameIds: number[];

  /** The home and the visiting team of the game `gameId`, as the database holds them. */
  async function teamsOf(gameId: number) {
    const [game] = await db.select().from(games).where(eq(games.id, gameId));
    const [home] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, game?.homeTeamId ?? 0));
    const [away] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, game?.awayTeamId ?? 0));
    return { home, away };
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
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

  it('[ALE-28] [IHM-34] [CL-ALE-07] reads the header, the summary from the frozen initial section, and every section with its frozen profile and trend', async () => {
    const [firstGame = 0, secondGame = 0] = gameIds;
    const { home } = await teamsOf(firstGame);
    const { id: number } = await insertAlertSheet(db, {
      playerId,
      overrides: {
        teamIdAtProduction: home?.id ?? 0,
        profileValuesEnteredAt: at(1),
        caveatsFrozenAt: at(3),
        isLate: true,
      },
    });
    // The later section is written first, so that its identifier comes before the initial one's.
    const later = await insertSheetSection(db, {
      alertSheetId: number,
      overrides: {
        kind: 'later_event',
        eventTypeId: TRADE_REQUEST,
        addedAt: at(2),
        profileState: 'pending',
        frozenAt: null,
      },
    });
    const initial = await insertSheetSection(db, {
      alertSheetId: number,
      overrides: { profileStatusNotice: 'no_measured_case_yet', typeNotCovered: true },
    });
    await insertSheetSnapshot(db, { owner: { sectionId: initial.id } });
    await insertSheetSnapshot(db, {
      owner: { sectionId: initial.id },
      overrides: {
        kind: 'trend',
        validCount: 40,
        playerCount: 6,
        historicalCount: null,
        trackedCount: null,
        excludedCount: null,
        fragile: null,
        validCaseThreshold: null,
        verdictLevel: 'inconclusive',
        verdictDirection: null,
        detail: { spread: 'wide' },
      },
    });
    const issued = await insertExpectedGame(db, {
      alertSheetId: number,
      gameId: firstGame,
      overrides: { state: 'superseded', supersededAt: at(1), supersessionReason: 'postponed' },
    });
    await insertExpectedGame(db, { alertSheetId: number, gameId: secondGame });
    const { id: otherSheet } = await insertAlertSheet(db, { playerId });
    const otherSection = await insertSheetSection(db, {
      alertSheetId: otherSheet,
      overrides: { eventTypeId: TRADE_REQUEST },
    });
    await insertSheetSnapshot(db, { owner: { sectionId: otherSection.id } });

    const found = await get(db, number);

    expect(found.ok).toBe(true);
    const detail = found.ok ? found.value : undefined;
    const frozenProfile = {
      meanGap: 0.42,
      rangeLow: 0.1,
      rangeHigh: 0.74,
      validCount: 7,
      historicalCount: 7,
      trackedCount: 0,
      excludedCount: 1,
      playerCount: null,
      verdictLevel: 'possible',
      verdictDirection: 'increase',
      profileConfidence: 'medium',
      fragile: false,
      validCaseThreshold: 5,
      computedAt: AT,
      detail: {},
    };
    expect(detail).toMatchObject({
      number,
      player: { id: playerId },
      teamAtProduction: { id: home?.id, abbreviation: home?.abbreviation, name: home?.name },
      producedAt: AT,
      profileValuesEnteredAt: ms(1),
      status: 'open',
      cancellationReason: null,
      isLate: true,
      caveatsFrozenAt: ms(3),
      summary: {
        eventTypeId: 'media-storm',
        eventTypeName: 'Media storm',
        profile: frozenProfile,
        expectedGame: { id: issued.id, state: 'superseded' },
      },
      caveats: [],
      updates: [],
      outcomes: [],
      relatedSheets: [],
      subjectNotices: [],
    });
    expect(detail?.sections).toStrictEqual([
      {
        id: initial.id,
        kind: 'initial',
        eventTypeId: 'media-storm',
        eventTypeName: 'Media storm',
        addedAt: AT,
        profileState: 'frozen',
        frozenAt: AT,
        profileStatusNotice: 'no_measured_case_yet',
        typeNotCovered: true,
        profile: frozenProfile,
        trend: {
          ...frozenProfile,
          validCount: 40,
          playerCount: 6,
          historicalCount: null,
          trackedCount: null,
          excludedCount: null,
          fragile: null,
          validCaseThreshold: null,
          verdictLevel: 'inconclusive',
          verdictDirection: null,
          detail: { spread: 'wide' },
        },
        profileChangedSinceIssue: false,
        currentProfileLink: `/players/${playerId}/profiles/media-storm`,
        events: [],
      },
      {
        id: later.id,
        kind: 'later_event',
        eventTypeId: TRADE_REQUEST,
        eventTypeName: 'Trade request',
        addedAt: ms(2),
        profileState: 'pending',
        frozenAt: null,
        profileStatusNotice: null,
        typeNotCovered: false,
        profile: null,
        trend: null,
        profileChangedSinceIssue: false,
        currentProfileLink: `/players/${playerId}/profiles/${TRADE_REQUEST}`,
        events: [],
      },
    ]);
  });

  it('[ALE-15] [CL-STA-14] gives the flag that a current entry recorded, false for one recorded without it and for an unknown one', async () => {
    const [first = 0, second = 0] = gameIds;
    const flagged = await insertAlertSheet(db, { playerId });
    await insertExpectedGame(db, {
      alertSheetId: flagged.id,
      gameId: first,
      overrides: { isStartTimeTbd: true },
    });
    const plain = await insertAlertSheet(db, { playerId });
    await insertExpectedGame(db, { alertSheetId: plain.id, gameId: second });
    const unknown = await insertAlertSheet(db, { playerId });
    await insertExpectedGame(db, { alertSheetId: unknown.id, gameId: null });

    const flags = await Promise.all(
      [flagged, plain, unknown].map(async ({ id }) => {
        const found = await get(db, id);
        return found.ok ? found.value.expectedGames.map((entry) => entry.isStartTimeTbd) : [];
      }),
    );

    expect(flags).toStrictEqual([[true], [false], [false]]);
  });

  it('[ALE-23] [CL-STA-14] gives a superseded entry the start and the flag it recorded, whatever its game holds now', async () => {
    const [replaced = 0, current = 0] = gameIds;
    const { id: number } = await insertAlertSheet(db, { playerId });
    const starts = await db
      .select({ id: games.id, start: games.scheduledStartAt })
      .from(games)
      .where(inArray(games.id, [replaced, current]));
    const startOf = (id: number) => starts.find((row) => row.id === id)?.start;
    const recordedStart = startOf(replaced);
    const currentStart = startOf(current);
    await insertExpectedGame(db, {
      alertSheetId: number,
      gameId: replaced,
      overrides: {
        state: 'superseded',
        isStartTimeTbd: true,
        supersededAt: at(2),
        supersessionReason: 'postponed',
      },
    });
    await insertExpectedGame(db, { alertSheetId: number, gameId: current });
    await db
      .update(games)
      .set({ scheduledStartAt: at(500), isStartTimeTbd: false })
      .where(eq(games.id, replaced));

    const found = await get(db, number);

    const entries = found.ok ? found.value.expectedGames : [];
    expect(
      entries.map(({ state, scheduledStartAt, isStartTimeTbd }) => ({
        state,
        scheduledStartAt,
        isStartTimeTbd,
      })),
    ).toStrictEqual([
      { state: 'superseded', scheduledStartAt: recordedStart?.getTime(), isStartTimeTbd: true },
      { state: 'current', scheduledStartAt: currentStart?.getTime(), isStartTimeTbd: false },
    ]);
  });

  it('[ALE-15] [ALE-16] [ALE-23] [ALE-28] reads every expected-game entry with the superseded ones, the caveats and the update journal in order', async () => {
    const [replaced = 0, current = 0] = gameIds;
    const { away } = await teamsOf(current);
    const { id: number } = await insertAlertSheet(db, { playerId });
    const live = await insertExpectedGame(db, {
      alertSheetId: number,
      gameId: current,
      overrides: { recordedAt: at(2) },
    });
    const superseded = await insertExpectedGame(db, {
      alertSheetId: number,
      gameId: replaced,
      overrides: {
        state: 'superseded',
        supersededAt: at(2),
        supersessionReason: 'brought_forward',
        passedGameId: replaced,
      },
    });
    const small = await insertSheetCaveat(db, { alertSheetId: number });
    const context = await insertSheetCaveat(db, {
      alertSheetId: number,
      overrides: {
        kind: 'known_context',
        eventTypeId: 'media-storm',
        knownContextReasons: ['high_stakes', 'opponent_strength'],
        computedAt: at(1),
      },
    });
    const late = await insertSheetUpdate(db, {
      alertSheetId: number,
      overrides: { occurredAt: at(4) },
    });
    const early = await insertSheetUpdate(db, {
      alertSheetId: number,
      overrides: {
        kind: 'caveats_changed',
        occurredAt: at(1),
        detail: { added: ['small_sample'] },
      },
    });
    const closed = await insertSheetUpdate(db, {
      alertSheetId: number,
      overrides: {
        kind: 'status_changed',
        occurredAt: at(2),
        detail: { from: 'open', to: 'closed' },
      },
    });

    const { id: otherSheet } = await insertAlertSheet(db, { playerId });
    await insertExpectedGame(db, { alertSheetId: otherSheet, gameId: current });
    await insertSheetCaveat(db, { alertSheetId: otherSheet });
    await insertSheetUpdate(db, { alertSheetId: otherSheet });
    // The first caveat moved to a spare sheet and back: each move changes an indexed column,
    // so its row goes to the end of the table and of its index, and only the order by id
    // keeps it first.
    const { id: spare } = await insertAlertSheet(db, { playerId });
    for (const alertSheetId of [spare, number]) {
      await db
        .update(alertSheetCaveats)
        .set({ alertSheetId })
        .where(eq(alertSheetCaveats.id, small.id));
    }

    const found = await get(db, number);

    const detail = found.ok ? found.value : undefined;
    expect(detail?.expectedGames).toStrictEqual([
      expect.objectContaining({
        id: superseded.id,
        state: 'superseded',
        gameId: replaced,
        isStartTimeTbd: false,
        passedGameId: replaced,
        recordedAt: AT,
        supersededAt: ms(2),
        supersessionReason: 'brought_forward',
      }),
      expect.objectContaining({
        id: live.id,
        state: 'current',
        isStartTimeTbd: false,
        opponent: away,
        recordedAt: ms(2),
        supersededAt: null,
      }),
    ]);
    expect(detail?.caveats).toStrictEqual([
      {
        id: small.id,
        kind: 'small_sample',
        eventTypeId: null,
        playerEventId: null,
        knownContextReasons: null,
        computedAt: AT,
      },
      {
        id: context.id,
        kind: 'known_context',
        eventTypeId: 'media-storm',
        playerEventId: null,
        knownContextReasons: ['high_stakes', 'opponent_strength'],
        computedAt: ms(1),
      },
    ]);
    expect(detail?.updates).toStrictEqual([
      {
        id: early.id,
        occurredAt: ms(1),
        kind: 'caveats_changed',
        playerEventId: null,
        sectionId: null,
        detail: null,
      },
      {
        id: closed.id,
        occurredAt: ms(2),
        kind: 'status_changed',
        playerEventId: null,
        sectionId: null,
        detail: { from: 'open', to: 'closed' },
      },
      {
        id: late.id,
        occurredAt: ms(4),
        kind: 'event_added',
        playerEventId: null,
        sectionId: null,
        detail: null,
      },
    ]);
  });

  it('[ALE-28] finds no sheet under a number never given or erased', async () => {
    const { id: number } = await insertAlertSheet(db, { playerId });
    await db.delete(alertSheets).where(eq(alertSheets.id, number));

    await expect(get(db, number)).resolves.toStrictEqual({ ok: false, error: 'sheet_not_found' });
    await expect(get(db, number + 1)).resolves.toStrictEqual({
      ok: false,
      error: 'sheet_not_found',
    });
  });
});
