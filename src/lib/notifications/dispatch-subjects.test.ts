import assert from 'node:assert/strict';

import { and, asc, eq, gt } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { backtestRequestEvents, createTestDatabase, events, games, telegramLinks } from '@/lib/db';
import { open } from '@/lib/incidents';
import { pending } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertExpectedGame,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
  insertTelegramLink,
  insertTrackedGameResult,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { draftsOf, dueReminderDrafts } from './dispatch-subjects';

import type { Draft } from './dispatch-subjects';
import type { Database } from '@/lib/db';
import type { PendingFact } from '@/lib/outbox';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const PASS = '6c3f8d2e-4b5a-4f9c-8e7d-000000000001';
const TRADE_REQUEST = 'trade-request';
// The default of notifications.reminderLeadHours.
const LEAD = 6 * 3_600_000;
// A Sunday evening of the 2026-27 season, before the next game of the league's fixture.
const SEASON_EVENING = toEpochMs(Date.UTC(2026, 10, 8, 17));
// A fact of no subject, which only a bug could record.
const NO_SUBJECT = {
  backtestRequestId: null,
  deadlineGameId: null,
  playerEventId: null,
  eventTypeId: null,
  incidentId: null,
  lot2SubjectId: null,
} as const;

/** A pending fact of `kind` of the pass PASS, recorded at AT, about `subject`. */
const factOf = (kind: PendingFact['kind'], subject: Partial<PendingFact>): PendingFact => ({
  id: 1,
  kind,
  ...NO_SUBJECT,
  passId: PASS,
  createdAt: AT,
  ...subject,
});
/** What a draft of `kind` about `fact` is, alone and due now, with `extra`. */
const expected = (kind: Draft['kind'], fact: object, extra: Partial<Draft>): Draft => ({
  kind,
  facts: [fact],
  passId: PASS,
  playerId: null,
  gameId: null,
  isLate: false,
  isInconclusive: false,
  eventIds: [],
  bornAt: AT,
  dueAt: null,
  ...extra,
});

