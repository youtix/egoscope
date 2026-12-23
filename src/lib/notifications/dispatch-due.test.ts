import assert from 'node:assert/strict';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, incidents, telegramLinks } from '@/lib/db';
import { emit } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertMessageFact,
  insertNotificationMessage,
  insertTelegramLink,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { nextDueAt } from './dispatch-due';

import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// A Friday, 13:00 in Paris, and the end of that night's quiet hours, 08:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const QUIET_END = toEpochMs(Date.UTC(2026, 10, 21, 7));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The defaults of notifications.retryIntervalsMinutes, catchUpIntervalMinutes and
// incidentReminderDays.
const LAST_INTERVAL = 60 * MINUTE;
const CATCH_UP_INTERVAL = 60 * MINUTE;
const REMINDER_PERIOD = 72 * HOUR;
const ATTEMPTS = 5;

/** A message that failed `count` times temporarily, the last one at `at`. */
const failedAt = (at: number, count: number) =>
  ({
    attemptCount: count,
    firstFailureAt: new Date(at),
    lastFailureAt: new Date(at),
    lastFailureKind: 'temporary',
  }) as const;

describe('the next instant of the notifications', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
  }, DATABASE_TEST_TIMEOUT_MS);

  const due = async () => nextDueAt(db, AT);
  type Options = NonNullable<Parameters<typeof insertNotificationMessage>[1]>;
  type Overrides = NonNullable<Options['overrides']>;
  const insert = async (overrides: Overrides) => insertNotificationMessage(db, { overrides });

  it('[TEL-28] [TRV-25] gives none without work, and none for a message that no chat can receive', async () => {
    const nothing = await due();
    await insert({ kind: 'alert', createdAt: new Date(AT - HOUR) });
    await insert({ kind: 'alert', status: 'failed', ...failedAt(AT - HOUR, ATTEMPTS + 1) });
    await insert({ kind: 'catch_up', createdAt: new Date(AT - HOUR) });

    expect([nothing, await due()]).toStrictEqual([null, null]);
  });

  it('[TEL-02] [TEL-20] [TEL-28] gives a pending fact and a deferred message, even while no chat is linked', async () => {
    const deferred = { status: 'deferred', scheduledSendAt: new Date(QUIET_END) } as const;
    await insert({ kind: 'alert', ...deferred });
    const atEnd = await due();
    clock.advance(-5 * MINUTE);
    await insertEventType(db);
    const fact = { kind: 'type_proposal_new', eventTypeId: MEDIA_STORM } as const;
    await db.transaction(async (tx) => emit(tx, fact));

    expect([atEnd, await due()]).toStrictEqual([QUIET_END, AT - 5 * MINUTE]);
  });

  it('[TEL-22] [TEL-35] gives a message to send at its instant, and after a temporary failure at its next retry up to the last interval', async () => {
    await insertTelegramLink(db);
    await insert({ kind: 'alert', scheduledSendAt: new Date(AT + 2 * HOUR) });
    const plannedLater = await due();
    await insert({ kind: 'alert', createdAt: new Date(AT - 2 * HOUR), ...failedAt(AT, ATTEMPTS) });
    const lastRetry = await due();
    await insert({ kind: 'alert', createdAt: new Date(AT - 2 * HOUR), ...failedAt(AT, 2) });

    expect([plannedLater, lastRetry, await due()]).toStrictEqual([
      AT + 2 * HOUR,
      AT + LAST_INTERVAL,
      AT + 5 * MINUTE,
    ]);
  });

  it('[TEL-35] gives a message to send past its last interval at its planned instant', async () => {
    await insertTelegramLink(db);
    await insert({ kind: 'alert', createdAt: new Date(AT - HOUR), ...failedAt(AT, ATTEMPTS + 1) });
    expect(await due()).toBe(AT - HOUR);
  });

  it('[TEL-22] [TEL-35] gives a message to send planned after its next retry at its planned instant, never at the retry', async () => {
    await insertTelegramLink(db);
    await insert({ kind: 'alert', scheduledSendAt: new Date(AT + 2 * HOUR), ...failedAt(AT, 2) });
    expect(await due()).toBe(AT + 2 * HOUR);
  });

  it('[TEL-36] [CL-TEL-12] gives the pending catch-up after its interval, or the one a failed message calls for at once', async () => {
    await insertTelegramLink(db, { overrides: { lastSuccessfulSendAt: new Date(AT - 3 * HOUR) } });
    await insert({ kind: 'alert', status: 'failed', ...failedAt(AT - HOUR, ATTEMPTS + 1) });
    const called = await due();
    await insert({ kind: 'catch_up', createdAt: new Date(AT - 2 * HOUR), ...failedAt(AT, 1) });

    expect([called, await due()]).toStrictEqual([AT, AT + CATCH_UP_INTERVAL]);
  });

  it('[TEL-36] [CL-TEL-12] gives a catch-up right after a send that succeeded since its failure, and a deferred catch-up when it may be tried, never at its planned instant', async () => {
    await insertTelegramLink(db, {
      overrides: { lastSuccessfulSendAt: new Date(AT - 10 * MINUTE) },
    });
    const deferred = { status: 'deferred', scheduledSendAt: new Date(AT - HOUR) } as const;
    const failed = failedAt(AT - 30 * MINUTE, 1);
    await insert({ kind: 'catch_up', createdAt: new Date(AT - 2 * HOUR), ...deferred, ...failed });
    const afterSuccess = await due();
    const earlier = { lastSuccessfulSendAt: new Date(AT - HOUR) };
    await db.update(telegramLinks).set(earlier).where(eq(telegramLinks.id, 1));

    expect([afterSuccess, await due()]).toStrictEqual([AT, AT + 30 * MINUTE]);
  });

  it('[TEL-15] gives the next reminder of an open incident, the earliest instant of all', async () => {
    await insertTelegramLink(db);
    const [row] = await db
      .insert(incidents)
      .values({ kind: 'backup_failed', causeKey: '7', status: 'open', openedAt: new Date(AT) })
      .returning({ id: incidents.id });
    assert.ok(row !== undefined);
    const sent = {
      kind: 'incident_start',
      status: 'sent',
      sentAt: new Date(AT),
      text: 'Sent.',
      chatId: 700_000_001,
      telegramMessageId: 1,
    } as const;
    const message = await insert(sent);
    await insertMessageFact(db, { message, overrides: { incidentId: row.id } });
    const reminder = await due();
    await insert({ kind: 'alert', status: 'deferred', scheduledSendAt: new Date(QUIET_END) });

    expect([reminder, await due()]).toStrictEqual([AT + REMINDER_PERIOD, QUIET_END]);
  });
});
