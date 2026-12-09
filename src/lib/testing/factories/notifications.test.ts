import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { open } from '@/lib/incidents';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { insertDetectedEvent } from './events';
import {
  insertLinkCode,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertTelegramLink,
} from './notifications';
import { insertPlayer } from './players';
import { insertEventType } from './taxonomy';

import type { Database } from '@/lib/db';

const NOW_MS = Date.UTC(2026, 10, 26, 15);
const VALIDITY_MS = 15 * 60_000;
const now = new Date(NOW_MS);
const sha256 = (code: string) => new Uint8Array(createHash('sha256').update(code).digest());

describe('the notifications factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(toEpochMs(NOW_MS)));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('writes the link, linked now to an invented private chat, or as told', async () => {
    expect(await insertTelegramLink(db)).toMatchObject({
      id: 1,
      status: 'linked',
      statusChangedAt: now,
      chatId: 700_000_001,
      linkedAt: now,
      lastSuccessfulSendAt: null,
      inboundMode: 'webhook',
      rowVersion: 1,
    });
  });

  it('writes the link in the state it is told', async () => {
    const link = await insertTelegramLink(db, {
      overrides: { status: 'not_linked', chatId: null, linkedAt: null, inboundMode: 'polling' },
    });

    expect(link).toMatchObject({ status: 'not_linked', chatId: null, inboundMode: 'polling' });
  });

  it('writes a code issued now, valid 15 minutes, storing only the SHA-256 of its value', async () => {
    const first = await insertLinkCode(db);
    const second = await insertLinkCode(db, {
      code: 'another-code',
      overrides: { usedAt: now },
    });

    expect(first).toStrictEqual({
      id: first.id,
      codeSha256: sha256('Factory-Link-Code-0000000000000000000000000'),
      createdAt: now,
      expiresAt: new Date(NOW_MS + VALIDITY_MS),
      usedAt: null,
    });
    expect(second).toMatchObject({ codeSha256: sha256('another-code'), usedAt: now });
  });

  it('writes a test message created now, to send, or the message it is told', async () => {
    const test = await insertNotificationMessage(db);
    const alert = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'deferred', isUrgent: true },
    });

    expect(test).toMatchObject({
      kind: 'test_message',
      status: 'to_send',
      isUrgent: false,
      createdAt: now,
      sentAt: null,
      text: null,
    });
    expect(alert).toMatchObject({ kind: 'alert', status: 'deferred', isUrgent: true });
  });

  it('writes the fact of a message, of its kind, and the events it designates', async () => {
    const incidentId = await db.transaction(async (tx) =>
      open(tx, { kind: 'telegram_link_broken' }),
    );
    const message = await insertNotificationMessage(db, { overrides: { kind: 'incident_start' } });
    const player = await insertPlayer(db);
    await insertEventType(db);
    const event = await insertDetectedEvent(db, { playerId: player.id });

    const fact = await insertMessageFact(db, { message, overrides: { incidentId } });
    const designated = await insertMessageEvent(db, {
      messageId: message.id,
      playerEventId: event.id,
    });

    expect(fact).toMatchObject({
      messageId: message.id,
      messageKind: 'incident_start',
      incidentId,
      caseId: null,
    });
    expect(designated).toStrictEqual({
      id: designated.id,
      messageId: message.id,
      playerEventId: event.id,
    });
  });

  it("writes a day's sent count, none unless told", async () => {
    const day = toIsoDate('2026-11-26');

    expect(await insertNotificationDailyCount(db, { capDay: day })).toMatchObject({
      capDay: day,
      sentCount: 0,
    });
    expect(
      await insertNotificationDailyCount(db, {
        capDay: toIsoDate('2026-11-25'),
        overrides: { sentCount: 12 },
      }),
    ).toMatchObject({ sentCount: 12 });
  });
});
