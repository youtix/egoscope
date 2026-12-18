import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { and, asc, eq, gt, inArray, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requestsToDo } from '@/lib/backtests';
import { createTestDatabase, games, incidents, parameterOverrides, teamSourceRefs } from '@/lib/db';
import { close, INCIDENT_KINDS, open } from '@/lib/incidents';
import { pending } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  dueDeadlineReminders,
  dueIncidentReminders,
  incidentFactMessages,
  nextReminderAt,
} from './reminders';

import type { NotificationMessageRow } from './types';
import type { Database } from '@/lib/db';
import type { IncidentKind } from '@/lib/incidents';
import type { PendingFact } from '@/lib/outbox';
import type { LeaguePlayer } from '@/lib/testing';
import type { EpochMs, FixedClock } from '@/lib/time';

// A Sunday evening of the 2026-27 season, before the next game of the league's team 1.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The defaults of notifications.reminderLeadHours, incidentRecurrenceGraceHours and
// incidentReminderDays.
const LEAD = 6 * HOUR;
const GRACE = 6 * HOUR;
const PERIOD = 3 * DAY;
// The opening of the first incident of each cycle.
const T0 = toEpochMs(Date.UTC(2026, 10, 2, 6));
const PASS = '3f1c2b9e-0d4a-4e7b-9c1f-000000000001';
const OTHER_PASS = '3f1c2b9e-0d4a-4e7b-9c1f-000000000002';
// An incident that no row holds.
const UNKNOWN_INCIDENT = 999_999;
const NOTHING = { playerId: null, game: null, passId: null };
// The statement that reads the incidents themselves, and not through a subquery.
const INCIDENTS_READ = 'from "incidents" where';
const SENT_AT = { status: 'sent', sentAt: new Date(T0), text: 'Sent.', chatId: 7 } as const;
const SENT = { ...SENT_AT, telegramMessageId: 1 };
const DISCARDED = { status: 'discarded', discardReason: 'moot' } as const;
// The kinds whose incidents go through the cycle of TEL-15, in the order of INCIDENT_KINDS.
const CYCLE_KINDS = `press_source_down collection_impossible press_source_silent quota_reached
  stats_source_unavailable stats_source_schema_changed task_not_run backup_failed
  logins_refused`.split(/\s+/u);

type Fact = Pick<PendingFact, 'kind' | 'incidentId' | 'passId' | 'createdAt'>;
type Game = Readonly<{ id: number; tipOff: number }>;

/** The instant `offset` after T0. */
const after = (offset: number) => toEpochMs(T0 + offset);
const opened = (incidentId: number, createdAt: number, passId: string | null = null): Fact => ({
  kind: 'incident_opened',
  incidentId,
  passId,
  createdAt: toEpochMs(createdAt),
});
const closed = (incidentId: number, createdAt: number): Fact => ({
  ...opened(incidentId, createdAt),
  kind: 'incident_closed',
});
const start = (ids: readonly number[], dueAt: number, passId: string | null = null) => {
  const facts = ids.map((incidentId) => ({ incidentId }));
  return { ...NOTHING, kind: 'incident_start', facts, passId, dueAt };
};
const end = (incidentId: number, dueAt: number) => ({
  ...NOTHING,
  kind: 'incident_end',
  facts: [{ incidentId }],
  dueAt,
});
const reminder = (incidentId: number, reminderNumber: number, period = PERIOD) => {
  const dueAt = T0 + reminderNumber * period;
  return { ...NOTHING, kind: 'incident_reminder', facts: [{ incidentId, reminderNumber }], dueAt };
};
/** The deadline reminder of `request` for `game`. */
const due = (request: Readonly<{ id: number; playerId: string }>, game: Game, leadMs = LEAD) => ({
  kind: 'deadline_reminder',
  facts: [{ requestId: request.id, deadlineGameId: game.id }],
  playerId: request.playerId,
  game: { gameId: game.id, tipOff: game.tipOff },
  passId: null,
  dueAt: game.tipOff - leadMs,
});
/** The incident that the first fact of a message names. */
const incidentOf = (facts: readonly object[]): unknown => Reflect.get(facts[0] ?? {}, 'incidentId');
/** A message of `messageKind` for each kind of the cycle. */
const each = (messageKind: string) => CYCLE_KINDS.map((kind) => [messageKind, kind]);
/** What `incidentFactMessages` gives when it makes no message moot. */
const only = (messages: readonly unknown[]) => ({ messages, moot: [] });

