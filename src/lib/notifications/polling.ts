// The polling fallback of the Telegram updates (TEL-29, TEL-31; telegram sheet, "Receiving:
// polling"; module map §1.9): while the webhook cannot be used, a database pass reads the
// updates with `getUpdates` and hands each one to `processUpdate`, a tick's probe looks without
// the database whether one waits while a link code is pending, and the owner's "I tapped Start"
// polls at once. Nothing here polls in webhook mode, where `getUpdates` would conflict.

import { and, desc, gt, isNull } from 'drizzle-orm';

import { telegramLinkCodes, telegramLinks } from '@/lib/db';
import { ok } from '@/lib/result';
import { telegram } from '@/lib/telegram';
import { now, toEpochMs } from '@/lib/time';
import { bumpCounter } from '@/lib/wake-plan';

import { processUpdate, REDELIVERY_WINDOW_MS } from './inbound';
import { callBot, callBotForOwner, linkStatus } from './queries';

import type { InboundOutcome } from './inbound';
import type { BotCall, BotUnavailable, LinkStatus } from './queries';
import type { TelegramLinkRow } from './types';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';
import type { ProbeState, WakeProbe } from '@/lib/wake-plan';

/**
 * What a polling pass did: nothing in webhook mode; otherwise what the handling of each update
 * read did, in the order of the updates.
 */
export type PollReport =
  | Readonly<{ mode: 'webhook' }>
  | Readonly<{ mode: 'polling'; outcomes: readonly InboundOutcome[] }>;

/**
 * What the database-free probe found (CL-TRV-23): an update that waits, which asks for a pass,
 * or none, with the probe to make at the next tick.
 */
export type PollingProbeOutcome =
  Readonly<{ found: true }> | Readonly<{ found: false; next: WakeProbe }>;

/** The bot to poll, and the call that makes its requests: the one that journals a failure, or not. */
type Poller = Readonly<{ bot: BotCall; call: typeof callBot }>;

/** What one read of the updates handled, and the offset to read on from, if any is left. */
type PolledPage = Readonly<{ outcomes: readonly InboundOutcome[]; next: number | null }>;

type HandledUpdate = Pick<TelegramLinkRow, 'lastUpdateId' | 'lastUpdateAt'>;

// The `getUpdates` calls of one pass at most, of up to 100 updates each: what is left waits for
// the next pass, since Telegram keeps an update 24 hours.
const MAX_CALLS_PER_PASS = 10;
// How long a tick's probe waits for Telegram's answer.
const PROBE_CALL_BUDGET_MS = 10_000;
const HEXADECIMAL = 'hex';

/**
 * The offset from which to read the updates at `at` (telegram sheet; notifications domain model
 * §1.1): the one after the last update handled while it is less than 24 hours old; none once it
 * is 24 hours old or more, since an offset above a new sequence would confirm and drop its
 * updates, nor when no update was ever handled.
 */
function offsetAt({ lastUpdateId, lastUpdateAt }: HandledUpdate, at: EpochMs): number | null {
  if (lastUpdateId === null || lastUpdateAt === null) {
    return null;
  }
  return at - lastUpdateAt.getTime() < REDELIVERY_WINDOW_MS ? lastUpdateId + 1 : null;
}

/** The link row while the inbound mode is polling; none in webhook mode, the default. */
async function pollingLink(db: Database): Promise<TelegramLinkRow | null> {
  const [link] = await db.select().from(telegramLinks);
  return link?.inboundMode === 'polling' ? link : null;
}

/**
 * Reads the updates from `offset` within the quota of Telegram and hands each one, in order, to
 * `processUpdate` (TEL-31): what each handling did, and the offset after the last update read,
 * none when no update was left; or why the call gave no answer.
 */
async function pollPage(
  db: Database,
  { bot, call }: Poller,
  offset: number | null,
): Promise<Result<PolledPage, BotUnavailable>> {
  const read = await call(db, 0, async () => bot.bot.getUpdates(bot.ctx, { offset }));
  if (!read.ok) {
    return read;
  }
  const outcomes: InboundOutcome[] = [];
  for (const update of read.value) {
    outcomes.push(await processUpdate(db, bot, update));
  }
  const last = read.value.at(-1);
  return ok({ outcomes, next: last === undefined ? null : last.updateId + 1 });
}

/**
 * The poll of `pollUpdates` (TEL-31), whose poller says what its calls record: a failed call is
 * journaled by `callBot` (TRV-41), and not by `callBotForOwner`, for the poll that answers the
 * owner at once (TRV-42).
 */