describe('the subjects of the facts', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** What `facts` give at AT, noting in `statements` the text of every statement it sends. */
  const draftsAt = async (facts: readonly PendingFact[], statements: string[] = []) =>
    db.transaction(async (tx) => {
      const logger = {
        logQuery: (query: string) => {
          statements.push(query);
        },
      };
      Object.assign(tx._.session, { logger });
      return draftsOf(tx, facts, AT);
    });
  /** The first game of 2025-26 and 2026-27 scheduled after SEASON_EVENING, and its team. */
  async function nextGame() {
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    const ahead = and(
      eq(games.status, 'scheduled'),
      gt(games.scheduledStartAt, new Date(SEASON_EVENING)),
    );
    const [next] = await db
      .select({ id: games.id, team: games.homeTeamId, startAt: games.scheduledStartAt })
      .from(games)
      .where(ahead)
      .orderBy(asc(games.scheduledStartAt), asc(games.id))
      .limit(1);
    assert.ok(next !== undefined);
    return { id: next.id, startAt: next.startAt, team: { currentTeamId: next.team } };
  }

  it('[TEL-09] [TEL-14] [TEL-21] [TEL-38] [CL-TEL-18] names a request with its player, its deadline game when it has one, and its detected and calendar events, a deadline change with its game and the one event that moved it, and a proposal with nothing to read', async () => {
    const request = await insertRequest(db, { playerId });
    const detected = await insertDetectedEvent(db, { playerId });
    const moved = await insertDetectedEvent(db, { playerId });
    const imported = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    const attached = [detected, historical, moved].map(({ id }) => ({
      backtestRequestId: request.id,
      playerEventId: id,
    }));
    await db.insert(backtestRequestEvents).values(attached);
    const backtestRequestId = request.id;
    const changed = { backtestRequestId, deadlineGameId: 42, playerEventId: moved.id };
    const next = await nextGame();
    const { id: followed } = await insertPlayer(db, { source: 'p02', overrides: next.team });
    const createdAt = new Date(SEASON_EVENING);
    const scheduled = await insertRequest(db, { playerId: followed, overrides: { createdAt } });

    const { drafts, moot } = await draftsAt([
      factOf('backtest_request_to_do', { backtestRequestId }),
      factOf('backtest_request_deadline_changed', changed),
      factOf('type_proposal_new', { eventTypeId: 'media-storm' }),
    ]);
    // Read on the evening of its creation, the request has its player's next game as deadline.
    const ofScheduled = factOf('backtest_request_to_do', { backtestRequestId: scheduled.id });
    const withGame = await db.transaction(async (tx) =>
      draftsOf(tx, [ofScheduled], SEASON_EVENING),
    );
    expect(moot).toStrictEqual([]);
    expect(drafts).toStrictEqual([
      expected(
        'backtest_request_to_do',
        { backtestRequestId },
        { playerId, eventIds: [detected.id, moved.id] },
      ),
      expected(
        'deadline_changed',
        { backtestRequestId, deadlineGameId: 42 },
        { playerId, gameId: 42, eventIds: [moved.id] },
      ),
      expected('new_type_proposal', { eventTypeId: 'media-storm' }, {}),
    ]);
    expect(withGame.drafts).toStrictEqual([
      expected(
        'backtest_request_to_do',
        { backtestRequestId: scheduled.id },
        { playerId: followed, gameId: next.id },
      ),
    ]);
  });

  it('[TEL-11] [TEL-12] [TEL-38] [CL-TEL-31] names an alert with every event of its sheet, its current game and not a replaced one, its lateness and its verdict at issue, an update with its own event, holding the sheet first', async () => {
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await insertLeagueSeason(db, '2024-25');
    const [replaced, game] = await db
      .select({ id: games.id })
      .from(games)
      .orderBy(asc(games.id))
      .limit(2);
    const sheet = await insertAlertSheet(db, { playerId, overrides: { isLate: true } });
    const initial = await insertSheetSection(db, { alertSheetId: sheet.id });
    const owner = { sectionId: initial.id };
    await insertSheetSnapshot(db, {
      owner,
      overrides: { verdictLevel: 'inconclusive', verdictDirection: null },
    });
    const later = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST },
    });
    const playerEvents = await Promise.all(
      [1, 2].map(async () => insertDetectedEvent(db, { playerId })),
    );
    const [first = 0, second = 0] = playerEvents.map(({ id }) => id);
    await insertSheetEvent(db, { sectionId: initial.id, playerEventId: first });
    await insertSheetEvent(db, { sectionId: later.id, playerEventId: second });
    // A replaced expected game, recorded first, then the current one (ALE-15).
    const supersession = {
      state: 'superseded',
      supersededAt: new Date(AT),
      supersessionReason: 'postponed',
    } as const;
    await insertExpectedGame(db, {
      alertSheetId: sheet.id,
      gameId: replaced?.id ?? null,
      overrides: supersession,
    });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game?.id ?? null });
    const update = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: { playerEventId: second },
    });
    const bare = await insertSheetUpdate(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'late_mark_changed' },
    });
    const statements: string[] = [];

    const { drafts } = await draftsAt(
      [
        factOf('incident_opened', { incidentId: 9999 }),
        factOf('alert_sheet_produced', { lot2SubjectId: sheet.id }),
        factOf('alert_sheet_updated', { lot2SubjectId: update.id }),
        factOf('alert_sheet_updated', { lot2SubjectId: bare.id }),
      ],
      statements,
    );
    const ofSheet = { playerId, gameId: game?.id ?? null, isLate: true };
    expect(drafts).toStrictEqual([
      expected(
        'alert',
        { alertSheetId: sheet.id },
        { ...ofSheet, isInconclusive: true, eventIds: [first, second] },
      ),
      expected(
        'alert_update',
        { alertSheetUpdateId: update.id },
        { ...ofSheet, eventIds: [second] },
      ),
      expected('alert_update', { alertSheetUpdateId: bare.id }, ofSheet),
    ]);
    // The player, then the sheet once for its three facts, before any read of a subject.
    const playerLock =
      'select "id" from "followed_players" where "followed_players"."id" in ($1) order by "followed_players"."id" asc for share';
    const sheetLock =
      'select "alert_sheet_sections"."id" from "alert_sheets" inner join "alert_sheet_sections" on "alert_sheet_sections"."alert_sheet_id" = "alert_sheets"."id" where "alert_sheets"."id" in ($1) order by "alert_sheets"."id" asc, "alert_sheet_sections"."id" asc for update';
    expect(statements.filter((text) => / for (?:update|share)/u.test(text))).toStrictEqual([
      playerLock,
      sheetLock,
    ]);
    const held = statements.indexOf(sheetLock);
    const firstIncidentRead = statements.findIndex((text) => text.includes('"incidents"'));
    const firstSheetRead = statements.findIndex((text) =>
      text.includes('from "alert_sheets" inner join "followed_players"'),
    );
    expect(firstIncidentRead).toBeGreaterThan(held);
    expect(firstSheetRead).toBeGreaterThan(held);
  });

  it('[TEL-13] [TEL-38] names a tracked result with its case, its player, its measured game and the detected events of its case, never a historical one', async () => {
    await insertLeagueSeason(db, '2024-25');
    const [game] = await db.select({ id: games.id }).from(games).orderBy(asc(games.id)).limit(1);
    assert.ok(game !== undefined);
    const measured = { measuredGameId: game.id, statusReason: 'baseline_building' } as const;
    const tracked = await insertDetectedTrackedCase(db, { playerId, overrides: measured });
    const result = await insertTrackedGameResult(db, { trackedCaseId: tracked.id });
    const [event] = await db
      .select({ id: events.id })
      .from(events)
      .where(eq(events.caseId, tracked.caseId));
    assert.ok(event !== undefined);
    // A case gathers the events of its player, type and game, whatever their origin.
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
      overrides: { caseId: tracked.caseId },
    });

    const { drafts } = await draftsAt([
      factOf('tracked_result_ready', { lot2SubjectId: result.id }),
    ]);
    expect(drafts).toStrictEqual([
      expected(
        'tracked_game_result',
        { caseId: tracked.caseId },
        { playerId, gameId: game.id, eventIds: [event.id] },
      ),
    ]);
  });

  it('[TEL-02] gives nothing of a fact whose subject is gone or missing', async () => {
    const kinds = [
      'backtest_request_to_do',
      'backtest_request_deadline_changed',
      'alert_sheet_produced',
      'alert_sheet_updated',
      'tracked_result_ready',
      'type_proposal_new',
    ] as const;
    const gone = {
      backtestRequestId: 9999,
      lot2SubjectId: 9999,
      deadlineGameId: 1,
      playerEventId: 1,
    };

    const missing = await draftsAt(kinds.map((kind) => factOf(kind, {})));
    const deleted = await draftsAt(kinds.slice(0, -1).map((kind) => factOf(kind, gone)));
    expect([missing.drafts, deleted.drafts]).toStrictEqual([[], []]);
  });

  it('[TEL-15] [TEL-28] [CL-TEL-17] gives the start of an incident with the instant its fact was recorded, none of a kind never notified, and none while no chat is linked', async () => {
    await insertTelegramLink(db);
    await db.transaction(async (tx) =>
      open(tx, { kind: 'backup_failed', cause: 'disk full' }, PASS),
    );
    await db.transaction(async (tx) =>
      open(tx, { kind: 'quota_warning', serviceRole: 'language_model' }, PASS),
    );
    const facts = await pending(db);
    const [opened] = facts;

    const { drafts } = await draftsAt(facts);
    expect(drafts).toStrictEqual([
      expected('incident_start', { incidentId: opened?.incidentId, reminderNumber: null }, {}),
    ]);
    await db.update(telegramLinks).set({ status: 'broken' }).where(eq(telegramLinks.id, 1));
    const unlinked = await draftsAt(facts);
    expect(unlinked.drafts).toStrictEqual([]);
  });

  it('[TEL-10] [TEL-38] gives a deadline reminder due as a message of no pass naming the detected events of its request', async () => {
    const next = await nextGame();
    await insertTelegramLink(db);
    const { id: followed } = await insertPlayer(db, { source: 'p02', overrides: next.team });
    const overrides = { trigger: 'detection', createdAt: new Date(SEASON_EVENING) } as const;
    const request = await insertRequest(db, { playerId: followed, overrides });
    const detected = await insertDetectedEvent(db, { playerId: followed });
    const attached = { backtestRequestId: request.id, playerEventId: detected.id };
    await db.insert(backtestRequestEvents).values(attached);
    const dueAt = toEpochMs(Math.max(SEASON_EVENING, next.startAt.getTime() - LEAD));

    const drafts = await db.transaction(async (tx) => dueReminderDrafts(tx, dueAt));
    const fact = { backtestRequestId: request.id, deadlineGameId: next.id };
    expect(drafts).toStrictEqual([
      {
        ...expected('deadline_reminder', fact, { playerId: followed, gameId: next.id }),
        passId: null,
        eventIds: [detected.id],
        bornAt: null,
      },
    ]);
  });
});
