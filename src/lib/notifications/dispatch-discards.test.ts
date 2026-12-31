import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, journalEntries, notificationMessages } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { discardRefused } from './dispatch-discards';

import type { Database, Transaction } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
const FAILED = {
  status: 'failed',
  attemptCount: 1,
  firstFailureAt: new Date(AT),
  lastFailureAt: new Date(AT),
  lastFailureKind: 'temporary',
} as const;
const SENT = {
  status: 'sent',
  sentAt: new Date(AT),
  text: 'Sent.',
  chatId: 700_000_001,
  telegramMessageId: 1,
} as const;
const DEFERRED = { status: 'deferred', scheduledSendAt: new Date(AT) } as const;
const INCONCLUSIVE = { verdictLevel: 'inconclusive', verdictDirection: null } as const;
const TRADE_REQUEST = 'trade-request';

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

/** The lock of the messages that the master switch refuses, whatever their number. */
const SWITCHED_OFF_LOCK: Statement = {
  query:
    'select "id", "kind", "status" from "notification_messages" where ("notification_messages"."status" in ($1, $2, $3) and "notification_messages"."kind" <> $4) order by "notification_messages"."id" asc for update',
  params: ['to_send', 'deferred', 'failed', 'link_confirmation'],
};

/** The journal entry of a message of `category` discarded. */
const discarded = (category: string) => ({
  key: 'telegram_message_discarded',
  params: { category },
});

