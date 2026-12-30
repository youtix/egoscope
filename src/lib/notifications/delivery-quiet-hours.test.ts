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
  insertSheetUpdate,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { deferMessage, isSheetLate, judgeQuietHours } from './delivery-quiet-hours';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** An instant of November 2026 in Paris, an hour ahead of UTC then. */
const paris = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour - 1, minute));

// The default quiet hours run from 23:00 to 08:00 in Paris. A send inside them, their end, and
// two instants for the clock, later than every send and tip-off: one outside them, one inside.
const AT = paris(20, 23, 30);
const END = paris(21, 8);
const CLOCK_BY_DAY = paris(23, 12);
const CLOCK_BY_NIGHT = paris(23, 2);
const GAME_IN_THE_NIGHT = paris(21, 1, 30);
// 23:30 in Paris on the night the clocks go back, two hours ahead of UTC then, and the 08:00
// that follows, one hour ahead.
const NIGHT_OF_THE_CHANGE = toEpochMs(Date.UTC(2026, 9, 24, 21, 30));
const END_AFTER_THE_CHANGE = toEpochMs(Date.UTC(2026, 9, 25, 7));
// In New York: 22:30, a game at 06:30 the next morning, 07:00, and a noon after them.
const AT_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 21, 3, 30));
const GAME_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 21, 11, 30));
const END_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 21, 12));
const CLOCK_IN_NEW_YORK = toEpochMs(Date.UTC(2026, 10, 23, 17));
const WAITS = { isUrgent: false, untilAt: END } as const;
const LEAVES = { isUrgent: false, untilAt: null } as const;
const LEAVES_AS_URGENT = { isUrgent: true, untilAt: null } as const;

