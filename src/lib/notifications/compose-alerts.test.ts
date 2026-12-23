import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { get } from '@/lib/alerts';
import {
  alertSheetExpectedGames,
  alertSheets,
  createTestDatabase,
  events,
  games,
  teams,
  teamSourceRefs,
} from '@/lib/db';
import { getParam, setParam } from '@/lib/params';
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
  insertRequest,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { renderMessage } from './templates';

import type { AlertData, EventDesignation, MessageGame } from './templates/data';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// An alert composed at send time from the sheet as it stands (TEL-11, TEL-23, DSN-35): the
// frozen values, the live expected game, the message's events.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const INTIMATE = 'family-matter';
const INTIMATE_NAME = 'Family matter';
// A type whose section has no frozen trend.
const UNTRENDED = 'tunnel-talk';
const OUTLET = 'Hoop Ledger';
const GAME_DAY = '2026-11-10';
const LATER_GAME_DAY = '2026-11-13';
// Two days before the game of team 1 on 10 November.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 9));
// The deemed start of a game of 10 November whose time is to be determined: 00:00 US Eastern.
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 5));
const HOUR_MS = 3_600_000;
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;
const FROZEN_PROFILE = {
  meanGap: 0.42,
  rangeLow: 0.1,
  rangeHigh: 0.74,
  validCount: 7,
  historicalCount: 7,
  trackedCount: 0,
  verdictLevel: 'possible',
  direction: 'increase',
  profileConfidence: 'medium',
} as const;

// The type's trend that a section froze, over four players (SEN-31).
const TREND = {
  meanGap: 0.42,
  rangeLow: 0.1,
  rangeHigh: 0.74,
  validCount: 7,
  playerCount: 4,
  verdictLevel: 'possible',
  direction: 'increase',
  profileConfidence: 'medium',
} as const;
// A frozen profile whose valid cases just reach the case threshold of 5 (SEN-31).
const AT_THRESHOLD = { ...FROZEN_PROFILE, validCount: 5 } as const;

/** An event designated by its reference source, its type named `typeName`. */
function designated(typeName: string | null): EventDesignation {
  return {
    origin: 'detected',
    typeName,
    source: { outletName: OUTLET, publishedAt: REFERENCE, precision: 'exact' },
  };
}

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load(appBaseUrl = BASE) {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', appBaseUrl);
  return import('./compose');
}

