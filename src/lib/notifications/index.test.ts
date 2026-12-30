import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { asc, eq, gt } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequestEvents,
  backtestRequests,
  createTestDatabase,
  games,
  journalEntries,
  notificationMessages,
} from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { emit } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertCollectionRun,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
  insertTelegramLink,
  insertTrackedGameResult,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { OutboxFact } from '@/lib/outbox';
import type { LeaguePlayer } from '@/lib/testing';
import type { EpochMs, FixedClock } from '@/lib/time';

// Every message that the dispatch writes can be composed (TEL-19, TEL-20, TEL-23, CL-TEL-31):
// the real dispatch runs on emitted facts and due reminders, then `composeMessage` reads what it
// wrote, as the delivery does for each message due.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Friday 20 November 2026, 13:00 in Paris, and the start of that day's news collection.
const DAY_RUN = toEpochMs(Date.UTC(2026, 10, 20, 12));
const COLLECTION_START = toEpochMs(Date.UTC(2026, 10, 20, 11, 45));
// Saturday 21 November 2026, 06:30 in Paris, inside the quiet hours, and their end.
const NIGHT_RUN = toEpochMs(Date.UTC(2026, 10, 21, 5, 30));
const QUIET_END = toEpochMs(Date.UTC(2026, 10, 21, 7));
// Games of the league's fixture that are still to play, moved to where a scenario needs them.
const STILL_TO_PLAY = new Date(Date.UTC(2026, 10, 9));
// The tip-offs of the expected games of the sheets and of the moved deadline, weeks later.
const LATER_TIP_OFFS = [1, 2, 3].map((day) => toEpochMs(Date.UTC(2026, 11, day, 19)));
const PROPOSED = 'proposed-type';
// The chat of insertTelegramLink.
const CHAT = 700_000_001;
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;
// The content of a measured result, with its keys of tracking-and-validation.md §5.1.
const MEASURED = {
  kind: 'final',
  normalizedGap: 1,
  gapStatus: 'final',
  indicativeComparison: null,
  playerEventIds: [],
  caseStatus: 'measured',
  statusReason: null,
  category: 'no_forecast',
  recordedAfterTipOff: false,
  lateForecast: false,
  profile: {
    validCount: 8,
    meanGap: 0.38,
    rangeLow: 0.05,
    rangeHigh: 0.7,
    verdictLevel: 'possible',
    direction: 'increase',
    profileConfidence: 'medium',
    verdictChanged: false,
  },
  noBacktestYet: false,
};
// The thirteen kinds that the dispatch writes; the catch-up and the service messages are not.
const DISPATCHED_KINDS = [
  'alert',
  'alert_update',
  'backtest_request_to_do',
  'deadline_changed',
  'deadline_reminder',
  'tracked_game_result',
  'new_type_proposal',
  'incident_start',
  'incident_reminder',
  'incident_end',
  'export_reminder',
  'pass_digest',
  'quiet_hours_digest',
];

/** `value`, which a scenario has written: its absence fails the test. */
function present<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}

/** The identifier of the n-th pass of a test. */
const passOf = (n: number) => `3a9d5c81-7e2f-4b6a-9d14-${String(n).padStart(12, '0')}`;

/** A line of a digest: the words of a message's first line, linked to its screen (TEL-19). */
const line = (path: string, text: string) => `<a href="${BASE}${path}">${text}</a>`;

