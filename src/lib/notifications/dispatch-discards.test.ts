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

import type { Database } from '@/lib/db';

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
const INCONCLUSIVE = { verdictLevel: 'inconclusive', verdictDirection: null } as const;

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
  /** An alert of a sheet of its own, whose verdict at issue is `verdict`. */
  async function alertOf(verdict: Partial<typeof INCONCLUSIVE> = {}) {
    const { id: playerId } = await insertPlayer(db);
    const sheet = await insertAlertSheet(db, { playerId });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides: verdict });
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

  it('[TEL-24] [TEL-26] [CA-TEL-11] [CL-TEL-20] discards as category_disabled the messages of a category or a sub-option that is off, the inconclusive alerts among the alerts, and nothing else', async () => {
    const kinds: readonly Kind[] = [
      'tracked_game_result',
      'deadline_reminder',
      'backtest_request_to_do',
      'incident_end',
      'incident_start',
      'pass_digest',
    ];
    await insertAll(kinds);
    await insertEventType(db);
    await alertOf(INCONCLUSIVE);
    await alertOf();
    await discard();
    const untouched = await rows();
    await setOwnerParam(db, 'notifications.category.trackedResults', false);
    await setOwnerParam(db, 'notifications.reminderEnabled', false);
    await setOwnerParam(db, 'notifications.incidentEnd', false);
    await setOwnerParam(db, 'notifications.inconclusiveAlerts', false);
    await discard();

    expect(untouched.every(([, status]) => status === 'to_send')).toBe(true);
    const disabled = ['discarded', 'category_disabled'];
    expect(await rows()).toStrictEqual([
      ['tracked_game_result', ...disabled],
      ['deadline_reminder', ...disabled],
      ['backtest_request_to_do', 'to_send', null],
      ['incident_end', ...disabled],
      ['incident_start', 'to_send', null],
      ['pass_digest', 'to_send', null],
      ['alert', ...disabled],
      ['alert', 'to_send', null],
    ]);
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
});