describe('the composition of an alert', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  /** The detected event of the player of type `typeId`, with its reference source. */
  const referencedEvent = async (typeId = MEDIA_STORM, isReference = true) => {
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
      overrides: { isReference },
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
  const sheetOn = async (eventId: number, typeId = MEDIA_STORM) => {
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const section = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { eventTypeId: typeId },
    });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: eventId });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game.gameId });
    return { sheet, section };
  };

  /** The alert message of the sheet, naming the events `eventIds`. */
  const alertMessage = async (sheetId: number, eventIds: readonly number[], isUrgent = false) => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', playerId: P01, gameId: game.gameId, isUrgent },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheetId } });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: message.id, playerEventId });
    }
    return message;
  };

  const expectedAlert = (sheetId: number, overrides: Partial<AlertData> = {}): AlertData => ({
    kind: 'alert',
    sheetNumber: sheetId,
    playerName: 'Ansel Varga',
    events: [designated('Media storm')],
    sections: [{ typeName: 'Media storm', values: { kind: 'profile', profile: FROZEN_PROFILE } }],
    moreCount: 0,
    expectedGame: {
      gameId: game.gameId,
      scheduledStartAt: game.scheduledStartAt,
      isStartTimeTbd: game.isStartTimeTbd,
      usDate: toIsoDate(GAME_DAY),
      opponentName,
      isHome: true,
    },
    caveatKinds: [],
    isLate: false,
    isUrgent: false,
    typeNotCovered: false,
    complementaryRequest: false,
    sheetUrl: `${BASE}/alerts/${String(sheetId)}`,
    ...overrides,
  });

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

  it('[TEL-02] [TEL-11] [TEL-07] writes the frozen profile, the event by type and source, the current expected game, the urgency of the message and the absolute link of the sheet', async () => {
    const event = await referencedEvent();
    const { sheet } = await sheetOn(event.id);
    const message = await alertMessage(sheet.id, [event.id], true);

    const composed = await composeAt(message.id);

    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expectedAlert(sheet.id, { isUrgent: true }), zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[DSN-35] [CA-DSN-19] [TEL-06] names an intimate-subject type "sensitive event" in the message, while the sheet in the app still shows the type', async () => {
    const event = await referencedEvent(INTIMATE);
    const { sheet } = await sheetOn(event.id, INTIMATE);
    const message = await alertMessage(sheet.id, [event.id]);

    const composed = await composeAt(message.id);
    const text = composed.ok ? composed.value.text : '';

    const expected = expectedAlert(sheet.id, {
      events: [designated(null)],
      sections: [{ typeName: null, values: { kind: 'profile', profile: FROZEN_PROFILE } }],
    });
    expect(text).toBe(renderMessage(expected, zone));
    expect(text).toContain(sentence('notifications.sensitiveEvent'));
    expect(text).not.toContain(INTIMATE_NAME);
    const shown = await get(db, sheet.id);
    expect(shown.ok && shown.value.sections.map((section) => section.eventTypeName)).toStrictEqual([
      INTIMATE_NAME,
    ]);
  });

  it('[TEL-02] [TEL-06] names only the events of its own message rows that have a reference source, never another event of the sheet', async () => {
    const named = await referencedEvent();
    const { sheet, section } = await sheetOn(named.id);
    const other = await referencedEvent();
    const unsourced = await referencedEvent(MEDIA_STORM, false);
    for (const event of [other, unsourced]) {
      await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
    }
    const message = await alertMessage(sheet.id, [named.id, unsourced.id]);
    const stranger = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', playerId: P01, gameId: game.gameId },
    });
    await insertMessageEvent(db, { messageId: stranger.id, playerEventId: other.id });

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expectedAlert(sheet.id), zone));
  });

  it('[TEL-11] [CL-TEL-13] refuses an alert whose profile values are not in its sheet yet', async () => {
    const event = await referencedEvent();
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const section = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { profileState: 'pending', frozenAt: null },
    });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
    const message = await alertMessage(sheet.id, [event.id]);

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: false,
      error: 'profile_pending',
    });
  });

  it('[TEL-11] [SEN-31] [ALE-14] composes a frozen section below its threshold with no trend or a partial one, or with an incomplete profile and the trend of its type, as below the threshold and never as pending', async () => {
    const event = await referencedEvent();
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const few = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { typeNotCovered: true },
    });
    await insertSheetSnapshot(db, {
      owner: { sectionId: few.id },
      overrides: { validCount: 3, validCaseThreshold: 4 },
    });
    // A trend of its type without its player count, which no message writes.
    await insertSheetSnapshot(db, {
      owner: { sectionId: few.id },
      overrides: { kind: 'trend', playerCount: null },
    });
    await insertSheetEvent(db, { sectionId: few.id, playerEventId: event.id });
    const incomplete = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: INTIMATE },
    });
    await insertSheetSnapshot(db, {
      owner: { sectionId: incomplete.id },
      overrides: { historicalCount: null },
    });
    await insertSheetSnapshot(db, {
      owner: { sectionId: incomplete.id },
      overrides: { kind: 'trend', historicalCount: null, playerCount: 4 },
    });
    await insertEventType(db, { id: UNTRENDED, name: 'Tunnel talk' });
    const untrended = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: UNTRENDED },
    });
    await insertSheetSnapshot(db, {
      owner: { sectionId: untrended.id },
      overrides: { validCount: 2 },
    });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: null });
    await insertRequest(db, {
      playerId: P01,
      overrides: { status: 'canceled', canceledAt: new Date(NOW) },
    });
    const message = await alertMessage(sheet.id, [event.id]);

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        expectedAlert(sheet.id, {
          sections: [
            {
              typeName: 'Media storm',
              values: { kind: 'below_threshold', validCount: 3, threshold: 4, trend: null },
            },
            {
              typeName: null,
              values: { kind: 'below_threshold', validCount: 7, threshold: 5, trend: TREND },
            },
            {
              typeName: 'Tunnel talk',
              values: { kind: 'below_threshold', validCount: 2, threshold: 5, trend: null },
            },
          ],
          expectedGame: null,
          typeNotCovered: true,
        }),
        zone,
      ),
    );
  });

  it('[TEL-23] [CL-TEL-12] says the expected game has not started 1 ms before its start, and has from its start', async () => {
    const event = await referencedEvent();
    const { sheet } = await sheetOn(event.id);
    const message = await alertMessage(sheet.id, [event.id]);

    const before = await composeAt(message.id, toEpochMs(game.scheduledStartAt - 1));
    const at = await composeAt(message.id, game.scheduledStartAt);

    expect(before.ok && before.value.facts.map((fact) => fact.hasGameStarted)).toStrictEqual([
      false,
    ]);
    expect(at.ok && at.value.facts.map((fact) => fact.hasGameStarted)).toStrictEqual([true]);
  });

  it('[TEL-11] [ALE-15] [CL-STA-14] [TEL-23] writes the expected game with the start and the time-TBD flag of its entry, never those the game holds since, and says it started from the start of its entry', async () => {
    const [first, second] = [await referencedEvent(), await referencedEvent()];
    const recorded = await sheetOn(first.id);
    const toBeDetermined = await sheetOn(second.id);
    await db
      .update(games)
      .set({
        scheduledStartAt: new Date(game.scheduledStartAt + HOUR_MS),
        isStartTimeTbd: true,
      })
      .where(eq(games.id, game.gameId));
    await db
      .update(alertSheetExpectedGames)
      .set({ scheduledStartAt: new Date(DEEMED_START), isStartTimeTbd: true })
      .where(eq(alertSheetExpectedGames.alertSheetId, toBeDetermined.sheet.id));
    const recordedMessage = await alertMessage(recorded.sheet.id, [first.id]);
    const tbdMessage = await alertMessage(toBeDetermined.sheet.id, [second.id]);
    const atStart = await composeAt(recordedMessage.id, game.scheduledStartAt);
    const tbdBefore = await composeAt(tbdMessage.id, toEpochMs(DEEMED_START - 1));
    const tbdAt = await composeAt(tbdMessage.id, DEEMED_START);
    const tbdGame: MessageGame = {
      gameId: game.gameId,
      scheduledStartAt: DEEMED_START,
      isStartTimeTbd: true,
      usDate: toIsoDate(GAME_DAY),
      opponentName,
      isHome: true,
    };
    const expectedTbd = expectedAlert(toBeDetermined.sheet.id, { expectedGame: tbdGame });

    expect(atStart).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expectedAlert(recorded.sheet.id), zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: true }],
      },
    });
    expect(tbdBefore).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expectedTbd, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
    expect(tbdBefore.ok && tbdBefore.value.text).toContain(', time TBD, against ');
    expect(tbdAt.ok && tbdAt.value.facts.map((fact) => fact.hasGameStarted)).toStrictEqual([true]);
  });

  it('[TEL-11] [TEL-19] [ALE-14] [SEN-31] details at most the parameter number of events and sections, a profile that just reaches its case threshold, leaves out a dismissed event, writes each caveat once, the current expected game and the request of an uncovered type', async () => {
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'notifications.maxDetailedFacts', value: 1, expectedVersion: 0 }),
    );
    const [first, second, dismissed] = [
      await referencedEvent(),
      await referencedEvent(),
      await referencedEvent(),
    ];
    await dismiss(dismissed.id);
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const later = await teamOneGameOn(db, LATER_GAME_DAY);
    const superseded = { state: 'superseded', supersededAt: new Date(NOW) } as const;
    const replaced = { ...superseded, supersessionReason: 'postponed' } as const;
    await insertExpectedGame(db, {
      alertSheetId: sheet.id,
      gameId: later.gameId,
      overrides: replaced,
    });
    const uncovered = { typeNotCovered: true } as const;
    const section = await insertSheetSection(db, { alertSheetId: sheet.id, overrides: uncovered });
    const intimate = { kind: 'later_event', eventTypeId: INTIMATE } as const;
    const other = await insertSheetSection(db, { alertSheetId: sheet.id, overrides: intimate });
    for (const owner of [{ sectionId: section.id }, { sectionId: other.id }]) {
      await insertSheetSnapshot(db, { owner, overrides: { validCount: 5 } });
    }
    for (const playerEventId of [first.id, second.id, dismissed.id]) {
      await insertSheetEvent(db, { sectionId: section.id, playerEventId });
    }
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game.gameId });
    for (const eventTypeId of [MEDIA_STORM, INTIMATE]) {
      await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { eventTypeId } });
    }
    await insertRequest(db, { playerId: P01 });
    const message = await alertMessage(sheet.id, [first.id, second.id, dismissed.id]);

    const composed = await composeAt(message.id);

    const expected = expectedAlert(sheet.id, {
      sections: [{ typeName: 'Media storm', values: { kind: 'profile', profile: AT_THRESHOLD } }],
      moreCount: 2,
      caveatKinds: ['small_sample'],
      typeNotCovered: true,
      complementaryRequest: true,
    });
    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[TEL-23] says the fact of a canceled sheet no longer holds', async () => {
    const event = await referencedEvent();
    const { sheet } = await sheetOn(event.id);
    const message = await alertMessage(sheet.id, [event.id]);
    await db
      .update(alertSheets)
      .set({ status: 'canceled', cancellationReason: 'all_events_dismissed' })
      .where(eq(alertSheets.id, sheet.id));

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
  });
});
