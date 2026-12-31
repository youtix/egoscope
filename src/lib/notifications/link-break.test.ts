import { asc, eq } from 'drizzle-orm';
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

import type { Database, Transaction } from '@/lib/db';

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

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `tx` sends from now on, as its query logger receives it. */
function recordStatements(tx: Transaction, statements: Statement[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** The lock of the link, then that of the messages that the break fails. */
const LINK_LOCK = {
  query: expect.stringMatching(/^select .* from "telegram_links" for update$/u) as unknown,
  params: [],
};
const MESSAGES_LOCK: Statement = {
  query:
    'select "id", "kind" from "notification_messages" where ("notification_messages"."status" in ($1, $2) and "notification_messages"."kind" <> $3) order by "notification_messages"."id" asc for update',
  params: ['to_send', 'deferred', 'catch_up'],
};

describe('breakLink', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Overrides = Parameters<typeof insertNotificationMessage>[1];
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

  /** Breaks the link, and gives the statements that lock a row of it or touch a message. */
  async function breakStatements(): Promise<readonly Statement[]> {
    const statements: Statement[] = [];
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await breakLink(tx, AT);
    });
    return statements.filter(({ query }) =>
      /from "telegram_links"|"notification_messages"/u.test(query),
    );
  }
  /** Each journal entry, with the message it names, in order. */
  const journal = async () =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        objectId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
  const insert = async (overrides: NonNullable<NonNullable<Overrides>['overrides']>) => {
    const message = await insertNotificationMessage(db, { overrides });
    return message.id;
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-37] [CL-TEL-20] breaks the link at the given instant, keeping its chat, fails every message to send or deferred but the catch-up, and opens the incident', async () => {
    await insertTelegramLink(db, { overrides: LINKED });
    const message = async (overrides: Overrides) => insertNotificationMessage(db, overrides);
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
    const entries = await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    expect(entries).toStrictEqual([
      { key: 'telegram_message_failed' },
      { key: 'telegram_message_failed' },
      { key: 'incident_opened' },
    ]);
  });

  it('locks the link, then the messages that it fails in ascending identifier, before its one update, which names them and not the catch-up', async () => {
    await insertTelegramLink(db, { overrides: LINKED });
    const deferred = await insert({ kind: 'alert', status: 'deferred' });
    const toSend = await insert({ kind: 'alert_update' });
    await insert({ kind: 'catch_up' });
    // Writing the first row again moves it to the end of the table, away from its identifier's
    // place.
    await db
      .update(notificationMessages)
      .set({ isUrgent: true })
      .where(eq(notificationMessages.id, deferred));

    await expect(breakStatements()).resolves.toStrictEqual([
      LINK_LOCK,
      MESSAGES_LOCK,
      {
        query:
          'update "notification_messages" set "status" = $1 where "notification_messages"."id" in ($2, $3)',
        params: ['failed', deferred, toSend],
      },
    ]);
  });

  it('sends no update of the messages when none is pending', async () => {
    await insertTelegramLink(db, { overrides: LINKED });
    await insert({ kind: 'alert', ...SENT });
    await insert({ kind: 'catch_up' });

    await expect(breakStatements()).resolves.toStrictEqual([LINK_LOCK, MESSAGES_LOCK]);
  });

  it('[TEL-34] journals each message that it fails, in ascending identifier, by its category or its kind, before it opens the incident, and none that had failed', async () => {
    await insertTelegramLink(db, { overrides: LINKED });
    const result = await insert({ kind: 'tracked_game_result', status: 'deferred' });
    const digest = await insert({ kind: 'pass_digest' });
    const alert = await insert({ kind: 'alert' });
    const failed = await insert({ kind: 'alert', ...FAILED_ONCE, status: 'failed' });
    const messages = async () =>
      db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
    const stored = await messages();
    const before = stored.at(-1);

    const statements = await breakStatements();

    expect(statements.at(2)?.params).toStrictEqual(['failed', result, digest, alert]);
    const after = await messages();
    expect(after.map(({ id, status }) => [id, status])).toStrictEqual(
      [result, digest, alert, failed].map((id) => [id, 'failed']),
    );
    expect(after.at(-1)).toStrictEqual(before);
    await expect(journal()).resolves.toStrictEqual([
      {
        key: 'telegram_message_failed',
        params: { category: 'tracked_results' },
        objectId: result,
      },
      {
        key: 'telegram_service_message_failed',
        params: { message: 'pass_digest' },
        objectId: digest,
      },
      { key: 'telegram_message_failed', params: { category: 'alerts' }, objectId: alert },
      expect.objectContaining({ key: 'incident_opened' }),
    ]);
  });

  it('[TEL-37] [TEL-34] does nothing more on a link already broken', async () => {
    const broken = { ...LINKED, status: 'broken' } as const;
    await insertTelegramLink(db, { overrides: broken });
    await insertNotificationMessage(db, { overrides: { kind: 'alert' } });

    expect(await breakAt()).toBe('unchanged');

    expect(await linkRows()).toMatchObject([{ ...broken, rowVersion: 1 }]);
    expect(await messageRows()).toMatchObject([{ status: 'to_send' }]);
    expect(await incidentRows()).toStrictEqual([]);
    await expect(journal()).resolves.toStrictEqual([]);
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
