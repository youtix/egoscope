// delivery-send.ts: one Telegram message, from the lock of its row to the record of its send
// (TEL-16, TEL-17, TEL-20 to TEL-23, notifications domain model §1.6, §1.8 and §2.2). It puts in
// order, around the request, what the other files of the delivery decide and write: the hold, the
// quiet hours, the content, the daily cap and the records. Internal to the module: the loop of
// the delivery calls it for each due message, and chooses, paces and retries.

import { eq } from 'drizzle-orm';

import { notificationMessages } from '@/lib/db';
import { now } from '@/lib/time';

import { applyCap, discardHeld, recordSent } from './delivery-cap';
import { contentOf } from './delivery-content';
import { holdForSend } from './delivery-hold';
import { deferMessage, judgeQuietHours } from './delivery-quiet-hours';
import { tipOffsOf } from './dispatch-write';
import { callBot } from './queries';

import type { ComposeRefusal } from './compose-reads';
import type { BotCall } from './queries';
import type { NotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { TelegramError, TelegramOutcome } from '@/lib/telegram';
import type { EpochMs, IsoDate } from '@/lib/time';

/** What the content and the records read of a held message: the one asked for, or the cap message. */
type HeldMessage = Readonly<Pick<NotificationMessageRow, 'id' | 'kind' | 'capDay'>>;

/** What became of a message without a failure: sent, itself or the cap message in its place, or not. */
type Settled =
  | Readonly<{ kind: 'sent' | 'left_alone' | 'deferred' | 'discarded' }>
  | Readonly<{ kind: 'not_composed'; reason: ComposeRefusal }>;

/** A send that failed: the port's error, the requests made, the message that failed and its chat. */
type Failed = Readonly<{
  kind: 'failed';
  error: TelegramError;
  httpRequests: number;
  messageId: number;
  chat: number;
}>;

/** A send that the quota of Telegram holds back, until `availableAt` when a reset makes room. */
type HeldBack = Readonly<{ kind: 'held_back'; availableAt: EpochMs | null }>;

/** What one attempt gives: the result to return, and the answer that the quota guard counts. */
type Attempt = Readonly<{ result: Settled | Failed; answer: TelegramOutcome<null> }>;

/** A send under way: its transaction, the linked chat it goes to and its one instant. */
type Send = Readonly<{ tx: Transaction; chat: number; at: EpochMs }>;

/** The message that leaves, its text, and the owner's day that it counts on. */
type Parcel = Readonly<{ message: HeldMessage; text: string; capDay: IsoDate }>;

// The messages that one send counts toward the quota of Telegram (TRV-03).
const ONE_MESSAGE = 1;
// What a transaction that ends without a request costs Telegram: no request, no message.
const NOTHING_SENT = { httpRequests: 0, messages: 0 } as const;

/** The attempt that ends without a request, the message settled as `result` says. */
const settledAs = (result: Settled): Attempt => ({
  result,
  answer: { ok: true, value: null, call: NOTHING_SENT },
});

/** The attempt that fails on `message` as `refusal` says. */
const failedAs = (
  { chat }: Send,
  message: HeldMessage,
  refusal: Extract<TelegramOutcome<null>, { ok: false }>,
): Attempt => {
  const { error, call } = refusal;
  const { httpRequests } = call;
  return {
    result: { kind: 'failed', error, httpRequests, messageId: message.id, chat },
    answer: refusal,
  };
};

/**
 * Judges the quiet hours at the instant of the send (TEL-20, TEL-21, CL-TEL-32): the message that
 * waits is deferred to their end, or left alone when another digest has it; for the one that
 * leaves, gives `null` once its urgency is written, which the first line of its text reads.
 */
async function waitOf({ tx, at }: Send, message: NotificationMessageRow): Promise<Attempt | null> {
  const tipOffs = await tipOffsOf(tx, [message]);
  const tipOff = message.gameId === null ? undefined : tipOffs.get(message.gameId);
  const { isUrgent, untilAt } = await judgeQuietHours(tx, message, { at, tipOff });
  if (untilAt !== null) {
    return settledAs({ kind: await deferMessage(tx, message, untilAt) });
  }
  if (isUrgent !== message.isUrgent) {
    await tx
      .update(notificationMessages)
      .set({ isUrgent })
      .where(eq(notificationMessages.id, message.id));
  }
  return null;
}

/**
 * The text of `message` at the instant of the send, or how the attempt ends without one (TEL-23):
 * discarded when nothing it says still holds, not composed, or failed as `too_long`, without a
 * request, when the table of messages would refuse its text.
 */
async function textOf(send: Send, message: HeldMessage): Promise<string | Attempt> {
  const content = await contentOf(send.tx, message, send.at);
  switch (content.kind) {
    case 'text': {
      return content.text;
    }
    case 'moot': {
      await discardHeld(send.tx, message, 'moot');
      return settledAs({ kind: 'discarded' });
    }
    case 'not_composed': {
      return settledAs(content);
    }
    case 'too_long': {
      return failedAs(send, message, {
        ok: false,
        error: { kind: 'too_long' },
        call: NOTHING_SENT,
      });
    }
  }
}

/**
 * What leaves for `message` within the daily cap, the owner's day held from here on (TEL-22,
 * CL-TEL-07): the message itself, or the day's single cap message in its place, composed the same
 * way; else how the attempt ends without a request. The cap is asked only for a message that has a
 * text, so that one with nothing to say brings no cap message.
 */
async function parcelOf(send: Send, message: HeldMessage): Promise<Parcel | Attempt> {
  const text = await textOf(send, message);
  if (typeof text !== 'string') {
    return text;
  }
  const cap = await applyCap(send.tx, message, send.at);
  if (cap.kind === 'discarded') {
    return settledAs({ kind: 'discarded' });
  }
  const { capDay } = cap;
  if (cap.kind === 'send') {
    return { message, text, capDay };
  }
  const capText = await textOf(send, cap.message);
  return typeof capText === 'string' ? { message: cap.message, text: capText, capDay } : capText;
}

/**
 * Sends `parcel` to the linked chat and records what Telegram confirmed (TEL-33, TEL-34), at the
 * instant and on the day that the message was judged at. A failure writes nothing.
 */
async function sendParcel(send: Send, { bot, ctx }: BotCall, parcel: Parcel): Promise<Attempt> {
  const { tx, chat, at: sentAt } = send;
  const { message, text, capDay } = parcel;
  const sent = await bot.sendMessage(ctx, { chat, text });
  if (!sent.ok) {
    return failedAs(send, message, sent);
  }
  const { messageId: telegramMessageId } = sent.value;
  await recordSent(tx, message, { capDay, sentAt, chat, text, telegramMessageId });
  return { result: { kind: 'sent' }, answer: { ok: true, value: null, call: sent.call } };
}

/** The whole attempt in `tx`: the link and the message held, then the instant, read once. */
async function attemptIn(tx: Transaction, botCall: BotCall, messageId: number): Promise<Attempt> {
  const held = await holdForSend(tx, messageId);
  if (held === null) {
    return settledAs({ kind: 'left_alone' });
  }
  const { chat, message } = held;
  const send = { tx, chat, at: now() };
  const waiting = await waitOf(send, message);
  if (waiting !== null) {
    return waiting;
  }
  const parcel = await parcelOf(send, message);
  return 'answer' in parcel ? parcel : sendParcel(send, botCall, parcel);
}

/**
 * Sends the message `messageId` if it is still to send, to the chat linked now, within the quota
 * of Telegram, and says what became of it (TEL-16, TEL-20 to TEL-23, CL-TEL-09). Everything is
 * judged again at one instant, read once the link and the message are held: the settings, the
 * quiet hours and the urgency, the facts and the text, then the daily cap, whose single message
 * may leave in the place of this one (CA-TEL-17). Whether the message is due is the caller's to
 * know: its planned instant is not read.
 *
 * One transaction holds the link, the message and the owner's day until Telegram answers or
 * `ctx.deadline` passes: the caller gives each send a short deadline. A failure writes nothing on
 * the message, and the transaction commits all the same: the urgency judged for this try stays,
 * and so do the discard of a message at the cap and the cap message, which stays to send.
 *
 * A run that stops inside the transaction leaves the message to send, its count and its journal as
 * they were, and the next run sends it (TEL-17). That holds after Telegram's confirmation too: one
 * that the application did not record is no confirmed send for it, so the message is sent again,
 * since a second copy costs less than a lost alert.
 */
export async function sendOne(
  db: Database,
  botCall: BotCall,
  messageId: number,
): Promise<Settled | Failed | HeldBack> {
  // what the attempt gave: until the quota guard makes the call, the send is held back
  let result: Settled | Failed | HeldBack = { kind: 'held_back', availableAt: null };
  const guarded = await callBot(db, ONE_MESSAGE, async () => {
    // `db.transaction` commits on a failure given as a value, `transaction()` would roll back
    const attempt = await db.transaction(async (tx) => attemptIn(tx, botCall, messageId));
    ({ result } = attempt);
    return attempt.answer;
  });
  return !guarded.ok && guarded.error.kind === 'deferred'
    ? { kind: 'held_back', availableAt: guarded.error.availableAt }
    : result;
}