describe('the quiet hours at the send', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Row = typeof notificationMessages.$inferSelect;
  type Values = Partial<typeof notificationMessages.$inferInsert>;
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(CLOCK_BY_DAY)));
  }, DATABASE_TEST_TIMEOUT_MS);

  const message = async (kind: Row['kind'], values: Values = {}) =>
    insertNotificationMessage(db, { overrides: { kind, ...values } });
  const judge = async (held: Row, at: EpochMs, tipOff?: EpochMs) =>
    db.transaction(async (tx) => judgeQuietHours(tx, held, { at, tipOff }));
  /** Defers `held` to the end of the quiet hours under way. */
  const defer = async (held: Row) => db.transaction(async (tx) => deferMessage(tx, held, END));
  const rowOf = async ({ id }: Row) => {
    const [row] = await db
      .select()
      .from(notificationMessages)
      .where(eq(notificationMessages.id, id));
    return row;
  };
  const journal = async () =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        messageId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
  const deferredEntries = async () => {
    const entries = await journal();
    return entries.filter(({ key }) => key === 'telegram_message_deferred');
  };

  it.each([
    { name: 'at 23:30', at: AT, clock: CLOCK_BY_DAY, expected: WAITS },
    { name: 'at 23:00, their start', at: paris(20, 23), clock: CLOCK_BY_DAY, expected: WAITS },
    { name: 'at 02:00', at: paris(21, 2), clock: CLOCK_BY_DAY, expected: WAITS },
    { name: 'at 08:00, their end', at: END, clock: CLOCK_BY_NIGHT, expected: LEAVES },
    { name: 'at 22:59', at: paris(20, 22, 59), clock: CLOCK_BY_NIGHT, expected: LEAVES },
  ])(
    '[TEL-20] [CL-TEL-22] a type proposal judged $name waits for the end of the quiet hours or leaves',
    async ({ at, clock, expected }) => {
      onTestFinished(installFakeClock(fixedClock(clock)));
      const proposal = await message('new_type_proposal');

      expect(await judge(proposal, at)).toStrictEqual(expected);
    },
  );

  it('[TEL-20] a quiet-hours digest waits like any message that is not urgent', async () => {
    const digest = await message('quiet_hours_digest');

    expect(await judge(digest, AT)).toStrictEqual(WAITS);
  });

  it('[TEL-20] [CL-TEL-24] on the night the clocks go back, the wait ends at 08:00 of the new offset', async () => {
    const proposal = await message('new_type_proposal');

    expect(await judge(proposal, NIGHT_OF_THE_CHANGE)).toStrictEqual({
      isUrgent: false,
      untilAt: END_AFTER_THE_CHANGE,
    });
  });

  it('[TEL-20] nothing waits when the quiet hours start when they end', async () => {
    await setOwnerParam(db, 'notifications.quietHours', { start: '23:00', end: '23:00' });
    const proposal = await message('new_type_proposal');

    expect(await judge(proposal, AT)).toStrictEqual(LEAVES);
  });

  it('[TEL-20] [TEL-21] takes the quiet hours and the zone that the owner has set', async () => {
    onTestFinished(installFakeClock(fixedClock(CLOCK_IN_NEW_YORK)));
    await setOwnerParam(db, 'notifications.quietHours', { start: '22:00', end: '07:00' });
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const request = await message('backtest_request_to_do');

    expect(await judge(request, AT_IN_NEW_YORK)).toStrictEqual({
      isUrgent: false,
      untilAt: END_IN_NEW_YORK,
    });
    expect(await judge(request, AT_IN_NEW_YORK, GAME_IN_NEW_YORK)).toStrictEqual(LEAVES_AS_URGENT);
  });

  it.each([
    { game: 'a game at 01:30', tipOff: GAME_IN_THE_NIGHT, isExceptionOn: true, isWaiting: false },
    {
      game: 'a game at 20:00 the next day',
      tipOff: paris(21, 20),
      isExceptionOn: true,
      isWaiting: true,
    },
    { game: 'a game at 08:00', tipOff: END, isExceptionOn: true, isWaiting: true },
    {
      game: 'a game that has started',
      tipOff: paris(20, 23),
      isExceptionOn: true,
      isWaiting: true,
    },
    { game: 'no game', tipOff: undefined, isExceptionOn: true, isWaiting: true },
    { game: 'a game at 01:30, no exception', tipOff: GAME_IN_THE_NIGHT, isExceptionOn: false },
  ])(
    '[TEL-21] [TEL-20] judges a request at 23:30 by $game, whatever was stored, and writes nothing',
    async ({ tipOff, isExceptionOn, isWaiting = true }) => {
      await setOwnerParam(db, 'notifications.urgentException', isExceptionOn);
      // Stored as the opposite of what the send finds.
      const request = await message('backtest_request_to_do', { isUrgent: isWaiting });
      const entries = await journal();

      expect(await judge(request, AT, tipOff)).toStrictEqual(isWaiting ? WAITS : LEAVES_AS_URGENT);
      expect(await rowOf(request)).toStrictEqual(request);
      expect(await journal()).toStrictEqual(entries);
    },
  );

  /** A message of `kind` with its fact, about the subject that `subject` names. */
  async function about(
    kind: Row['kind'],
    overrides: NonNullable<Parameters<typeof insertMessageFact>[1]['overrides']>,
  ) {
    const held = await message(kind);
    const fact = await insertMessageFact(db, { message: held, overrides });
    // A read of the fact by its own identifier must not pass for one by its message's.
    expect(fact.id).not.toBe(held.id);
    return held;
  }

  async function sheet(isLate: boolean) {
    const { id: playerId } = await insertPlayer(db);
    return insertAlertSheet(db, { playerId, overrides: { isLate } });
  }

  /** The messages of a late sheet and of one that is not, a type proposal and a digest. */
  async function sheetMessages() {
    // Written first, the digest has no fact and moves every message's identifier past its fact's.
    const digest = await message('quiet_hours_digest');
    const late = await sheet(true);
    const onTime = await sheet(false);
    const onTimeEntry = await insertSheetUpdate(db, { alertSheetId: onTime.id });
    const lateEntry = await insertSheetUpdate(db, { alertSheetId: late.id });
    // Each entry has the identifier of the other sheet, so that a join on the entry fails.
    expect([lateEntry.id, onTimeEntry.id]).toStrictEqual([onTime.id, late.id]);
    const lateAlert = await about('alert', { alertSheetId: late.id });
    const lateUpdate = await about('alert_update', { alertSheetUpdateId: lateEntry.id });
    const onTimeAlert = await about('alert', { alertSheetId: onTime.id });
    const onTimeUpdate = await about('alert_update', { alertSheetUpdateId: onTimeEntry.id });
    const { id: eventTypeId } = await insertEventType(db);
    const proposal = await about('new_type_proposal', { eventTypeId });
    return { digest, lateAlert, lateUpdate, onTimeAlert, onTimeUpdate, proposal };
  }

  it('[TEL-21] [CL-TEL-13] before a game in the night, the alert and the update of a late sheet wait, and those of another sheet leave', async () => {
    const { lateAlert, lateUpdate, onTimeAlert, onTimeUpdate } = await sheetMessages();

    expect(await judge(lateAlert, AT, GAME_IN_THE_NIGHT)).toStrictEqual(WAITS);
    expect(await judge(lateUpdate, AT, GAME_IN_THE_NIGHT)).toStrictEqual(WAITS);
    expect(await judge(onTimeAlert, AT, GAME_IN_THE_NIGHT)).toStrictEqual(LEAVES_AS_URGENT);
    expect(await judge(onTimeUpdate, AT, GAME_IN_THE_NIGHT)).toStrictEqual(LEAVES_AS_URGENT);
  });

  it('[CL-TEL-13] a message is late only when it is about a late sheet, by its alert or its update', async () => {
    const { digest, lateAlert, lateUpdate, onTimeAlert, onTimeUpdate, proposal } =
      await sheetMessages();
    const messages = [lateAlert, lateUpdate, onTimeAlert, onTimeUpdate, proposal, digest];
    const answers = await Promise.all(messages.map(async ({ id }) => isSheetLate(db, id)));

    expect(answers).toStrictEqual([true, true, false, false, false, false]);
    expect(await db.transaction(async (tx) => isSheetLate(tx, lateUpdate.id))).toBe(true);
  });

  it.each(['link_confirmation', 'daily_cap_reached'] as const)(
    '[CL-TEL-07] a %s never waits for the end of the quiet hours and is not urgent',
    async (kind) => {
      const capDay = kind === 'daily_cap_reached' ? '2026-11-20' : null;
      const held = await message(kind, { capDay });

      expect(await judge(held, AT, GAME_IN_THE_NIGHT)).toStrictEqual(LEAVES);
    },
  );

  it('[TEL-20] a deferred message is planned at the end of the quiet hours, no longer urgent, with an entry when its kind has a category', async () => {
    const failedAt = new Date(paris(20, 23, 25));
    const request = await message('backtest_request_to_do', {
      isUrgent: true,
      attemptCount: 1,
      firstFailureAt: failedAt,
      lastFailureAt: failedAt,
      lastFailureKind: 'temporary',
      lastFailureReason: '500 Internal Server Error',
      scheduledSendAt: new Date(AT),
    });
    const digest = await message('pass_digest', { passId: '0b9f1c52-5a0e-4a57-9a43-1f4f2f5d8a11' });
    const other = await message('backtest_request_to_do', { isUrgent: true });
    const deferred = { status: 'deferred', scheduledSendAt: new Date(END) } as const;

    expect([await defer(request), await defer(digest)]).toStrictEqual(['deferred', 'deferred']);
    expect(await rowOf(request)).toStrictEqual({ ...request, ...deferred, isUrgent: false });
    expect(await rowOf(digest)).toStrictEqual({ ...digest, ...deferred });
    expect(await rowOf(other)).toStrictEqual(other);
    expect(await journal()).toStrictEqual([
      {
        key: 'telegram_message_deferred',
        params: { category: 'backtest_requests', untilAt: END },
        messageId: request.id,
      },
    ]);
  });

  it('[TEL-20] of two quiet-hours digests for the same end, defers the first and leaves the second as it is', async () => {
    const lastNight = { status: 'deferred', scheduledSendAt: new Date(paris(20, 8)) } as const;
    await message('quiet_hours_digest', lastNight);
    await message('new_type_proposal', { status: 'deferred', scheduledSendAt: new Date(END) });
    const first = await message('quiet_hours_digest');
    const second = await message('quiet_hours_digest', { scheduledSendAt: new Date(AT) });

    expect(await defer(first)).toBe('deferred');
    expect(await defer(second)).toBe('left_alone');
    expect(await rowOf(second)).toStrictEqual(second);
    expect(await rowOf(first)).toMatchObject({
      status: 'deferred',
      scheduledSendAt: new Date(END),
    });
  });

  it.each<Values>([
    { status: 'discarded', discardReason: 'moot' },
    { status: 'sent', sentAt: new Date(END), text: 'Sent', chatId: 7, telegramMessageId: 8 },
  ])(
    '[TEL-20] leaves a digest as it is when a $status one holds its end, and still defers another message to it',
    async (holder) => {
      await message('quiet_hours_digest', { ...holder, scheduledSendAt: new Date(END) });
      const digest = await message('quiet_hours_digest');
      const proposal = await message('new_type_proposal');

      expect(await defer(digest)).toBe('left_alone');
      expect(await defer(proposal)).toBe('deferred');
      expect(await rowOf(digest)).toStrictEqual(digest);
      expect(await deferredEntries()).toStrictEqual([
        {
          key: 'telegram_message_deferred',
          params: { category: 'type_proposals', untilAt: END },
          messageId: proposal.id,
        },
      ]);
    },
  );

  it('[TEL-20] defers a digest already planned at that end, its own row holding it for no other', async () => {
    const digest = await message('quiet_hours_digest', { scheduledSendAt: new Date(END) });

    expect(await defer(digest)).toBe('deferred');
    expect(await rowOf(digest)).toStrictEqual({ ...digest, status: 'deferred' });
  });
});