async function pollWith(db: Database, poller: Poller): Promise<Result<PollReport, BotUnavailable>> {
  const link = await pollingLink(db);
  if (link === null) {
    return ok({ mode: 'webhook' });
  }
  const outcomes: InboundOutcome[] = [];
  let offset = offsetAt(link, now());
  for (let call = 0; call < MAX_CALLS_PER_PASS; call += 1) {
    const page = await pollPage(db, poller, offset);
    if (!page.ok) {
      return page;
    }
    outcomes.push(...page.value.outcomes);
    if (page.value.next === null) {
      break;
    }
    offset = page.value.next;
  }
  return ok({ mode: 'polling', outcomes });
}

/**
 * Polls the Telegram updates at a database pass (TEL-31, TRV-03; module map §1.9): in polling
 * mode, reads them with `getUpdates` within the quota of Telegram from the offset that the last
 * update handled gives, by the 24-hour rule, and hands each one in order to `processUpdate`,
 * which claims it, so that no update is handled twice; then reads on from the update after the
 * last one read, which confirms those to Telegram, until none is left or after ten calls. In
 * webhook mode, where `getUpdates` would conflict, calls nothing. A failed or deferred call
 * stops the pass with its cause; the updates already handled stay handled. A call that fails is
 * journaled (TRV-41, CL-TRV-31): the pass belongs to the dispatch, whose work is kept and tried
 * again. An interrupted call (`aborted`), such as one past the deadline, stops the pass as a
 * failed one does and writes no entry (CL-TRV-31).
 */
export async function pollUpdates(
  db: Database,
  bot: BotCall,
): Promise<Result<PollReport, BotUnavailable>> {
  return pollWith(db, { bot, call: callBot });
}

/**
 * The owner's "I tapped Start" (TEL-29; ADR 0025): in polling mode, polls at once, so that a code
 * is confirmed within its validity whatever the cadence of the ticks, then gives the link status
 * as it now stands; in webhook mode, gives it without calling Telegram. A failed poll leaves the
 * status as it was and is not journaled, since the call answers the owner at once (TRV-42,
 * CL-TRV-31).
 */
export async function checkLinkNow(db: Database, bot: BotCall): Promise<LinkStatus> {
  await pollWith(db, { bot, call: callBotForOwner });
  return linkStatus(db);
}

/** The digest of the code pending at `at`, unused and unexpired, if one is (TEL-29). */
async function pendingCodeDigest(db: Database, at: EpochMs): Promise<Uint8Array | null> {
  const live = and(isNull(telegramLinkCodes.usedAt), gt(telegramLinkCodes.expiresAt, new Date(at)));
  const [code] = await db
    .select({ digest: telegramLinkCodes.codeSha256 })
    .from(telegramLinkCodes)
    .where(live)
    .orderBy(desc(telegramLinkCodes.expiresAt))
    .limit(1);
  return code?.digest ?? null;
}

/**
 * The state of the Telegram polling probe that a database pass declares in the wake plan at `at`
 * (module map §1.9, CL-TRV-23): in polling mode while a link code is pending, the code's SHA-256
 * in hexadecimal, `codeHash`, and the offset that the 24-hour rule gives, `offset`, left out when
 * it gives none; no probe in webhook mode or without a pending code.
 */
export async function pollingProbeState(db: Database, at: EpochMs): Promise<ProbeState | null> {
  const link = await pollingLink(db);
  if (link === null) {
    return null;
  }
  const digest = await pendingCodeDigest(db, at);
  if (digest === null) {
    return null;
  }
  const codeHash = Buffer.from(digest).toString(HEXADECIMAL);
  const offset = offsetAt(link, at);
  return offset === null ? { codeHash } : { codeHash, offset };
}

/**
 * The tick's database-free call of the Telegram polling probe at `at` (module map §1.9,
 * CL-TRV-23, TRV-03): calls `getUpdates` with the offset of its state as written, or with none,
 * never applying the 24-hour rule itself, and finds work when an update waits, whoever sent it;
 * otherwise the probe stays as it is, to be made again at the next tick, since moving the offset
 * would confirm updates that no pass handled. Counts its call, once it reached Telegram, as a
 * probe call to `telegram` in the wake plan's counters, written before it ends, for the next pass
 * to hand to `quotas`. Without a bot, calls and counts nothing; a failed call finds nothing.
 */
export async function probeUpdates(probe: WakeProbe, at: EpochMs): Promise<PollingProbeOutcome> {
  const access = telegram();
  if (!access.ok) {
    return { found: false, next: probe };
  }
  const { offset } = probe.state;
  const deadline = toEpochMs(at + PROBE_CALL_BUDGET_MS);
  const ctx = { deadline, signal: AbortSignal.timeout(PROBE_CALL_BUDGET_MS) };
  const read = await access.bot.getUpdates(ctx, {
    offset: typeof offset === 'number' ? offset : null,
  });
  if (read.call.httpRequests > 0) {
    await bumpCounter({ probeCall: 'telegram' }, at)();
  }
  return read.ok && read.value.length > 0 ? { found: true } : { found: false, next: probe };
}
