import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, notificationMessages } from '@/lib/db';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertNotificationDailyCount,
  insertNotificationMessage,
} from '@/lib/testing';
import { fixedClock, installFakeClock, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';

import { renderMessage } from './templates';

import type { ServiceMessageData } from './templates/data';
import type { Database } from '@/lib/db';

// The entry of the composition (TEL-02, TEL-07, TEL-16): a message read by its identifier,
// its links absolute on the deployment's address, the service messages, and the refusals.

const BASE = 'https://egoscope.example.test';
// A transaction that refuses any write, in which the composition must run (TEL-02).
const READ_ONLY = { accessMode: 'read only' } as const;
// What the database answers a write in a transaction that refuses any.
const READ_ONLY_REFUSAL: unknown = expect.stringContaining('read-only transaction');
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
// The day after the cap day, at whose start the sending resumes.
const NEXT_DAY = toIsoDate('2026-11-09');
const CAP_DAY = '2026-11-08';
const SENT_TODAY = 12;

/** The composer, loaded afresh with the deployment's address, or without one. */
async function load(appBaseUrl = BASE) {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', appBaseUrl);
  return import('./compose');
}

describe('the composition of a message', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;

  /** The text of the service message `data`, as the templates write it. */
  const written = (data: ServiceMessageData) => ({
    ok: true,
    value: { text: renderMessage(data, zone), facts: [] },
  });

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-02] refuses a message that no longer exists', async () => {
    const { composeMessage } = await load();

    await expect(composeMessage(db, 1, NOW)).resolves.toStrictEqual({
      ok: false,
      error: 'message_not_found',
    });
  });

  it('[TEL-07] refuses to compose without the deployment address that the links need', async () => {
    const message = await insertNotificationMessage(db);
    const { composeMessage } = await load('');

    await expect(composeMessage(db, message.id, NOW)).resolves.toStrictEqual({
      ok: false,
      error: 'app_base_url_missing',
    });
  });

  it('[TEL-16] [CL-TEL-19] [TEL-07] writes the test message as sent at the composition, with the absolute link of the settings', async () => {
    const message = await insertNotificationMessage(db);
    const { composeMessage } = await load(`${BASE}/`);

    await expect(composeMessage(db, message.id, NOW)).resolves.toStrictEqual(
      written({ kind: 'test_message', sentAt: NOW, settingsUrl: `${BASE}/settings/notifications` }),
    );
  });

  it('[TEL-16] [CL-TEL-02] writes the link confirmation and the notice of a chat no longer linked', async () => {
    const confirmation = await insertNotificationMessage(db, {
      overrides: { kind: 'link_confirmation' },
    });
    const notice = await insertNotificationMessage(db, {
      overrides: { kind: 'chat_unlinked_notice' },
    });
    const { composeMessage } = await load();

    await expect(composeMessage(db, confirmation.id, NOW)).resolves.toStrictEqual(
      written({ kind: 'link_confirmation', settingsUrl: `${BASE}/settings/notifications` }),
    );
    await expect(composeMessage(db, notice.id, NOW)).resolves.toStrictEqual(
      written({ kind: 'chat_unlinked_notice' }),
    );
  });

  it('[TEL-22] [CL-TEL-07] writes the daily cap with the count of its day, not of another, and the start of the next owner day', async () => {
    await insertNotificationDailyCount(db, { capDay: NEXT_DAY, overrides: { sentCount: 1 } });
    await insertNotificationDailyCount(db, {
      capDay: toIsoDate(CAP_DAY),
      overrides: { sentCount: SENT_TODAY },
    });
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'daily_cap_reached', capDay: CAP_DAY },
    });
    const { composeMessage } = await load();

    await expect(composeMessage(db, message.id, NOW)).resolves.toStrictEqual(
      written({
        kind: 'daily_cap_reached',
        sentCount: SENT_TODAY,
        nextDayStartsAt: startOfLocalDay(NEXT_DAY, zone),
        homeUrl: `${BASE}/`,
      }),
    );
  });

  it('[TEL-22] counts no message sent on a cap day that has no count yet', async () => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'daily_cap_reached', capDay: CAP_DAY },
    });
    const { composeMessage } = await load();

    const composed = await composeMessage(db, message.id, NOW);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'daily_cap_reached',
          sentCount: 0,
          nextDayStartsAt: startOfLocalDay(NEXT_DAY, zone),
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[TEL-02] [TEL-12] refuses an alert or an update whose fact is gone', async () => {
    const alert = await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
    const update = await insertNotificationMessage(db, { overrides: { kind: 'alert_update' } });
    const { composeMessage } = await load();

    for (const message of [alert, update]) {
      await expect(composeMessage(db, message.id, NOW)).resolves.toStrictEqual({
        ok: false,
        error: 'fact_not_found',
      });
    }
  });

  it('[TEL-02] reads nothing but the message: the composition runs in a transaction that refuses any write, which refuses a write indeed', async () => {
    const message = await insertNotificationMessage(db);
    const capped = await insertNotificationMessage(db, {
      overrides: { kind: 'daily_cap_reached', capDay: CAP_DAY },
    });
    const { composeMessage } = await load();
    const readOnly = async (messageId: number) =>
      db.transaction(async (tx) => composeMessage(tx, messageId, NOW), READ_ONLY);
    const write = async () =>
      db.transaction(
        async (tx) =>
          tx.delete(notificationMessages).where(eq(notificationMessages.id, message.id)),
        READ_ONLY,
      );

    await expect(readOnly(message.id)).resolves.toMatchObject({ ok: true });
    await expect(readOnly(capped.id)).resolves.toMatchObject({ ok: true });
    await expect(write()).rejects.toMatchObject({
      cause: { message: READ_ONLY_REFUSAL },
    });
  });
});
