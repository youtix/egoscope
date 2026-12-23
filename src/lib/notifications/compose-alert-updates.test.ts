import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, games, teams, teamSourceRefs } from '@/lib/db';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertPressSource,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { renderMessage } from './templates';

import type { AlertUpdateData, EventDesignation, MessageGame } from './templates/data';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// An update of an alert sheet composed at send time from the sheet as it stands (TEL-12,
// TEL-23, CL-TEL-21, DSN-35): the update entry, the live expected games, the message's events.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const INTIMATE = 'family-matter';
const INTIMATE_NAME = 'Family matter';
const OUTLET = 'Hoop Ledger';
const GAME_DAY = '2026-11-10';
const LATER_GAME_DAY = '2026-11-13';
// Two days before the game of team 1 on 10 November.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 9));
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;

/** An event designated by its reference source, its type named `typeName`. */
function designated(typeName: string | null): EventDesignation {
  return {
    origin: 'detected',
    typeName,
    source: { outletName: OUTLET, publishedAt: REFERENCE, precision: 'exact' },
  };
}

/** The update of the sheet `sheetId` as its message writes it, its change `change`. */
function expectedUpdate(sheetId: number, change: AlertUpdateData['change']): AlertUpdateData {
  return {
    kind: 'alert_update',
    sheetNumber: sheetId,
    playerName: 'Ansel Varga',
    change,
    sheetStatus: 'open',
    isUrgent: false,
    sheetUrl: `${BASE}/alerts/${String(sheetId)}`,
  };
}

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load(appBaseUrl = BASE) {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', appBaseUrl);
  return import('./compose');
}

