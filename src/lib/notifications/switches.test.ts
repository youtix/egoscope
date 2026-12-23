import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { and, asc, eq, gt } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games, incidents, telegramLinks } from '@/lib/db';
import { getParams } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertRequest,
  insertTelegramLink,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  dueDeadlineReminders,
  dueIncidentReminders,
  incidentFactMessages,
  nextReminderAt,
} from './reminders';
import { canNotify, isOn, keepHeard, switchesOf } from './switches';

import type { Database } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

// A Sunday evening of the 2026-27 season, before the next game of the league.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The defaults of notifications.reminderLeadHours and incidentReminderDays.
const LEAD = 6 * HOUR;
const PERIOD = 3 * DAY;
const MASTER = 'notifications.enabled';
const REQUESTS = 'notifications.category.backtestRequests';
const INCIDENTS = 'notifications.category.incidents';
const REMINDER = 'notifications.reminderEnabled';
const SENT = { status: 'sent', sentAt: new Date(NOW), text: 'Sent.', chatId: 7 } as const;

describe('the switches of a kind', () => {
  it('[TEL-16] [TEL-24] [TEL-25] names the master switch, then the category and the sub-option of each kind', () => {
    const inconclusive = 'notifications.inconclusiveAlerts';
    expect([
      switchesOf('backtest_request_to_do'),
      switchesOf('deadline_reminder'),
      switchesOf('alert'),
      switchesOf('alert', true),
      switchesOf('alert_update', true),
      switchesOf('tracked_game_result'),
      switchesOf('new_type_proposal'),
      switchesOf('incident_end'),
      switchesOf('export_reminder'),
      switchesOf('pass_digest'),
      switchesOf('link_confirmation'),
    ]).toStrictEqual([
      [MASTER, REQUESTS],
      [MASTER, REQUESTS, REMINDER],
      [MASTER, 'notifications.category.alerts'],
      [MASTER, 'notifications.category.alerts', inconclusive],
      [MASTER, 'notifications.category.alerts'],
      [MASTER, 'notifications.category.trackedResults'],
      [MASTER, 'notifications.category.typeProposals'],
      [MASTER, INCIDENTS, 'notifications.incidentEnd'],
      [MASTER, INCIDENTS],
      [MASTER],
      [MASTER],
    ]);
  });
});

/** Counts the statements that `db` sends from now on. */
function statementCounter(db: Database): () => number {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  return () => query.mock.calls.length;
}

