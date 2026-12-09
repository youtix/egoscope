import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetUpdates, createTestDatabase, games } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import {
  insertAlertSheet,
  insertExpectedGame,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from './alerts';
import { insertDetectedEvent } from './events';
import { insertLeagueSeason } from './games';
import { insertPlayer } from './players';
import { insertEventType } from './taxonomy';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const LATER = new Date(AT + 60_000);

describe('the alert factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('writes an open sheet produced now, its initial frozen section and its frozen profile, or the columns given', async () => {
    const sheet = await insertAlertSheet(db, { playerId });
    const late = await insertAlertSheet(db, {
      playerId,
      overrides: { isLate: true, producedAt: LATER },
    });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    const pending = await insertSheetSection(db, {
      alertSheetId: late.id,
      overrides: { profileState: 'pending', frozenAt: null },
    });

    expect([sheet, late]).toMatchObject([
      { playerId, producedAt: new Date(AT), status: 'open', isLate: false },
      { producedAt: LATER, isLate: true },
    ]);
    expect(section).toMatchObject({
      alertSheetId: sheet.id,
      kind: 'initial',
      eventTypeId: 'media-storm',
      addedAt: new Date(AT),
      profileState: 'frozen',
      frozenAt: new Date(AT),
    });
    expect(pending).toMatchObject({ profileState: 'pending', frozenAt: null });
    await expect(
      insertSheetSnapshot(db, { owner: { sectionId: section.id } }),
    ).resolves.toMatchObject({
      alertSheetSectionId: section.id,
      alertSheetOutcomeId: null,
      kind: 'profile',
      validCount: 7,
      verdictLevel: 'possible',
      verdictDirection: 'increase',
      validCaseThreshold: 5,
      computedAt: new Date(AT),
    });
    await expect(
      insertSheetSnapshot(db, {
        owner: { sectionId: section.id },
        overrides: { kind: 'trend', playerCount: 4 },
      }),
    ).resolves.toMatchObject({ kind: 'trend', playerCount: 4 });
  });

  it('writes a live expected game at home against the visiting team at its start, or an unknown one', async () => {
    const { id: alertSheetId } = await insertAlertSheet(db, { playerId });
    await insertLeagueSeason(db, '2024-25');
    const [game] = await db.select().from(games).orderBy(asc(games.id)).limit(1);

    await expect(
      insertExpectedGame(db, { alertSheetId, gameId: game?.id ?? 0 }),
    ).resolves.toMatchObject({
      state: 'current',
      gameId: game?.id,
      scheduledStartAt: game?.scheduledStartAt,
      opponentTeamId: game?.awayTeamId,
      isHome: true,
      unknownReason: null,
      recordedAt: new Date(AT),
    });
    const { id: otherSheetId } = await insertAlertSheet(db, { playerId });
    await expect(
      insertExpectedGame(db, { alertSheetId: otherSheetId, gameId: null }),
    ).resolves.toMatchObject({
      state: 'unknown',
      gameId: null,
      scheduledStartAt: null,
      unknownReason: 'schedule_not_published',
    });
  });

  it("[ALE-15] [CL-STA-14] records the flag of the game's time to be determined with its start, and false for an unknown game", async () => {
    const { id: alertSheetId } = await insertAlertSheet(db, { playerId });
    await insertLeagueSeason(db, '2026-27');
    const [tbd] = await db.select().from(games).where(eq(games.isStartTimeTbd, true));
    const [known] = await db
      .select()
      .from(games)
      .where(eq(games.isStartTimeTbd, false))
      .orderBy(asc(games.id))
      .limit(1);

    await expect(
      insertExpectedGame(db, { alertSheetId, gameId: tbd?.id ?? 0 }),
    ).resolves.toMatchObject({
      scheduledStartAt: tbd?.scheduledStartAt,
      isStartTimeTbd: true,
    });
    const { id: knownSheetId } = await insertAlertSheet(db, { playerId });
    await expect(
      insertExpectedGame(db, { alertSheetId: knownSheetId, gameId: known?.id ?? 0 }),
    ).resolves.toMatchObject({ isStartTimeTbd: false });
    const { id: flaggedSheetId } = await insertAlertSheet(db, { playerId });
    await expect(
      insertExpectedGame(db, {
        alertSheetId: flaggedSheetId,
        gameId: known?.id ?? 0,
        overrides: { isStartTimeTbd: true },
      }),
    ).resolves.toMatchObject({ isStartTimeTbd: true });
    const { id: unknownSheetId } = await insertAlertSheet(db, { playerId });
    await expect(
      insertExpectedGame(db, { alertSheetId: unknownSheetId, gameId: null }),
    ).resolves.toMatchObject({ state: 'unknown', isStartTimeTbd: false });
  });

  it('writes a small-sample caveat and an event added to the journal, or the columns given', async () => {
    const { id: alertSheetId } = await insertAlertSheet(db, { playerId });

    await expect(insertSheetCaveat(db, { alertSheetId })).resolves.toMatchObject({
      alertSheetId,
      kind: 'small_sample',
      computedAt: new Date(AT),
    });
    await expect(
      insertSheetUpdate(db, { alertSheetId, overrides: { kind: 'caveats_changed' } }),
    ).resolves.toMatchObject({ alertSheetId, kind: 'caveats_changed', occurredAt: new Date(AT) });
    await expect(insertSheetUpdate(db, { alertSheetId })).resolves.toMatchObject({
      kind: 'event_added',
    });
  });

  it('writes an event on a section, and the outcome of its case with the values it shows and the entry that names the event', async () => {
    const { id: alertSheetId } = await insertAlertSheet(db, { playerId });
    const section = await insertSheetSection(db, { alertSheetId });
    const event = await insertDetectedEvent(db, { playerId });
    const placed = await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });

    expect(placed).toMatchObject({
      alertSheetSectionId: section.id,
      playerEventId: event.id,
      addedAt: new Date(AT),
      detectionConfidenceAtIssue: 85,
    });
    await expect(
      insertSheetOutcome(db, { sheetEventId: placed.id, overrides: { recordedAt: LATER } }),
    ).resolves.toMatchObject({
      alertSheetEventId: placed.id,
      recordedAt: LATER,
      shownGap: 0.5,
      shownGapStatus: 'final',
      shownBaselineMean: 12.4,
      shownBaselineDeviation: 3.1,
      shownBaselineStatus: 'final',
      shownCategory: 'confirmed',
    });
    await expect(
      db
        .select({
          alertSheetId: alertSheetUpdates.alertSheetId,
          kind: alertSheetUpdates.kind,
          occurredAt: alertSheetUpdates.occurredAt,
          playerEventId: alertSheetUpdates.playerEventId,
        })
        .from(alertSheetUpdates)
        .where(eq(alertSheetUpdates.alertSheetId, alertSheetId)),
    ).resolves.toStrictEqual([
      { alertSheetId, kind: 'outcome_recorded', occurredAt: LATER, playerEventId: event.id },
    ]);
  });
});