describe('the composition of an alert update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;
  let game: Awaited<ReturnType<typeof teamOneGameOn>>;
  let opponentName: string;
  let teamOneId: number;

  /** The name of the visiting team of the game `gameId`. */
  const awayName = async (gameId: number) => {
    const [row] = await db
      .select({ name: teams.name })
      .from(games)
      .innerJoin(teams, eq(teams.id, games.awayTeamId))
      .where(eq(games.id, gameId));
    return row?.name ?? '';
  };

  /** A game of team 1 as a sheet's entry names it: at home, against the visitors. */
  const expectedEntry = (
    played: Awaited<ReturnType<typeof teamOneGameOn>>,
    day: string,
  ): Omit<MessageGame, 'opponentName'> => ({
    gameId: played.gameId,
    scheduledStartAt: played.scheduledStartAt,
    isStartTimeTbd: played.isStartTimeTbd,
    usDate: toIsoDate(day),
    isHome: true,
  });

  /** A game of team 1 as a message names it for the player of team 1: the other team its opponent. */
  const asNamedForTeamOne = async (
    played: Awaited<ReturnType<typeof teamOneGameOn>>,
    day: string,
  ): Promise<MessageGame> => {
    const [row] = await db.select().from(games).where(eq(games.id, played.gameId));
    const isHome = row?.homeTeamId === teamOneId;
    const opponentId = isHome ? row.awayTeamId : row?.homeTeamId;
    const [opponent] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, opponentId ?? 0));
    return { ...expectedEntry(played, day), opponentName: opponent?.name ?? '', isHome };
  };

  /** The detected event of the player of type `typeId`, with its reference source. */
  const referencedEvent = async (typeId = MEDIA_STORM) => {
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: {
        eventTypeId: typeId,
        sheetEventTypeId: typeId,
        referenceAt: new Date(REFERENCE),
      },
    });
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: OUTLET,
        retainedPublishedAt: new Date(REFERENCE),
        firstCollectedAt: new Date(REFERENCE),
        processingStatus: 'attached',
      },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId: P01,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { ...ATTACHED, eventTypeId: typeId },
    });
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: event.id,
      classificationFactId: fact.id,
      overrides: { isReference: true },
    });
    return event;
  };

  /** Dismisses the detected event `eventId` (DET-43). */
  const dismiss = async (eventId: number) =>
    db
      .update(events)
      .set({ detectedStatus: 'dismissed', dismissalReason: 'old_fact', dismissedAt: new Date(NOW) })
      .where(eq(events.id, eventId));

  /** A sheet of the player on the event, its section frozen with the factory's profile. */
  const sheetOn = async (eventId: number) => {
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: eventId });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game.gameId });
    return { sheet, section };
  };

  /** The update message of the sheet's update entry, naming the events `eventIds`. */
  const updateMessage = async (updateId: number, eventIds: readonly number[] = []) => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert_update', playerId: P01, gameId: game.gameId },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetUpdateId: updateId } });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: message.id, playerEventId });
    }
    return message;
  };

  const composeAt = async (messageId: number, at: EpochMs = NOW) => {
    const { composeMessage } = await load();
    return db.transaction(async (tx) => composeMessage(tx, messageId, at), READ_ONLY);
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertLeagueSeason(db, '2026-27');
    await insertEventType(db);
    await insertEventType(db, { id: INTIMATE, name: INTIMATE_NAME, isIntimateSubject: true });
    const [teamOne] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    teamOneId = teamOne?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: teamOneId } });
    game = await teamOneGameOn(db, GAME_DAY);
    opponentName = await awayName(game.gameId);
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-12] [TEL-23] writes the new event of the update, which no longer holds once the event is dismissed', async () => {
    const first = await referencedEvent();
    const { sheet, section } = await sheetOn(first.id);
    const added = await referencedEvent(INTIMATE);
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: added.id });
    const update = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: {
        kind: 'event_added',
        playerEventId: added.id,
        alertSheetSectionId: section.id,
      },
    });
    const message = await updateMessage(update.id, [added.id]);

    const expected = expectedUpdate(sheet.id, { kind: 'new_event', event: designated(null) });

    const composed = await composeAt(message.id);

    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
    await dismiss(added.id);
    const moot = await composeAt(message.id);
    expect(moot.ok && moot.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
  });

  it('[TEL-12] [CL-TEL-21] [CL-STA-14] writes a change of expected game from its two entries with its reason, the start and time-TBD flag of each game as its entry recorded them', async () => {
    const event = await referencedEvent();
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const from = await insertExpectedGame(db, {
      alertSheetId: sheet.id,
      gameId: game.gameId,
      overrides: {
        state: 'superseded',
        supersededAt: new Date(NOW),
        supersessionReason: 'postponed',
        isStartTimeTbd: true,
      },
    });
    const later = await teamOneGameOn(db, LATER_GAME_DAY);
    const to = await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: later.gameId });
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, later.gameId));
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
    const update = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: {
        kind: 'expected_game_changed',
        detail: { fromEntryId: from.id, toEntryId: to.id, reason: 'postponed' },
      },
    });
    const message = await updateMessage(update.id);
    const laterOpponent = await awayName(later.gameId);
    const previousGame = { ...expectedEntry(game, GAME_DAY), opponentName, isStartTimeTbd: true };
    const expectedGame = { ...expectedEntry(later, LATER_GAME_DAY), opponentName: laterOpponent };
    const expected = expectedUpdate(sheet.id, {
      kind: 'expected_game_changed',
      previousGame,
      reason: 'postponed',
      expectedGame,
    });

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[TEL-12] [CL-TEL-21] writes a change of expected game to a game not known yet, none started', async () => {
    const event = await referencedEvent();
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const from = await insertExpectedGame(db, {
      alertSheetId: sheet.id,
      gameId: game.gameId,
      overrides: {
        state: 'superseded',
        supersededAt: new Date(NOW),
        supersessionReason: 'canceled',
      },
    });
    const to = await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: null });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
    const update = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: {
        kind: 'expected_game_changed',
        detail: { fromEntryId: from.id, toEntryId: to.id, reason: 'canceled' },
      },
    });
    const message = await updateMessage(update.id);
    const expected = expectedUpdate(sheet.id, {
      kind: 'expected_game_changed',
      previousGame: { ...expectedEntry(game, GAME_DAY), opponentName },
      reason: 'canceled',
      expectedGame: null,
    });

    await expect(composeAt(message.id, game.scheduledStartAt)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-12] [CL-TEL-21] [DSN-35] writes a calendar-derived event that no longer applies with its reason, an intimate type unnamed', async () => {
    const event = await referencedEvent();
    const { sheet } = await sheetOn(event.id);
    const update = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: {
        kind: 'event_no_longer_applies',
        detail: { eventTypeId: INTIMATE, gameId: game.gameId, reason: 'player_left_team' },
      },
    });
    const message = await updateMessage(update.id);
    const expected = expectedUpdate(sheet.id, {
      kind: 'event_no_longer_applies',
      typeName: null,
      game: await asNamedForTeamOne(game, GAME_DAY),
      reason: 'the player is no longer with that team',
    });

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });
});