describe('the switches', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type SwitchKey =
    | typeof MASTER
    | typeof REQUESTS
    | typeof INCIDENTS
    | typeof REMINDER
    | 'notifications.incidentEnd';
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `value` for `key` at `instant`, the clock moved there, so that its history records it. */
  async function setAt(instant: number, key: SwitchKey, isTurnedOn: boolean) {
    clock.advance(instant - clock.now());
    await setOwnerParam(db, key, isTurnedOn);
  }
  /** Turns `key` off at `from` and on again at `to`. */
  async function offBetween(key: SwitchKey, from: number, to: number) {
    await setAt(from, key, false);
    await setAt(to, key, true);
  }

  it('[TEL-24] [TEL-25] [TEL-28] [TEL-30] lets a category be notified only with the chat linked, the master switch and the category on', async () => {
    const answers = async () => {
      const params = await getParams(db);
      return [await canNotify(db, params, INCIDENTS), isOn(params, 'incident_end')];
    };
    const unlinked = await answers();
    await insertTelegramLink(db);
    const linked = await answers();
    await setAt(NOW, 'notifications.incidentEnd', false);
    const withoutEnd = await answers();
    await setAt(NOW, INCIDENTS, false);
    const withoutCategory = await answers();
    await setAt(NOW, INCIDENTS, true);
    await setAt(NOW, MASTER, false);
    const counted = statementCounter(db);
    const params = await getParams(db);

    expect([unlinked, linked, withoutEnd, withoutCategory]).toStrictEqual([
      [false, true],
      [true, true],
      [true, false],
      [false, false],
    ]);
    expect([await canNotify(db, params, INCIDENTS), counted()]).toStrictEqual([false, 1]);
  });

  it('[TEL-25] [CL-TEL-20] keeps what had every switch on at its instant, from the history read once per key and instant, and nothing read when nothing changed since', async () => {
    await setAt(NOW + HOUR, MASTER, false);
    await setAt(NOW + 2 * HOUR, MASTER, true);
    const params = await getParams(db);
    const judged = (offset: number | null) =>
      offset === null ? null : { kind: 'alert' as const, at: NOW + offset };
    const items = [0, HOUR, HOUR + 1, HOUR + 1, 2 * HOUR, null];
    const count = statementCounter(db);

    const kept = await keepHeard({ db, params }, items, judged);
    const afterChanges = count();
    const unchanged = await keepHeard({ db, params }, [3 * HOUR, 4 * HOUR], judged);
    const unchangedCount = count() - afterChanges;
    const unjudged = await keepHeard({ db, params }, [HOUR], () => null);

    expect(kept).toStrictEqual([0, 2 * HOUR, null]);
    // One statement finds the changed keys; NOW reads the change after it as well (2), and
    // each of the three later instants the change before it (1), the repeated one read once.
    expect(afterChanges).toBe(1 + 2 + 1 + 1 + 1);
    expect([unchanged, unchangedCount]).toStrictEqual([[3 * HOUR, 4 * HOUR], 1]);
    expect([unjudged, count() - afterChanges - unchangedCount]).toStrictEqual([[HOUR], 0]);
  });

  /** A request born of a detection for a player of the team of the league's next game. */
  async function request() {
    await insertEventType(db);
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    const ahead = and(eq(games.status, 'scheduled'), gt(games.scheduledStartAt, new Date(NOW)));
    const [next] = await db
      .select({ team: games.homeTeamId, startAt: games.scheduledStartAt })
      .from(games)
      .where(ahead)
      .orderBy(asc(games.scheduledStartAt), asc(games.id))
      .limit(1);
    assert.ok(next !== undefined);
    await insertTelegramLink(db);
    /** Follows `source` on the team and writes a request to do for him, born of a detection. */
    const add = async (source: LeaguePlayer) => {
      await insertPlayer(db, { source, overrides: { currentTeamId: next.team } });
      // Created at the clock's instant, which the database's own clock would not give.
      const overrides = { trigger: 'detection', createdAt: new Date(clock.now()) } as const;
      return insertRequest(db, { playerId: leaguePlayerId(source), overrides });
    };
    return { dueAt: next.startAt.getTime() - LEAD, add };
  }
  /** The reminders due at `at`, and the next one's instant then. */
  const readAt = async (at: number) =>
    Promise.all([dueDeadlineReminders(db, toEpochMs(at)), nextReminderAt(db, toEpochMs(at))]);
  /** An incident of `kind` open since NOW, with the chat linked. */
  async function insertIncident(kind: 'backup_failed' | 'export_reminder') {
    await insertTelegramLink(db);
    const [row] = await db
      .insert(incidents)
      .values({ kind, causeKey: '7', status: 'open', openedAt: new Date(NOW) })
      .returning({ id: incidents.id });
    assert.ok(row !== undefined);
    return row.id;
  }
  /** An open incident whose start was sent at NOW, with the chat linked. */
  async function openIncident() {
    const id = await insertIncident('backup_failed');
    const sent = { ...SENT, kind: 'incident_start', telegramMessageId: 1 } as const;
    const message = await insertNotificationMessage(db, { overrides: sent });
    await insertMessageFact(db, { message, overrides: { incidentId: id } });
    return id;
  }

  it.each([MASTER, REQUESTS, REMINDER] as const)(
    '[TEL-10] [TEL-24] [TEL-25] [CL-TEL-20] never gives the reminder that fell due while %s was off, on again before the pass',
    async (key) => {
      const { dueAt, add } = await request();
      await add('p01');
      await offBetween(key, dueAt - HOUR, dueAt + HOUR);

      expect(await readAt(dueAt + 2 * HOUR)).toStrictEqual([[], null]);
      expect(await readAt(dueAt + LEAD - 1)).toStrictEqual([[], null]);
    },
  );

  it('[TEL-10] [TEL-25] gives the reminder when the master switch was off and on again wholly before it fell due, or before the request was created inside the lead', async () => {
    const { dueAt, add } = await request();
    await add('p01');
    await offBetween(MASTER, dueAt - 3 * HOUR, dueAt - 2 * HOUR);
    const before = await readAt(dueAt + HOUR);
    await offBetween(MASTER, dueAt - HOUR, dueAt + HOUR);
    clock.advance(HOUR);
    const late = await add('p02');
    const [due] = await readAt(dueAt + 3 * HOUR);

    expect(before[0].map(({ dueAt: at }) => at)).toStrictEqual([dueAt]);
    const ofLate = { facts: [expect.objectContaining({ requestId: late.id })] };
    expect(due).toStrictEqual([expect.objectContaining(ofLate)]);
  });

  it('[TEL-10] [TEL-28] gives once a chat is linked again the reminder that fell due while none was', async () => {
    const { dueAt, add } = await request();
    await add('p01');
    const unlinked = {
      status: 'not_linked',
      chatId: null,
      linkedAt: null,
      lastSuccessfulSendAt: null,
    } as const;
    await db.update(telegramLinks).set(unlinked).where(eq(telegramLinks.id, 1));
    const whileUnlinked = await readAt(dueAt + HOUR);
    const relinked = { status: 'linked', chatId: 7, linkedAt: new Date(NOW) } as const;
    await db.update(telegramLinks).set(relinked).where(eq(telegramLinks.id, 1));

    expect(whileUnlinked).toStrictEqual([[], null]);
    const [relinkedDue] = await readAt(dueAt + 2 * HOUR);
    expect(relinkedDue.map(({ dueAt: at }) => at)).toStrictEqual([dueAt]);
  });

  it('[TEL-15] [TEL-25] [CL-TEL-20] skips the reminder that fell due while the category was off, and gives the next of its cadence', async () => {
    const incidentId = await openIncident();
    await offBetween(INCIDENTS, NOW + PERIOD - HOUR, NOW + PERIOD + HOUR);
    const skipped = await dueIncidentReminders(db, toEpochMs(NOW + PERIOD + 2 * HOUR));
    const next = await nextReminderAt(db, toEpochMs(NOW + PERIOD + 2 * HOUR));
    const given = await dueIncidentReminders(db, toEpochMs(NOW + 2 * PERIOD));

    expect([skipped, next]).toStrictEqual([[], NOW + 2 * PERIOD]);
    expect(given.map(({ facts }) => facts)).toStrictEqual([[{ incidentId, reminderNumber: 2 }]]);
  });

  it('[TEL-15] [TEL-25] gives no export reminder whose opening fell while the master switch was off', async () => {
    const incidentId = await insertIncident('export_reminder');
    const opened = (createdAt: number) =>
      ({
        kind: 'incident_opened',
        incidentId,
        passId: null,
        createdAt: toEpochMs(createdAt),
      }) as const;
    await offBetween(MASTER, NOW + HOUR, NOW + 2 * HOUR);

    const silenced = await incidentFactMessages(db, [opened(NOW + HOUR)]);
    const heard = await incidentFactMessages(db, [opened(NOW + 2 * HOUR)]);
    expect([silenced.messages, heard.messages.map(({ kind }) => kind)]).toStrictEqual([
      [],
      ['export_reminder'],
    ]);
  });
});