/** The dispatch and the composer, loaded afresh over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_notification_composition');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', randomBytes(32).toString('base64url'));
  const { dispatch } = await import('.');
  const { composeMessage } = await import('./compose');
  return { dispatch, composeMessage };
}

describe(
  'the composition of what the dispatch writes',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: FixedClock;
    let loaded: Awaited<ReturnType<typeof load>>;

    beforeEach(async () => {
      vi.stubGlobal(PROCESS_FAKE, undefined);
      clock = fixedClock(DAY_RUN);
      onTestFinished(installFakeClock(clock));
      loaded = await load();
    }, DATABASE_TEST_TIMEOUT_MS);

    const setClock = (at: number) => {
      clock.advance(at - clock.now());
    };

    /** Runs `work` on a database of its own, with a linked chat and both types of the scenarios. */
    const onFreshDatabase = async <T>(work: () => Promise<T>): Promise<T> => {
      const database = await createTestDatabase();
      db = database.db;
      try {
        await insertTelegramLink(db);
        await insertEventType(db);
        await insertEventType(db, { id: PROPOSED, name: 'Proposed', status: 'proposed' });
        return await work();
      } finally {
        await database.close();
      }
    };

    /** Runs the dispatch at `at`, its budget ending a minute later. */
    const run = async (at: EpochMs) => {
      setClock(at);
      const budget = { endsAt: toEpochMs(at + MINUTE) };
      await loaded.dispatch({ db, now: at, budget });
    };

    /** Records `facts` at the clock's instant, of the pass `passId`. */
    const emitAll = async (facts: readonly OutboxFact[], passId: string) =>
      db.transaction(async (tx) => {
        for (const fact of facts) {
          await emit(tx, fact, passId);
        }
      });

    const waiting = async () =>
      db
        .select({ id: notificationMessages.id, kind: notificationMessages.kind })
        .from(notificationMessages)
        .where(eq(notificationMessages.status, 'to_send'))
        .orderBy(asc(notificationMessages.id));

    /** Marks every message to send as sent at the clock's instant. */
    const sendAll = async () => {
      const messages = await waiting();
      for (const { id } of messages) {
        const sentAt = new Date(clock.now());
        const sent = {
          status: 'sent',
          sentAt,
          text: 'Sent.',
          chatId: CHAT,
          telegramMessageId: id,
        } as const;
        await db.update(notificationMessages).set(sent).where(eq(notificationMessages.id, id));
      }
    };

    const composeAt = async (messageId: number, at: EpochMs) =>
      db.transaction(async (tx) => loaded.composeMessage(tx, messageId, at), READ_ONLY);

    /** The kind of each message to send, and whether it composes at `at` or why it does not. */
    const outcomes = async (at: EpochMs) => {
      const composed: [string, string][] = [];
      const messages = await waiting();
      for (const { id, kind } of messages) {
        try {
          const outcome = await composeAt(id, at);
          composed.push([kind, outcome.ok ? 'composed' : outcome.error]);
        } catch (error) {
          composed.push([kind, String(error)]);
        }
      }
      return composed;
    };

    /** A detected event of the player with its reference source, which a message designates. */
    const referencedEvent = async (playerId: string) => {
      const event = await insertDetectedEvent(db, { playerId });
      const { id: pressSourceId } = await insertPressSource(db);
      const article = await insertArticle(db, {
        pressSourceId,
        overrides: { processingStatus: 'attached' },
      });
      const part = await insertArticlePart(db, {
        articleId: article.id,
        playerId,
        overrides: CLASSIFIED,
      });
      const result = await insertClassificationResult(db, { articlePartId: part.id });
      const fact = await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: ATTACHED,
      });
      await insertArticleAttachment(db, {
        articleId: article.id,
        playerEventId: event.id,
        classificationFactId: fact.id,
        overrides: { isReference: true },
      });
      return event;
    };

    /** A request to do of the player `source`, born at the clock's instant, naming its event. */
    const requestWithEvent = async (source: LeaguePlayer) => {
      const { id: playerId } = await insertPlayer(db, { source });
      const createdAt = new Date(clock.now());
      const { id: requestId } = await insertRequest(db, { playerId, overrides: { createdAt } });
      const { id: eventId } = await referencedEvent(playerId);
      await db
        .insert(backtestRequestEvents)
        .values({ backtestRequestId: requestId, playerEventId: eventId });
      return { requestId, eventId };
    };

    /** A detection pass of two requests and a type proposal, its news collection run, dispatched. */
    const detectionPass = async () => {
      setClock(DAY_RUN);
      const first = await requestWithEvent('p01');
      const second = await requestWithEvent('p02');
      const startedAt = new Date(COLLECTION_START);
      await insertCollectionRun(db, {
        overrides: { passId: passOf(1), dueAt: startedAt, startedAt, finishedAt: startedAt },
      });
      const requests = [first, second].map(({ requestId }) => ({
        kind: 'backtest_request_to_do' as const,
        backtestRequestId: requestId,
      }));
      await emitAll([...requests, { kind: 'type_proposal_new', eventTypeId: PROPOSED }], passOf(1));
      await run(DAY_RUN);
      return { first, second };
    };

    /** An alert sheet of the player on a detected event, its expected game `gameId`. */
    const sheetOf = async (source: LeaguePlayer, gameId: number) => {
      const { id: playerId } = await insertPlayer(db, { source });
      const { id: playerEventId } = await referencedEvent(playerId);
      const sheet = await insertAlertSheet(db, { playerId });
      const section = await insertSheetSection(db, { alertSheetId: sheet.id });
      await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
      await insertSheetEvent(db, { sectionId: section.id, playerEventId });
      await insertExpectedGame(db, { alertSheetId: sheet.id, gameId });
      return { playerId, sheetId: sheet.id };
    };

    /** The league's games, the first ones still to play moved to tip off at `tipOffs`. */
    const gamesAt = async (tipOffs: readonly EpochMs[]) => {
      await insertLeagueSeason(db, '2025-26');
      await insertLeagueSeason(db, '2026-27');
      const rows = await db
        .select({ id: games.id, team: games.homeTeamId })
        .from(games)
        .where(gt(games.scheduledStartAt, STILL_TO_PLAY))
        .orderBy(asc(games.scheduledStartAt), asc(games.id))
        .limit(tipOffs.length);
      for (const [index, tipOff] of tipOffs.entries()) {
        const scheduledStartAt = new Date(tipOff);
        const gameId = present(rows[index]).id;
        await db.update(games).set({ scheduledStartAt }).where(eq(games.id, gameId));
      }
      return rows;
    };

    /** A request born of a detection, whose deadline is the next game of the team `teamId`. */
    const remindedRequest = async (teamId: number | null) => {
      const team = { currentTeamId: teamId };
      const { id: playerId } = await insertPlayer(db, { source: 'p04', overrides: team });
      const overrides = { trigger: 'detection', createdAt: new Date(clock.now()) } as const;
      const { id } = await insertRequest(db, { playerId, overrides });
      return id;
    };

    /** The first journal entry of the incident, which its messages open (CL-TEL-02). */
    const journalEntryOf = async (incidentId: number) => {
      const [entry] = await db
        .select({ id: journalEntries.id })
        .from(journalEntries)
        .where(eq(journalEntries.incidentId, incidentId))
        .orderBy(asc(journalEntries.id))
        .limit(1);
      assert.ok(entry !== undefined);
      return entry.id;
    };

    /**
     * One subject of each of the eleven line kinds, two alerts among them, each fact of a pass of
     * its own, then the dispatch at `at`: two press incidents started and sent days before, one of
     * them closed at `closedAt`, the other due its reminder; a request due its reminder, its game
     * at `tipOff`.
     */
    const everyLineKind = async ({
      at,
      closedAt,
      tipOff,
    }: Readonly<{ at: EpochMs; closedAt: EpochMs; tipOff: EpochMs }>) => {
      await setOwnerParam(db, 'notifications.alertGroupingThreshold', 1);
      await setOwnerParam(db, 'notifications.maxDetailedFacts', 20);
      const [next, ...later] = await gamesAt([tipOff, ...LATER_TIP_OFFS]);
      const [first, second, third] = later.map(({ id }) => id);
      const source = await insertPressSource(db);
      setClock(at - 73 * HOUR);
      await db.transaction(async (tx) =>
        open(tx, { kind: 'press_source_down', pressSourceId: source.id }, passOf(1)),
      );
      const impossible = { kind: 'collection_impossible' } as const;
      const ended = await db.transaction(async (tx) => open(tx, impossible, passOf(2)));
      assert.ok(ended !== null);
      await run(toEpochMs(at - 65 * HOUR));
      await sendAll();
      setClock(closedAt);
      await db.transaction(async (tx) => close(tx, impossible, passOf(3)));

      setClock(at);
      const alert = await sheetOf('p01', present(first));
      const otherAlert = await sheetOf('p05', present(second));
      const added = await referencedEvent(alert.playerId);
      const update = await insertSheetUpdate(db, {
        alertSheetId: alert.sheetId,
        overrides: { playerEventId: added.id },
      });
      const request = await requestWithEvent('p07');
      const moved = await requestWithEvent('p02');
      const reminded = await remindedRequest(present(next).team);
      const { id: playerId } = await insertPlayer(db, { source: 'p06' });
      const tracked = await insertDetectedTrackedCase(db, { playerId });
      const result = await insertTrackedGameResult(db, {
        trackedCaseId: tracked.id,
        overrides: { content: MEASURED },
      });
      const facts: readonly OutboxFact[] = [
        { kind: 'alert_sheet_produced', lot2SubjectId: alert.sheetId },
        { kind: 'alert_sheet_produced', lot2SubjectId: otherAlert.sheetId },
        { kind: 'alert_sheet_updated', lot2SubjectId: update.id },
        { kind: 'backtest_request_to_do', backtestRequestId: request.requestId },
        {
          kind: 'backtest_request_deadline_changed',
          backtestRequestId: moved.requestId,
          deadlineGameId: present(third),
          playerEventId: moved.eventId,
        },
        { kind: 'tracked_result_ready', lot2SubjectId: result.id },
        { kind: 'type_proposal_new', eventTypeId: PROPOSED },
      ];
      for (const [index, fact] of facts.entries()) {
        await emitAll([fact], passOf(4 + index));
      }
      const backup = await db.transaction(async (tx) =>
        open(tx, { kind: 'backup_failed', cause: 'disk full' }, passOf(20)),
      );
      assert.ok(backup !== null);
      await db.transaction(async (tx) => open(tx, { kind: 'export_reminder' }, passOf(21)));
      await run(at);
      return {
        alert: alert.sheetId,
        otherAlert: otherAlert.sheetId,
        request: request.requestId,
        moved: moved.requestId,
        reminded,
        caseId: tracked.caseId,
        endedEntry: await journalEntryOf(ended),
        backupEntry: await journalEntryOf(backup),
      };
    };

    /** Every line kind born in the quiet hours, then released at their end. */
    const quietHours = async () => {
      const subjects = await everyLineKind({
        at: NIGHT_RUN,
        // The end falls due six hours later, at 23:30 in Paris.
        closedAt: toEpochMs(Date.UTC(2026, 10, 20, 16, 30)),
        tipOff: toEpochMs(Date.UTC(2026, 10, 21, 11)),
      });
      await run(QUIET_END);
      return subjects;
    };

    /** Every line kind born by day, each leaving alone. */
    const eachAlone = async () =>
      everyLineKind({
        at: DAY_RUN,
        closedAt: toEpochMs(DAY_RUN - HOUR),
        tipOff: toEpochMs(Date.UTC(2026, 10, 20, 16)),
      });

    it('[CA-TEL-09] [TEL-19] [CL-TEL-11] [CL-TEL-31] composes the one digest of a detection pass of two requests and a type proposal, one line and one link each, titled by its news collection', async () => {
      await onFreshDatabase(async () => {
        const { first, second } = await detectionPass();
        const messages = await waiting();
        const [digest] = messages;
        assert.ok(digest !== undefined);
        const composed = await composeAt(digest.id, DAY_RUN);

        expect(messages.map(({ kind }) => kind)).toStrictEqual(['pass_digest']);
        expect(composed.ok && composed.value.text).toBe(
          [
            '<b>Egoscope · Digest — News collection, Friday 20 November 2026, 12:45 Paris time</b>',
            line(`/backtests/${String(first.requestId)}`, 'Backtest to do — Ansel Varga'),
            line(`/backtests/${String(second.requestId)}`, 'Backtest to do — Dario Castell'),
            line(`/types/${PROPOSED}`, 'New type proposed'),
          ].join('\n'),
        );
        expect(composed.ok && composed.value.facts.map(({ holds }) => holds)).toStrictEqual([
          true,
          true,
          true,
        ]);
      });
    });

    it('[TEL-23] [CL-TEL-31] drops from a digest the line of a grouped request canceled since it was written', async () => {
      await onFreshDatabase(async () => {
        const { second } = await detectionPass();
        await db
          .update(backtestRequests)
          .set({ status: 'canceled', canceledAt: new Date(DAY_RUN) })
          .where(eq(backtestRequests.id, second.requestId));
        const [digest] = await waiting();
        const composed = await composeAt(present(digest).id, DAY_RUN);

        expect(composed.ok && composed.value.facts.map(({ holds }) => holds)).toStrictEqual([
          true,
          false,
          true,
        ]);
        expect(composed.ok && composed.value.text).not.toContain('Dario Castell');
        expect(composed.ok && composed.value.text).toContain('Backtest to do — Ansel Varga');
      });
    });

    it('[TEL-20] [TEL-19] [CL-TEL-11] [CL-TEL-31] composes the quiet-hours digest of one subject of each line kind, one line and one link each, in their order', async () => {
      await onFreshDatabase(async () => {
        const subjects = await quietHours();
        const messages = await waiting();
        const [digest] = messages;
        assert.ok(digest !== undefined);
        const composed = await composeAt(digest.id, QUIET_END);

        expect(messages.map(({ kind }) => kind)).toStrictEqual(['quiet_hours_digest']);
        expect(composed.ok && composed.value.text).toBe(
          [
            '<b>Egoscope · During quiet hours (23:00 – 08:00)</b>',
            line(`/alerts/${String(subjects.alert)}`, 'Alert — Ansel Varga'),
            line(`/alerts/${String(subjects.alert)}`, "Update — Ansel Varga's alert"),
            line(`/alerts/${String(subjects.otherAlert)}`, 'Alert — Ilias Brenner'),
            line(
              `/backtests/${String(subjects.reminded)}`,
              "Reminder — Corwin Ashgrove's backtest still to do",
            ),
            line(
              `/backtests/${String(subjects.moved)}`,
              'Backtest to do — Dario Castell, deadline changed',
            ),
            line(`/backtests/${String(subjects.request)}`, 'Backtest to do — Rafe Lindqvist'),
            line(`/cases/${String(subjects.caseId)}`, 'Results of 1 tracked game'),
            line(`/types/${PROPOSED}`, 'New type proposed'),
            line(
              `/journal?entry=${String(subjects.endedEntry)}`,
              'Incident resolved — Collection impossible',
            ),
            line(`/journal?entry=${String(subjects.backupEntry)}`, 'Incident — Backup failed'),
            line('/status', 'Incident — Export reminder'),
            line('/collection/sources', 'Incident — Press source down'),
            line('/', 'Everything is in the app'),
          ].join('\n'),
        );
      });
    });

    it('[TEL-19] [TEL-20] [CL-TEL-31] composes every message to send of the thirteen kinds that the dispatch writes, none refused', async () => {
      const composed = [
        ...(await onFreshDatabase(async () => {
          await detectionPass();
          return outcomes(DAY_RUN);
        })),
        ...(await onFreshDatabase(async () => {
          await quietHours();
          return outcomes(QUIET_END);
        })),
        ...(await onFreshDatabase(async () => {
          await eachAlone();
          return outcomes(DAY_RUN);
        })),
      ];

      expect(composed.filter(([, outcome]) => outcome !== 'composed')).toStrictEqual([]);
      expect(new Set(composed.map(([kind]) => kind))).toStrictEqual(new Set(DISPATCHED_KINDS));
    });
  },
);
