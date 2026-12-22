import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  incidents,
  journalEntries,
  notificationMessages,
  telegramLinks,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertNotificationMessage,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { breakLink } from './link-break';

import type { Database } from '@/lib/db';

// Monday 21 December 2026, 09:00 UTC: the clock, an hour after the link.
const NOW = toEpochMs(Date.UTC(2026, 11, 21, 9));
const HOUR_MS = 3_600_000;
const LINKED_AT = new Date(NOW - HOUR_MS);
// The instant of the break that the caller gives, a minute before the clock's.
const AT = toEpochMs(NOW - 60_000);
const CHAT_ID = 700_000_404;
const LINKED = {
  status: 'linked',
  statusChangedAt: LINKED_AT,
  chatId: CHAT_ID,
  linkedAt: LINKED_AT,
  lastSuccessfulSendAt: LINKED_AT,
} as const;
// A deferred message that failed once already, whose failure columns the break leaves.
const FAILED_ONCE = {
  attemptCount: 1,
  firstFailureAt: LINKED_AT,
  lastFailureAt: LINKED_AT,
  lastFailureKind: 'temporary',
  lastFailureReason: 'Telegram did not answer.',
} as const;
const SENT = {
  status: 'sent',
  sentAt: LINKED_AT,
  text: 'Sent',
  chatId: CHAT_ID,
  telegramMessageId: 1,
} as const;

describe('breakLink', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  const breakAt = async () => db.transaction(async (tx) => breakLink(tx, AT));
  const linkRows = async () => db.select().from(telegramLinks);
  const messageRows = async () =>
    db
      .select({
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        attemptCount: notificationMessages.attemptCount,
        lastFailureAt: notificationMessages.lastFailureAt,
        lastFailureReason: notificationMessages.lastFailureReason,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
  const incidentRows = async () =>
    db
      .select({ kind: incidents.kind, status: incidents.status, openedAt: incidents.openedAt })
      .from(incidents);

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-37] [CL-TEL-20] breaks the link at the given instant, keeping its chat, fails every message to send or deferred but the catch-up, and opens the incident', async () => {
    await insertTelegramLink(db, { overrides: LINKED });
    const message = async (overrides: Parameters<typeof insertNotificationMessage>[1]) =>
      insertNotificationMessage(db, overrides);
    await message({ overrides: { kind: 'alert' } });
    await message({ overrides: { kind: 'alert_update', status: 'deferred', ...FAILED_ONCE } });
    await message({ overrides: { kind: 'catch_up' } });
    await message({ overrides: { kind: 'alert', ...SENT } });
    await message({ overrides: { status: 'discarded', discardReason: 'moot' } });

    expect(await breakAt()).toBe('broken');

    expect(await linkRows()).toMatchObject([
      { ...LINKED, status: 'broken', statusChangedAt: new Date(AT), rowVersion: 2 },
    ]);
    const unchanged = { attemptCount: 0, lastFailureAt: null, lastFailureReason: null };
    const { attemptCount, lastFailureAt, lastFailureReason } = FAILED_ONCE;
    expect(await messageRows()).toStrictEqual([
      { kind: 'alert', status: 'failed', ...unchanged },
      { kind: 'alert_update', status: 'failed', attemptCount, lastFailureAt, lastFailureReason },
      { kind: 'catch_up', status: 'to_send', ...unchanged },
      { kind: 'alert', status: 'sent', ...unchanged },
      { kind: 'test_message', status: 'discarded', ...unchanged },
    ]);
    expect(await incidentRows()).toStrictEqual([
      { kind: 'telegram_link_broken', status: 'open', openedAt: new Date(AT) },
    ]);
    const entries = await db.select({ key: journalEntries.messageKey }).from(journalEntries);
    expect(entries).toStrictEqual([{ key: 'incident_opened' }]);
  });

  it('[TEL-37] does nothing more on a link already broken', async () => {
    const broken = { ...LINKED, status: 'broken' } as const;
    await insertTelegramLink(db, { overrides: broken });
    await insertNotificationMessage(db, { overrides: { kind: 'alert' } });

    expect(await breakAt()).toBe('unchanged');

    expect(await linkRows()).toMatchObject([{ ...broken, rowVersion: 1 }]);
    expect(await messageRows()).toMatchObject([{ status: 'to_send' }]);
    expect(await incidentRows()).toStrictEqual([]);
  });

  it('[TEL-37] breaks nothing without a link row', async () => {
    expect(await breakAt()).toBe('unchanged');

    expect({ link: await linkRows(), incidents: await incidentRows() }).toStrictEqual({
      link: [],
      incidents: [],
    });
  });

  it.each([
    ['no linked chat', { status: 'not_linked', chatId: null, linkedAt: null }],
    ['a chat awaited', { status: 'awaiting_confirmation', chatId: null, linkedAt: null }],
  ] as const)('[TEL-37] breaks nothing with %s', async (_, link) => {
    await insertTelegramLink(db, { overrides: link });
    await insertNotificationMessage(db, { overrides: { kind: 'alert', status: 'deferred' } });

    expect(await breakAt()).toBe('unchanged');

    expect(await linkRows()).toMatchObject([{ ...link, rowVersion: 1 }]);
    expect(await messageRows()).toMatchObject([{ status: 'deferred' }]);
    expect(await incidentRows()).toStrictEqual([]);
  });
});