describe('the messages that the settings refuse', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Kind = (typeof notificationMessages.$inferSelect)['kind'];
  type Overrides = Partial<typeof notificationMessages.$inferInsert>;
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Refuses what the settings refuse, and gives the statements sent on the messages. */
  async function discardStatements(): Promise<readonly Statement[]> {
    const statements: Statement[] = [];
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await discardRefused(tx);
    });
    return statements.filter(({ query }) => query.includes('"notification_messages"'));
  }
  /** Each discard entry, with the message it names, in order. */
  const namedEntries = async () =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        objectId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));
  const messageRows = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  /** Writes one message of `kind` with `overrides`, and gives its identifier. */
  const insertOne = async (kind: Kind, overrides: Overrides = {}) => {
    const message = await insertNotificationMessage(db, { overrides: { kind, ...overrides } });
    return message.id;
  };

  /** Writes a message of each of `kinds`, with `overrides`. */
  const insertAll = async (kinds: readonly Kind[], overrides: Overrides = {}) => {
    for (const kind of kinds) {
      await insertNotificationMessage(db, { overrides: { kind, ...overrides } });
    }
  };
  const discard = async () => db.transaction(async (tx) => discardRefused(tx));
  /** Each message's kind, status and discard reason, in order. */
  const rows = async () => {
    const messages = await db
      .select({
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        reason: notificationMessages.discardReason,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
    return messages.map(({ kind, status, reason }) => [kind, status, reason]);
  };
  const journal = async () =>
    db
      .select({ key: journalEntries.messageKey, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));
  /**
   * An alert of a sheet of its own, whose verdict at issue is `verdict`, with an inconclusive
   * trend or an inconclusive later section when `inconclusive` names one.
   */
  async function alertOf(
    verdict: Partial<typeof INCONCLUSIVE> = {},
    inconclusive: 'trend' | 'later' | null = null,
  ) {
    const { id: playerId } = await insertPlayer(db);
    const sheet = await insertAlertSheet(db, { playerId });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides: verdict });
    if (inconclusive === 'trend') {
      const trend = { ...INCONCLUSIVE, kind: 'trend' } as const;
      await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides: trend });
    } else if (inconclusive === 'later') {
      const overrides = { kind: 'later_event', eventTypeId: TRADE_REQUEST } as const;
      const later = await insertSheetSection(db, { alertSheetId: sheet.id, overrides });
      await insertSheetSnapshot(db, { owner: { sectionId: later.id }, overrides: INCONCLUSIVE });
    }
    const message = await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.id } });
  }

  it('[TEL-16] [TEL-25] [TEL-26] [CL-TEL-20] discards every message not sent but the link confirmation as notifications_suspended while the master switch is off, journaling those to send or deferred of a category', async () => {
    await insertAll(['alert', 'pass_digest', 'link_confirmation', 'test_message']);
    await insertAll(['incident_start'], { status: 'deferred', scheduledSendAt: new Date(AT) });
    await insertAll(['new_type_proposal', 'catch_up'], FAILED);
    await insertAll(['alert'], SENT);
    await setOwnerParam(db, 'notifications.enabled', false);
    await discard();

    const suspended = ['discarded', 'notifications_suspended'];
    expect(await rows()).toStrictEqual([
      ['alert', ...suspended],
      ['pass_digest', ...suspended],
      ['link_confirmation', 'to_send', null],
      ['test_message', ...suspended],
      ['incident_start', ...suspended],
      ['new_type_proposal', ...suspended],
      ['catch_up', ...suspended],
      ['alert', 'sent', null],
    ]);
    expect(await journal()).toStrictEqual([discarded('alerts'), discarded('incidents')]);
  });

  it('[TEL-24] [TEL-26] [CA-TEL-11] [CL-TEL-20] discards as category_disabled the messages of a category or a sub-option that is off, failed and deferred ones included, the alerts whose verdict at issue is inconclusive among the alerts, and nothing else', async () => {
    const kinds: readonly Kind[] = [
      'tracked_game_result',
      'deadline_reminder',
      'backtest_request_to_do',
      'incident_end',
      'incident_start',
      'pass_digest',
    ];
    await insertAll(kinds);
    // Failed and deferred messages of a category turned off and of one left on (decision (o)(4)).
    await insertAll(['tracked_game_result', 'backtest_request_to_do'], FAILED);
    await insertAll(['deadline_reminder', 'incident_start'], DEFERRED);
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await alertOf(INCONCLUSIVE);
    await alertOf();
    // A conclusive verdict at issue, beside an inconclusive trend or a later inconclusive section.
    await alertOf({}, 'trend');
    await alertOf({}, 'later');
    await discard();
    const untouched = await rows();
    await setOwnerParam(db, 'notifications.category.trackedResults', false);
    await setOwnerParam(db, 'notifications.reminderEnabled', false);
    await setOwnerParam(db, 'notifications.incidentEnd', false);
    await setOwnerParam(db, 'notifications.inconclusiveAlerts', false);
    await discard();

    expect(untouched.map(([, status]) => status)).toStrictEqual([
      ...kinds.map(() => 'to_send'),
      'failed',
      'failed',
      'deferred',
      'deferred',
      ...Array.from({ length: 4 }, () => 'to_send'),
    ]);
    const disabled = ['discarded', 'category_disabled'];
    expect(await rows()).toStrictEqual([
      ['tracked_game_result', ...disabled],
      ['deadline_reminder', ...disabled],
      ['backtest_request_to_do', 'to_send', null],
      ['incident_end', ...disabled],
      ['incident_start', 'to_send', null],
      ['pass_digest', 'to_send', null],
      ['tracked_game_result', ...disabled],
      ['backtest_request_to_do', 'failed', null],
      ['deadline_reminder', ...disabled],
      ['incident_start', 'deferred', null],
      ['alert', ...disabled],
      ['alert', 'to_send', null],
      ['alert', 'to_send', null],
      ['alert', 'to_send', null],
    ]);
    // Each one to send or deferred is journaled, a failed one not (domain model §2.2).
    const entries = await journal();
    const categories = ['alerts', 'backtest_requests', 'incidents', 'tracked_results'];
    const counts = categories.map(
      (category) =>
        entries.filter((entry) => JSON.stringify(entry) === JSON.stringify(discarded(category)))
          .length,
    );
    expect([entries.length, counts]).toStrictEqual([5, [1, 2, 1, 1]]);
  });

  it('[TEL-25] [CL-TEL-20] leaves discarded for good what a switch turned off and on again discarded', async () => {
    await insertAll(['new_type_proposal', 'incident_start']);
    await setOwnerParam(db, 'notifications.enabled', false);
    await discard();
    await setOwnerParam(db, 'notifications.enabled', true);
    await discard();

    const suspended = ['discarded', 'notifications_suspended'];
    expect(await rows()).toStrictEqual([
      ['new_type_proposal', ...suspended],
      ['incident_start', ...suspended],
    ]);
  });

  it('locks in ascending identifier the messages that it discards, changes them by one update that names them, then journals in that order those to send or deferred', async () => {
    const ids = [
      await insertOne('new_type_proposal', DEFERRED),
      await insertOne('incident_start', FAILED),
      await insertOne('alert'),
    ];
    // Writing the first row again moves it to the end of the table, away from its identifier's
    // place.
    await db
      .update(notificationMessages)
      .set({ createdAt: new Date(AT) })
      .where(eq(notificationMessages.id, ids[0] ?? 0));
    await setOwnerParam(db, 'notifications.enabled', false);

    await expect(discardStatements()).resolves.toStrictEqual([
      SWITCHED_OFF_LOCK,
      {
        query:
          'update "notification_messages" set "status" = $1, "discard_reason" = $2 where "notification_messages"."id" in ($3, $4, $5)',
        params: ['discarded', 'notifications_suspended', ...ids],
      },
    ]);
    await expect(namedEntries()).resolves.toStrictEqual([
      { ...discarded('type_proposals'), objectId: ids[0] },
      { ...discarded('alerts'), objectId: ids[2] },
    ]);
  });

  it('sends no update and writes no entry when there is nothing to discard', async () => {
    await insertOne('alert', SENT);
    await insertOne('link_confirmation');
    await setOwnerParam(db, 'notifications.enabled', false);

    await expect(discardStatements()).resolves.toStrictEqual([SWITCHED_OFF_LOCK]);
    await expect(namedEntries()).resolves.toStrictEqual([]);
  });

  it('names in its update neither a message already sent nor the link confirmation, which keep every column', async () => {
    await insertOne('alert', SENT);
    await insertOne('link_confirmation');
    const kept = await messageRows();
    const pending = await insertOne('alert');
    await setOwnerParam(db, 'notifications.enabled', false);

    const [, update] = await discardStatements();

    expect(update?.params).toStrictEqual(['discarded', 'notifications_suspended', pending]);
    await expect(messageRows()).resolves.toStrictEqual([...kept, expect.anything()]);
  });
});
