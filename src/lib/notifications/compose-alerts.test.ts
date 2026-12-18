import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { get } from '@/lib/alerts';
import { alertSheets, createTestDatabase, events, games, teams, teamSourceRefs } from '@/lib/db';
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
  insertSheetUpdate,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { renderMessage } from './templates';

import type { AlertData, AlertUpdateData, EventDesignation, MessageGame } from './templates/data';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// An alert and its updates composed at send time from the sheet as it stands (TEL-11,
// TEL-12, TEL-23, DSN-35): the frozen values, the live expected game, the message's events.

const BASE = 'https://egoscope.example.test';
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
  const alertMessage = async (sheetId: number, eventIds: readonly number[]) => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', playerId: P01, gameId: game.gameId },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheetId } });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: message.id, playerEventId });
    }
    return message;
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
    return composeMessage(db, messageId, at);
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

  it('[TEL-02] [TEL-11] [TEL-07] writes the frozen profile, the event by type and source, the current expected game and the absolute link of the sheet', async () => {
    const event = await referencedEvent();
    const { sheet } = await sheetOn(event.id);
    const message = await alertMessage(sheet.id, [event.id]);

    const composed = await composeAt(message.id);

    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expectedAlert(sheet.id), zone),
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

  it('[TEL-02] [TEL-06] names only the events of the message rows, never another event of the sheet', async () => {
    const named = await referencedEvent();
    const { sheet, section } = await sheetOn(named.id);
    const other = await referencedEvent();
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: other.id });
    const message = await alertMessage(sheet.id, [named.id]);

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

  it('[TEL-11] [SEN-31] [ALE-14] composes a frozen section below its threshold with no trend, or with an incomplete profile, as below the threshold and never as pending', async () => {
    const event = await referencedEvent();
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const few = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { typeNotCovered: true },
    });
    await insertSheetSnapshot(db, { owner: { sectionId: few.id }, overrides: { validCount: 3 } });
    await insertSheetEvent(db, { sectionId: few.id, playerEventId: event.id });
    const incomplete = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: INTIMATE },
    });
    await insertSheetSnapshot(db, {
      owner: { sectionId: incomplete.id },
      overrides: { historicalCount: null },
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
              values: { kind: 'below_threshold', validCount: 3, threshold: 5, trend: null },
            },
            {
              typeName: null,
              values: { kind: 'below_threshold', validCount: 7, threshold: 5, trend: null },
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

  it('[TEL-11] [TEL-19] [ALE-14] details at most the parameter number of events and sections, leaves out a dismissed event, writes each caveat once, the current expected game and the request of an uncovered type', async () => {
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
      await insertSheetSnapshot(db, { owner });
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

  describe('an update', () => {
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

    it('[TEL-12] [CL-TEL-21] writes a change of expected game from its two entries with its reason', async () => {
      const event = await referencedEvent();
      const sheet = await insertAlertSheet(db, { playerId: P01 });
      const from = await insertExpectedGame(db, {
        alertSheetId: sheet.id,
        gameId: game.gameId,
        overrides: {
          state: 'superseded',
          supersededAt: new Date(NOW),
          supersessionReason: 'postponed',
        },
      });
      const later = await teamOneGameOn(db, LATER_GAME_DAY);
      const to = await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: later.gameId });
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
      const previousGame = { ...expectedEntry(game, GAME_DAY), opponentName };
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
});