/** Fixes the clock at `instant` until the test ends. */
function pinClock(instant: number): FixedClock {
  const clock = fixedClock(toEpochMs(instant));
  onTestFinished(installFakeClock(clock));
  return clock;
}

/** Counts the statements that `db` sends from now on, and the incidents that they read. */
function statementCounter(db: Database) {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  // The rows of the reads of the incidents table, from the statement numbered `from` on.
  const incidentsRead = (from: number) =>
    query.mock.settledResults.flatMap((result, index) => {
      const isRead = index >= from && (query.mock.calls[index]?.[0] ?? '').includes(INCIDENTS_READ);
      return isRead && result.type === 'fulfilled' ? result.value.rows : [];
    }).length;
  return Object.assign(() => query.mock.calls.length, { incidentsRead });
}

describe('the reminders', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type MessageColumns = Partial<NotificationMessageRow>;
  type MessageKind = NotificationMessageRow['kind'];
  type OverrideKey = (typeof parameterOverrides.$inferInsert)['parameterKey'];
  // When an incident opened and, if it did, closed.
  type Span = readonly [number, (number | null)?];
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves the owner's value of a parameter. */
  const override = async (parameterKey: OverrideKey, value: unknown) =>
    db
      .insert(parameterOverrides)
      .values({ parameterKey, value })
      .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });

  /** Writes an incident of `kind` and `causeKey`, open over `span`. */
  async function incident(kind: IncidentKind, [from, to = null]: Span, causeKey = '7') {
    const isQuota = kind === 'quota_reached' || kind === 'quota_warning';
    const [row] = await db
      .insert(incidents)
      .values({
        kind,
        causeKey,
        status: to === null ? 'open' : 'closed',
        openedAt: new Date(from),
        closedAt: to === null ? null : new Date(to),
        ...(isQuota && { serviceRole: 'stats_source' as const }),
        ...(kind === 'quota_reached' && { quotaCauses: ['limit_reached' as const] }),
      })
      .returning({ id: incidents.id });
    assert.ok(row !== undefined);
    return row.id;
  }

  /** Writes a message of `kind` about the incident `incidentId`; gives its identifier. */
  async function about(kind: MessageKind, incidentId: number, columns: MessageColumns = {}) {
    const message = await insertNotificationMessage(db, { overrides: { kind, ...columns } });
    await insertMessageFact(db, { message, overrides: { incidentId } });
    return message.id;
  }
  /** Writes the first reminder of the incident `incidentId`. */
  async function firstReminder(incidentId: number, columns: MessageColumns) {
    const kind = 'incident_reminder';
    const message = await insertNotificationMessage(db, { overrides: { kind, ...columns } });
    await insertMessageFact(db, { message, overrides: { incidentId, reminderNumber: 1 } });
  }
  /** A digest that groups messages. */
  async function digest(columns: MessageColumns) {
    const overrides = { kind: 'pass_digest' as const, ...columns };
    const { id } = await insertNotificationMessage(db, { overrides });
    return id;
  }
  /** The deadline reminders due at each of `instants`. */
  const dueAt = async (...instants: readonly number[]) =>
    Promise.all(instants.map(async (instant) => dueDeadlineReminders(db, toEpochMs(instant))));
  /** The incident reminders due at each of `instants`. */
  const remindersAt = async (...instants: readonly EpochMs[]) =>
    Promise.all(instants.map(async (instant) => dueIncidentReminders(db, instant)));

  /** The league's team 1, and the first two games it plays after NOW. */
  async function league() {
    // The type that the factory's requests ask.
    await insertEventType(db);
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    assert.ok(team !== undefined);
    const ofTeam = or(eq(games.homeTeamId, team.id), eq(games.awayTeamId, team.id));
    const ahead = gt(games.scheduledStartAt, new Date(NOW));
    const [first, second] = await db
      .select({ id: games.id, startAt: games.scheduledStartAt })
      .from(games)
      .where(and(ofTeam, eq(games.status, 'scheduled'), ahead))
      .orderBy(asc(games.scheduledStartAt))
      .limit(2);
    assert.ok(first !== undefined && second !== undefined);
    return { team: team.id, game: { id: first.id, tipOff: first.startAt.getTime() }, second };
  }

  describe('the deadline reminders', () => {
    type RequestColumns = Parameters<typeof insertRequest>[1]['overrides'];
    type DeadlineKind = 'deadline_reminder' | 'deadline_changed';
    /** Follows `source` on `team` and writes a request to do for him, born of a detection. */
    async function requestOf(source: LeaguePlayer, team: number | null, columns: RequestColumns) {
      await insertPlayer(db, { source, overrides: { currentTeamId: team } });
      const overrides = { trigger: 'detection' as const, ...columns };
      return insertRequest(db, { playerId: leaguePlayerId(source), overrides });
    }
    async function deadlineFact(kind: DeadlineKind, requestId: number, gameId: number) {
      const message = await insertNotificationMessage(db, { overrides: { kind } });
      const overrides = { backtestRequestId: requestId, deadlineGameId: gameId };
      await insertMessageFact(db, { message, overrides });
    }

    it('[TEL-10] reminds a request born of a detection reminderLeadHours before the tip-off of its deadline game, and at once inside the lead', async () => {
      pinClock(NOW);
      const { team, game } = await league();
      const request = await requestOf('p01', team, {});
      const [before, at] = [toEpochMs(game.tipOff - LEAD - 1), toEpochMs(game.tipOff - LEAD)];
      const expected = [due(request, game)];

      expect(await dueAt(before, at, game.tipOff - 1)).toStrictEqual([[], expected, expected]);
      expect(await nextReminderAt(db, before)).toBe(at);
      await override('notifications.reminderLeadHours', 12);
      const earlier = game.tipOff - 12 * HOUR;
      const longer = [due(request, game, 12 * HOUR)];
      expect(await dueAt(earlier - 1, earlier)).toStrictEqual([[], longer]);
    });

    it('[TEL-10] [TEL-24] reminds no deadline with the category "backtest requests" or the reminder sub-option off', async () => {
      pinClock(NOW);
      const { team, game } = await league();
      await requestOf('p01', team, {});
      const at = toEpochMs(game.tipOff - LEAD);
      const read = async () => Promise.all([dueDeadlineReminders(db, at), nextReminderAt(db, at)]);
      await override('notifications.category.backtestRequests', false);
      const withoutCategory = await read();
      await override('notifications.category.backtestRequests', true);
      await override('notifications.reminderEnabled', false);
      const withoutReminders = await read();

      expect([...withoutCategory, ...withoutReminders]).toStrictEqual([[], null, [], null]);
    });

    it('[TEL-10] [CL-TEL-05] reminds no request asked by hand, full redo, canceled or without a game ahead, and once per request and deadline game', async () => {
      pinClock(NOW);
      const { team, game, second } = await league();
      const canceled = { status: 'canceled', canceledAt: new Date(NOW) } as const;
      await requestOf('p01', team, { trigger: 'manual_action' });
      await requestOf('p02', team, { trigger: 'manual_action', kind: 'supplement' });
      await requestOf('p03', team, { kind: 'full_redo' });
      await requestOf('p04', team, canceled);
      await requestOf('p05', null, {});
      const remindedRequest = await requestOf('p06', team, { kind: 'supplement' });
      const given = await requestOf('p07', team, {});
      await deadlineFact('deadline_reminder', remindedRequest.id, second.id);
      await deadlineFact('deadline_changed', remindedRequest.id, game.id);
      await deadlineFact('deadline_reminder', given.id, game.id);
      const at = toEpochMs(game.tipOff - HOUR);

      expect(await dueDeadlineReminders(db, at)).toStrictEqual([due(remindedRequest, game)]);
      await deadlineFact('deadline_reminder', remindedRequest.id, game.id);
      expect(await dueDeadlineReminders(db, at)).toStrictEqual([]);
      expect(await nextReminderAt(db, at)).toBeNull();
    });

    it('[TEL-10] reads the reminders of 3 and of 30 requests in the same 2 statements beyond requestsToDo', async () => {
      pinClock(NOW);
      const { team, game } = await league();
      const at = toEpochMs(game.tipOff - HOUR);
      const statements = statementCounter(db);
      const count = async (from: number, to: number) => {
        for (let index = from; index < to; index += 1) {
          const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
          const displayName = `Invented Player ${String(index)}`;
          await insertPlayer(db, { overrides: { id, displayName, currentTeamId: team } });
          await insertRequest(db, { playerId: id, overrides: { trigger: 'detection' } });
        }
        const before = statements();
        await requestsToDo(db, at);
        const ofRead = statements() - before;
        const reminders = await dueDeadlineReminders(db, at);
        return [reminders.length, statements() - before - 2 * ofRead];
      };

      expect([...(await count(0, 3)), ...(await count(3, 30))]).toStrictEqual([3, 2, 30, 2]);
    });
  });

  describe('the incident cycle', () => {
    it('[TEL-15] gives one start per first opening, the same-kind starts of one pass sharing one message, and nothing for another fact', async () => {
      const a = await incident('press_source_down', [T0], '1');
      const b = await incident('press_source_down', [T0], '2');
      const c = await incident('press_source_down', [after(HOUR)], '3');
      const d = await incident('collection_impossible', [T0], '');
      const e = await incident('task_not_run', [T0], 'purge');
      const f = await incident('task_not_run', [T0], 'daily-stats');
      // An incident opened while its subject is open, as a second worker may open it.
      const g = await incident('collection_impossible', [after(HOUR), after(2 * HOUR)], '');
      const facts = [
        ...[a, d, b].map((id) => opened(id, T0, PASS)),
        opened(c, after(HOUR), OTHER_PASS),
        ...[e, f].map((id) => opened(id, T0)),
        opened(g, after(HOUR), PASS),
        opened(UNKNOWN_INCIDENT, T0, PASS),
        { ...opened(a, T0, PASS), kind: 'tracked_result_ready' } satisfies Fact,
      ];

      const ofPass = [start([a, b], T0, PASS), start([d], T0, PASS)];
      const others = [start([c], after(HOUR), OTHER_PASS), start([e], T0), start([f], T0)];
      expect(await incidentFactMessages(db, facts)).toStrictEqual(only([...ofPass, ...others]));
    });

    it('[TEL-15] [CL-TEL-08] notifies no reopening within the window and makes its pending end moot once; a reopening at the window starts anew', async () => {
      const first = await incident('press_source_down', [T0, after(DAY)]);
      const second = await incident('press_source_down', [after(DAY + HOUR), after(2 * DAY)]);
      const third = await incident('press_source_down', [after(2 * DAY + GRACE - 1)]);
      await about('incident_start', first, SENT);
      await about('incident_end', first, DISCARDED);
      await firstReminder(first, {});
      const secondEnd = await about('incident_end', second);
      const other = await incident('press_source_silent', [T0, after(DAY)]);
      const otherAgain = await incident('press_source_silent', [after(DAY + HOUR)]);
      const otherEnd = await about('incident_end', other, { status: 'deferred' });
      const elsewhere = await incident('backup_failed', [T0, after(DAY)]);
      await about('incident_end', elsewhere);
      const late = await incident('backup_failed', [after(DAY + GRACE)]);
      const reopenings = [second, otherAgain].map((id) => opened(id, after(DAY + HOUR)));
      const rest = [opened(third, after(2 * DAY + GRACE - 1)), opened(late, after(DAY + GRACE))];
      const moot = [secondEnd, otherEnd];
      const expected = { messages: [start([late], after(DAY + GRACE))], moot };

      expect(await incidentFactMessages(db, [...reopenings, ...rest])).toStrictEqual(expected);
    });

    it('[TEL-15] [CL-TEL-08] ends a cycle whose start was sent when its last incident closes, due once the window has passed', async () => {
      const [kind, cause] = ['stats_source_unavailable', 'not_answering'] as const;
      const closedAt = after(DAY);
      const first = await incident(kind, [T0, closedAt], cause);
      const last = await incident(kind, [after(DAY + 1), after(2 * DAY)], cause);
      await about('incident_start', first, SENT);
      const alone = await incident(kind, [T0, closedAt], 'source_late');
      const groupedIntoMessageId = await digest(SENT);
      await about('incident_start', alone, { status: 'grouped', groupedIntoMessageId });
      const lastClosed = closed(last, after(2 * DAY));
      const facts = [closed(first, closedAt), closed(alone, closedAt), lastClosed];
      const ends = [end(alone, after(DAY + GRACE)), end(last, after(2 * DAY + GRACE))];

      expect(await incidentFactMessages(db, facts)).toStrictEqual(only(ends));
    });

    it('[TEL-15] gives no end when the start was not sent: pending, discarded, or grouped into a digest not sent or gone', async () => {
      const grouped = { status: 'grouped' } as const;
      const unsent = { ...grouped, groupedIntoMessageId: await digest({}) };
      const starts = [{}, { status: 'deferred' } as const, DISCARDED, unsent, grouped];
      const facts: Fact[] = [];
      for (const [index, columns] of starts.entries()) {
        const id = await incident('backup_failed', [T0, after(DAY)], `cause ${String(index)}`);
        await about('incident_start', id, columns);
        facts.push(closed(id, after(DAY)));
      }
      // A reminder sent is no start sent.
      const remindedOnly = await incident('backup_failed', [T0, after(DAY)], 'reminded');
      await about('incident_start', remindedOnly);
      await firstReminder(remindedOnly, SENT);
      const sent = await incident('backup_failed', [T0, after(DAY)], 'sent');
      await about('incident_start', sent, SENT);
      facts.push(closed(remindedOnly, after(DAY)), closed(sent, after(DAY)));
      const expected = only([end(sent, after(DAY + GRACE))]);

      expect(await incidentFactMessages(db, facts)).toStrictEqual(expected);
    });

    it('[TEL-15] [TEL-24] respects the incident-end sub-option and the incidents category, and makes a pending end moot whatever they say', async () => {
      const ended = await incident('logins_refused', [T0, after(DAY)], '');
      await about('incident_start', ended, SENT);
      const before = await incident('task_not_run', [T0, after(DAY)], 'purge');
      const moot = [await about('incident_end', before)];
      const reopened = await incident('task_not_run', [after(DAY + HOUR)], 'purge');
      const started = await incident('backup_failed', [after(DAY + HOUR)]);
      const reopenings = [opened(reopened, after(DAY + HOUR)), opened(started, after(DAY + HOUR))];
      const other = { ...closed(ended, after(DAY)), kind: 'tracked_result_ready' } satisfies Fact;
      const messagesOf = async () =>
        incidentFactMessages(db, [closed(ended, after(DAY)), other, ...reopenings]);
      const endMessage = end(ended, after(DAY + GRACE));
      const startMessage = start([started], after(DAY + HOUR));

      expect(await messagesOf()).toStrictEqual({ messages: [endMessage, startMessage], moot });
      await override('notifications.incidentEnd', false);
      expect(await messagesOf()).toStrictEqual({ messages: [startMessage], moot });
      await override('notifications.incidentEnd', true);
      await override('notifications.category.incidents', false);
      expect(await messagesOf()).toStrictEqual({ messages: [], moot });
    });

    it('[TEL-15] [CL-TEL-08] tells cycles apart by kind and cause, and follows incidentRecurrenceGraceHours', async () => {
      await override('notifications.incidentRecurrenceGraceHours', 1);
      const [reopenAt, closedAt] = [after(DAY + HOUR / 2), after(2 * DAY)];
      const anew = after(2 * DAY + HOUR);
      const first = await incident('press_source_down', [T0, after(DAY)], '1');
      await about('incident_start', first, SENT);
      const otherSource = await incident('press_source_down', [reopenAt], '2');
      const otherKind = await incident('press_source_silent', [reopenAt], '1');
      const within = await incident('press_source_down', [reopenAt, closedAt], '1');
      const later = await incident('press_source_down', [anew], '1');
      const reopenings = [otherSource, otherKind, within].map((id) => opened(id, reopenAt));
      const facts = [...reopenings, closed(within, closedAt), opened(later, anew)];

      const starts = [start([otherSource], reopenAt), start([otherKind], reopenAt)];
      const expected = only([...starts, end(within, anew), start([later], anew)]);
      expect(await incidentFactMessages(db, facts)).toStrictEqual(expected);
    });
  });

  describe('the incident reminders', () => {
    it('[TEL-15] reminds an open cycle whose start was sent every incidentReminderDays, numbered from 1, once each', async () => {
      const purge = await incident('task_not_run', [T0], 'purge');
      await about('incident_start', purge, SENT);
      const given = await incident('task_not_run', [T0], 'daily-stats');
      await about('incident_start', given, SENT);
      await firstReminder(given, SENT);
      const [before, at, later] = [after(PERIOD - 1), after(PERIOD), after(PERIOD + DAY)];
      const [first, second] = [[reminder(purge, 1)], [reminder(purge, 2), reminder(given, 2)]];

      expect(await remindersAt(before, at, later)).toStrictEqual([[], first, first]);
      const nextAt = [await nextReminderAt(db, before), await nextReminderAt(db, later)];
      expect(nextAt).toStrictEqual([at, at]);
      await firstReminder(purge, {});
      expect(await remindersAt(later, after(2 * PERIOD))).toStrictEqual([[], second]);
      expect(await nextReminderAt(db, later)).toBe(after(2 * PERIOD));
    });

    it('[TEL-15] [CL-TEL-08] goes on from the first opening after a reopening, and skips a reminder that fell while the cycle was closed', async () => {
      // The reopening is written first: a cycle follows the openings, not the rows.
      await incident('backup_failed', [after(PERIOD + HOUR)], 'a');
      const skipped = await incident('backup_failed', [T0, after(PERIOD - HOUR)], 'a');
      await about('incident_start', skipped, SENT);
      const continued = await incident('backup_failed', [T0, after(DAY)], 'b');
      const reopened = await incident('backup_failed', [after(DAY + HOUR)], 'b');
      await about('incident_start', continued, SENT);
      // A start of its own, as if the window was narrower then: the cycle keeps one series.
      await about('incident_start', reopened, SENT);
      // Closed at the very instant of reminder 1, or opened again at it.
      const closedThen = await incident('backup_failed', [T0, after(PERIOD)], 'c');
      await incident('backup_failed', [after(PERIOD + HOUR)], 'c');
      const openedThen = await incident('backup_failed', [T0, after(PERIOD - HOUR)], 'd');
      await incident('backup_failed', [after(PERIOD)], 'd');
      await about('incident_start', closedThen, SENT);
      await about('incident_start', openedThen, SENT);
      const first = [reminder(continued, 1), reminder(openedThen, 1)];
      const second = [skipped, continued, closedThen, openedThen].map((id) => reminder(id, 2));

      expect(await dueIncidentReminders(db, after(PERIOD + 2 * HOUR))).toStrictEqual(first);
      await firstReminder(continued, SENT);
      expect(await dueIncidentReminders(db, after(2 * PERIOD))).toStrictEqual(second);
    });

    it('[TEL-15] [TEL-24] reminds no unsent start nor closed cycle, nothing with the incidents category off, and follows incidentReminderDays', async () => {
      const unsent = await incident('logins_refused', [T0], '');
      await about('incident_start', unsent);
      const ended = await incident('backup_failed', [T0, after(PERIOD + HOUR)]);
      await about('incident_start', ended, SENT);
      // A later cycle of its subject, open now but not then.
      await incident('backup_failed', [after(2 * PERIOD)]);
      const stillOpen = await incident('press_source_down', [T0]);
      await about('incident_start', stillOpen, SENT);
      // Closed now, and alone in its subject, but open on the first day.
      const closedNow = await incident('press_source_silent', [T0, after(PERIOD + HOUR)]);
      await about('incident_start', closedNow, SENT);
      const daily = [ended, stillOpen, closedNow].map((id) => reminder(id, 1, DAY));
      const expected = [reminder(stillOpen, 1)];

      expect(await dueIncidentReminders(db, after(PERIOD + HOUR))).toStrictEqual(expected);
      await override('notifications.category.incidents', false);
      expect(await dueIncidentReminders(db, after(PERIOD))).toStrictEqual([]);
      expect(await nextReminderAt(db, after(PERIOD))).toBeNull();
      await override('notifications.category.incidents', true);
      await override('notifications.incidentReminderDays', 1);
      expect(await dueIncidentReminders(db, after(DAY))).toStrictEqual(daily);
    });

    it('[TEL-15] reads the starts and the reminders of 3 and of 30 incidents in the same 3 statements each, and no incident of another subject', async () => {
      const statements = statementCounter(db);
      // Closed before the reminders: another cause of the kind, and another kind of a cause.
      await incident('press_source_down', [T0, after(HOUR)], 'closed');
      await incident('backup_failed', [T0, after(HOUR)], '0');
      const facts: Fact[] = [];
      const count = async (size: number) => {
        while (facts.length < size) {
          const id = await incident('press_source_down', [T0], String(facts.length));
          await about('incident_start', id, SENT);
          facts.push(opened(id, T0));
        }
        const before = statements();
        const { messages } = await incidentFactMessages(db, facts);
        const between = statements();
        const reminders = await dueIncidentReminders(db, after(PERIOD));
        const read = statements.incidentsRead(before);
        return [messages.length, between - before, reminders.length, statements() - between, read];
      };

      // Each read gives the incidents of the facts, then those open at the reminders' instant.
      const counts = [...(await count(3)), ...(await count(30))];
      expect(counts).toStrictEqual([3, 3, 3, 3, 6, 30, 3, 30, 3, 60]);
    });
  });

  describe('the notified kinds and the export reminder', () => {
    it('[STA-38] [CL-TEL-17] notifies the cycle of TEL-15 for its kinds, the format change, the silent source and refused logins, once the export reminder, and never the warnings, the short feed or the broken link', async () => {
      const kinds = new Map<number, IncidentKind>();
      for (const kind of INCIDENT_KINDS) {
        const id = await incident(kind, [T0, after(DAY)], '');
        await about(kind === 'export_reminder' ? kind : 'incident_start', id, SENT);
        kinds.set(id, kind);
      }
      const ids = [...kinds.keys()];
      type Messages = readonly Readonly<{ kind: string; facts: readonly object[] }>[];
      const kindsOf = (messages: Messages) =>
        messages.map(({ kind, facts }) => [kind, kinds.get(Number(incidentOf(facts)))]);
      const openFacts = ids.map((id) => opened(id, T0, PASS));
      const closeFacts = ids.map((id) => closed(id, after(DAY)));

      const openings = await incidentFactMessages(db, openFacts);
      const closings = await incidentFactMessages(db, closeFacts);
      const reopen = { status: 'open', closedAt: null } as const;
      await db.update(incidents).set(reopen).where(inArray(incidents.id, ids));
      const reminders = await dueIncidentReminders(db, after(PERIOD));

      const starts = [...each('incident_start'), ['export_reminder', 'export_reminder']];
      expect(kindsOf(openings.messages)).toStrictEqual(starts);
      expect(kindsOf(closings.messages)).toStrictEqual(each('incident_end'));
      expect(kindsOf(reminders)).toStrictEqual(each('incident_reminder'));
    });

    it('[TRV-54] [CL-TRV-22] [TEL-15] gives one message per opening of the export reminder, with no reminder and no end, and one again at each new opening', async () => {
      const clock = pinClock(T0);
      const opening = { kind: 'export_reminder' } as const;
      const first = await db.transaction(async (tx) => open(tx, opening));
      assert.ok(first !== null);
      const message = { ...NOTHING, kind: 'export_reminder', facts: [{ incidentId: first }] };
      const longAfter = after(10 * PERIOD);

      const [firstFacts, expected] = [await pending(db), only([{ ...message, dueAt: T0 }])];
      expect(await incidentFactMessages(db, firstFacts)).toStrictEqual(expected);
      await about('export_reminder', first, SENT);
      const nothingLater = [await remindersAt(longAfter), await nextReminderAt(db, longAfter)];
      expect(nothingLater).toStrictEqual([[[]], null]);
      clock.advance(DAY);
      await db.transaction(async (tx) => close(tx, opening));
      clock.advance(HOUR);
      const again = await db.transaction(async (tx) => open(tx, opening));
      assert.ok(again !== null);
      const all = await pending(db);
      const later = all.filter(({ createdAt }) => createdAt > T0);
      const replayed = [opened(first, T0, PASS), opened(again, T0, PASS)];
      const facts = [{ incidentId: again }];
      const anew = { ...message, facts, dueAt: after(DAY + HOUR) };
      const ofPass = { ...message, passId: PASS, dueAt: T0 };
      const expectedAgain = only([anew, ofPass, { ...ofPass, facts }]);

      expect(await incidentFactMessages(db, [...later, ...replayed])).toStrictEqual(expectedAgain);
    });
  });
});
