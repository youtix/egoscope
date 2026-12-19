import { createHmac, randomBytes } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequestEvents,
  createTestDatabase,
  notificationMessageEvents,
  notificationMessages,
} from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { emit, pending } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertTelegramLink,
  insertTrackedGameResult,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { results } from '@/lib/tracking';

import type { Database } from '@/lib/db';
import type { OutboxFact } from '@/lib/outbox';
import type { LeaguePlayer } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECRET_KEY = randomBytes(32);
// A Friday, 13:00 in Paris; then midnight in Paris, inside the quiet hours, and their end.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const NIGHT = toEpochMs(Date.UTC(2026, 10, 20, 23));
const QUIET_END = toEpochMs(Date.UTC(2026, 10, 21, 7));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The default of notifications.incidentRecurrenceGraceHours.
const GRACE = 6 * HOUR;
// The chat of insertTelegramLink.
const CHAT = 700_000_001;
const PROPOSED = 'proposed-type';

/** The identifier of the n-th pass of a test. */
const passOf = (n: number) => `7d4e9f3a-5c6b-4a0d-9f8e-${String(n).padStart(12, '0')}`;
const hmac = (value: string) => createHmac('sha256', SECRET_KEY).update(value).digest('hex');

/** The module and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_notification_dispatch');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', SECRET_KEY.toString('base64url'));
  return { notifications: await import('.'), wakePlan: await import('@/lib/wake-plan') };
}

describe('the dispatch', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let loaded: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  const setClock = (at: number) => {
    clock.advance(at - clock.now());
  };
  /** Runs the dispatch at `at`, its budget ending at `endsAt`. */
  const run = async (at: number, endsAt = at + MINUTE) => {
    setClock(at);
    const budget = { endsAt: toEpochMs(endsAt) };
    return loaded.notifications.dispatch({ db, now: toEpochMs(at), budget });
  };
  /** Records `facts` at the clock's instant, of the pass `passId`. */
  const emitAll = async (facts: readonly OutboxFact[], passId?: string) =>
    db.transaction(async (tx) => {
      for (const fact of facts) {
        await emit(tx, fact, passId);
      }
    });
  /** Writes a wake plan computed at `at`, with only a purge due a day later. */
  const writePlan = async (at: number) =>
    loaded.wakePlan.writePlan({
      computedAt: toEpochMs(at),
      entries: [{ task: 'purge', dueAt: toEpochMs(at + 24 * HOUR) }],
      probes: [],
    });
  const dispatchWake = async () => {
    const reading = await loaded.wakePlan.readPlan(toEpochMs(clock.now()));
    const entries = reading.ok ? reading.plan.entries : [];
    return entries.find(({ task }) => task === 'notification-dispatch')?.dueAt ?? null;
  };
  const messages = async () =>
    db
      .select({
        id: notificationMessages.id,
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        reason: notificationMessages.discardReason,
        scheduledSendAt: notificationMessages.scheduledSendAt,
        into: notificationMessages.groupedIntoMessageId,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
  const statuses = async () => {
    const rows = await messages();
    return rows.map(({ kind, status }) => [kind, status]);
  };
  /** A request of the player `source`, naming a detected event of that player. */
  async function request(source: LeaguePlayer) {
    const { id: playerId } = await insertPlayer(db, { source });
    const { id: backtestRequestId } = await insertRequest(db, { playerId });
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId });
    await db.insert(backtestRequestEvents).values({ backtestRequestId, playerEventId });
    return { fact: { kind: 'backtest_request_to_do', backtestRequestId } as const, playerEventId };
  }
  /** Two requests, each naming an event, and a proposed type. */
  async function subjects() {
    await insertEventType(db);
    await insertEventType(db, { id: PROPOSED, name: 'Proposed', status: 'proposed' });
    const requests = [await request('p01'), await request('p02')];
    const facts: readonly OutboxFact[] = [
      ...requests.map(({ fact }) => fact),
      { kind: 'type_proposal_new', eventTypeId: PROPOSED },
    ];
    return { facts, eventIds: requests.map(({ playerEventId }) => playerEventId) };
  }
  /** The events that the message rows name, by message. */
  const eventRows = async () =>
    db
      .select({
        messageId: notificationMessageEvents.messageId,
        eventId: notificationMessageEvents.playerEventId,
      })
      .from(notificationMessageEvents)
      .orderBy(asc(notificationMessageEvents.playerEventId));

  it('[TEL-19] [CA-TEL-09] gives one pass digest for a detection pass of two backtest requests and a type proposal, and consumes its facts', async () => {
    await insertTelegramLink(db);
    const { facts, eventIds } = await subjects();
    await emitAll(facts, passOf(1));
    const outcome = await run(AT);
    const rows = await messages();
    const digest = rows.at(-1)?.id;

    expect([outcome, await pending(db)]).toStrictEqual([{ hasWorkLeft: false }, []]);
    expect(rows.map(({ kind, status, into }) => [kind, status, into])).toStrictEqual([
      ['backtest_request_to_do', 'grouped', digest],
      ['backtest_request_to_do', 'grouped', digest],
      ['new_type_proposal', 'grouped', digest],
      ['pass_digest', 'to_send', null],
    ]);
    expect(await eventRows()).toStrictEqual(
      eventIds.map((eventId) => ({ messageId: digest, eventId })),
    );
  });

  it('[TEL-20] [CA-TEL-09] [CL-TEL-31] defers what a pass gives in the quiet hours, pulls the wake plan to their end, then groups it into one quiet-hours digest', async () => {
    await insertTelegramLink(db);
    const { facts, eventIds } = await subjects();
    setClock(NIGHT);
    await emitAll(facts.slice(0, 2), passOf(1));
    await emitAll(facts.slice(2), passOf(2));
    await writePlan(NIGHT);
    await run(NIGHT);
    const night = await messages();
    const wake = await dispatchWake();
    await run(QUIET_END - 1);
    const unchanged = await statuses();
    await run(QUIET_END);
    const rows = await messages();
    const digest = rows.at(-1)?.id;

    expect(night.map(({ status, scheduledSendAt }) => [status, scheduledSendAt])).toStrictEqual(
      Array.from({ length: 3 }, () => ['deferred', new Date(QUIET_END)]),
    );
    expect([wake, unchanged.map(([, status]) => status)]).toStrictEqual([
      QUIET_END,
      ['deferred', 'deferred', 'deferred'],
    ]);
    expect(rows.map(({ kind, status, into }) => [kind, status, into])).toStrictEqual([
      ['backtest_request_to_do', 'grouped', digest],
      ['backtest_request_to_do', 'grouped', digest],
      ['new_type_proposal', 'grouped', digest],
      ['quiet_hours_digest', 'to_send', null],
    ]);
    expect(await eventRows()).toStrictEqual(
      eventIds.map((eventId) => ({ messageId: digest, eventId })),
    );
  });

  it('[TEL-17] creates nothing on a rerun, for a fact recorded again, or for a fact that a message carries already', async () => {
    await insertTelegramLink(db);
    const { facts } = await subjects();
    await emitAll(facts.slice(0, 1), passOf(1));
    await run(AT);
    await run(AT + MINUTE);
    await emitAll(facts.slice(0, 1), passOf(2));
    const carried = await insertNotificationMessage(db, {
      overrides: { kind: 'new_type_proposal', status: 'discarded', discardReason: 'moot' },
    });
    await insertMessageFact(db, { message: carried, overrides: { eventTypeId: PROPOSED } });
    await emitAll(facts.slice(2), passOf(3));
    await run(AT + 2 * MINUTE);

    expect(await statuses()).toStrictEqual([
      ['backtest_request_to_do', 'to_send'],
      ['new_type_proposal', 'discarded'],
    ]);
    expect(await pending(db)).toStrictEqual([]);
  });

  it('[TEL-24] [TEL-26] [CA-TEL-11] gives no message of a tracked result while its category is off, and the result stays in the app', async () => {
    await insertTelegramLink(db);
    await insertEventType(db);
    await setOwnerParam(db, 'notifications.category.trackedResults', false);
    const { id: playerId } = await insertPlayer(db);
    const tracked = await insertDetectedTrackedCase(db, { playerId });
    const result = await insertTrackedGameResult(db, { trackedCaseId: tracked.id });
    await emitAll([{ kind: 'tracked_result_ready', lot2SubjectId: result.id }], passOf(1));
    await run(AT);

    expect([await messages(), await pending(db)]).toStrictEqual([[], []]);
    const shown = await results(db, { resultIds: [result.id] });
    expect(shown.map(({ caseId }) => caseId)).toStrictEqual([tracked.caseId]);
  });

  it('[TEL-28] consumes the facts while no chat is linked and creates nothing, then or once linked', async () => {
    await insertEventType(db);
    await emitAll([{ kind: 'type_proposal_new', eventTypeId: MEDIA_STORM }], passOf(1));
    await run(AT);
    const unlinked = [await messages(), await pending(db)];
    await insertTelegramLink(db);
    await run(AT + MINUTE);

    expect([unlinked, await messages()]).toStrictEqual([[[], []], []]);
  });

  it('[TEL-25] [TEL-26] [CL-TEL-20] discards first what the master switch turned off left, consumes the facts of the suspension, and sends none of them once it is on again', async () => {
    await insertTelegramLink(db);
    await insertEventType(db);
    await insertNotificationMessage(db, { overrides: { kind: 'new_type_proposal' } });
    await setOwnerParam(db, 'notifications.enabled', false);
    await emitAll([{ kind: 'type_proposal_new', eventTypeId: MEDIA_STORM }], passOf(1));
    await run(AT);
    await setOwnerParam(db, 'notifications.enabled', true);
    await run(AT + MINUTE);

    const rows = await messages();
    expect(rows.map(({ status, reason }) => [status, reason])).toStrictEqual([
      ['discarded', 'notifications_suspended'],
    ]);
    expect(await pending(db)).toStrictEqual([]);
  });

  it('[TEL-15] [CA-TEL-16] [CL-TEL-08] sends nothing more for a press source down and notified that fails again, and one end once it has worked for the recurrence delay', async () => {
    await insertTelegramLink(db);
    const source = await insertPressSource(db);
    const cause = { kind: 'press_source_down', pressSourceId: source.id } as const;
    const step = async (n: number, change: typeof open | typeof close) => {
      setClock(AT + n * 10 * MINUTE);
      await db.transaction(async (tx) => change(tx, cause, passOf(n)));
      await writePlan(AT + n * 10 * MINUTE);
      return run(AT + n * 10 * MINUTE);
    };
    await step(0, open);
    const sent = {
      status: 'sent',
      sentAt: new Date(AT),
      text: 'Sent.',
      chatId: CHAT,
      telegramMessageId: 1,
    } as const;
    await db.update(notificationMessages).set(sent).where(eq(notificationMessages.id, 1));
    await step(1, open);
    const afterRetry = await statuses();
    await step(2, close);
    const firstEnd = await dispatchWake();
    await step(3, open);
    await step(4, close);

    expect(afterRetry).toStrictEqual([['incident_start', 'sent']]);
    expect(firstEnd).toBe(AT + 20 * MINUTE + GRACE);
    const rows = await messages();
    expect(
      rows.map(({ kind, status, reason, scheduledSendAt }) => [
        kind,
        status,
        reason,
        scheduledSendAt,
      ]),
    ).toStrictEqual([
      ['incident_start', 'sent', null, null],
      ['incident_end', 'discarded', 'moot', new Date(AT + 20 * MINUTE + GRACE)],
      ['incident_end', 'to_send', null, new Date(AT + 40 * MINUTE + GRACE)],
    ]);
    expect(await dispatchWake()).toBe(AT + 40 * MINUTE + GRACE);
  });

  it('[TEL-15] [CA-TEL-19] [CL-COL-05] gives one message when every active source fails and the collection is impossible, however many runs fail, and one for a silent source', async () => {
    await insertTelegramLink(db);
    const source = await insertPressSource(db);
    const impossible = { kind: 'collection_impossible' } as const;
    for (const n of [1, 2]) {
      setClock(AT + n * MINUTE);
      await db.transaction(async (tx) => open(tx, impossible, passOf(n)));
      await run(AT + n * MINUTE);
    }
    const silent = { kind: 'press_source_silent', pressSourceId: source.id } as const;
    await db.transaction(async (tx) => open(tx, silent, passOf(3)));
    await run(AT + 3 * MINUTE);

    expect(await statuses()).toStrictEqual([
      ['incident_start', 'to_send'],
      ['incident_start', 'to_send'],
    ]);
  });

  it('[TRV-25] stops between two passes once its budget ends, and says that work remains', async () => {
    await insertTelegramLink(db);
    const { facts } = await subjects();
    await emitAll(facts.slice(0, 1), passOf(1));
    await emitAll(facts.slice(2), passOf(2));
    const spent = await run(AT, AT);
    const left = await pending(db);
    const untouched = await messages();
    const finished = await run(AT, AT + 1);

    expect([spent, left.length, untouched]).toStrictEqual([{ hasWorkLeft: true }, 2, []]);
    expect([finished, await pending(db)]).toStrictEqual([{ hasWorkLeft: false }, []]);
  });

  it('[TEL-31] writes the inbound filter again when it is lost, with the linked chat only, and leaves a filter in place', async () => {
    await run(AT);
    const unlinked = await loaded.wakePlan.readInboundFilter();
    await insertTelegramLink(db);
    await loaded.wakePlan.writeInboundFilter({ linkedChat: null, pendingCode: hmac('kept') });
    await run(AT + MINUTE);
    const kept = await loaded.wakePlan.readInboundFilter();
    // A fresh runtime cache, which holds no filter.
    vi.stubGlobal(PROCESS_FAKE, undefined);
    loaded = await load();
    await run(AT + 2 * MINUTE);

    expect([unlinked, kept]).toStrictEqual([
      { ok: true, filter: { linkedChat: null, pendingCode: null } },
      { ok: true, filter: { linkedChat: null, pendingCode: hmac('kept') } },
    ]);
    expect(await loaded.wakePlan.readInboundFilter()).toStrictEqual({
      ok: true,
      filter: { linkedChat: hmac(String(CHAT)), pendingCode: null },
    });
  });
});
