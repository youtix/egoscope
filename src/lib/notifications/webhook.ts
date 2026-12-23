// The webhook of the Telegram bot, which the installation check registers and shows (module map
// §1.10, TRV-47): the webhook when Telegram can deliver to it, polling otherwise (TEL-31), and the
// inbound mode stored on the link row, which nothing else writes.

import { telegramLinks } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { absoluteUrl } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { callBotForOwner } from './queries';

import type { BotCall, BotUnavailable } from './queries';
import type { TelegramLinkRow } from './types';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { Result } from '@/lib/result';
import type { CallContext, TelegramAccess, WebhookInfo } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

/** How Telegram's updates reach the app: posted to the webhook, or read by polling (TEL-31). */
export type InboundMode = TelegramLinkRow['inboundMode'];

/** A variable of the configuration without which no webhook can be used (TEL-31). */
export type WebhookVariable = 'APP_BASE_URL' | 'TELEGRAM_WEBHOOK_SECRET';

/** Telegram's last failure to deliver an update to the webhook: when, and what it said. */
export type DeliveryError = Readonly<{ at: EpochMs; message: string }>;

/**
 * Why the app polls rather than use the webhook (TEL-31): Telegram fails to deliver to this
 * installation's webhook, Telegram refused the webhook, or the configuration lacks a variable,
 * which is named, never its value.
 */
export type PollingCause =
  | (DeliveryError & Readonly<{ kind: 'delivery_error' }>)
  | Readonly<{ kind: 'webhook_refused'; description: string }>
  | Readonly<{ kind: 'variable_missing'; variable: WebhookVariable }>;

/** The inbound mode that Telegram confirmed and the registration stored (TEL-31, TRV-47). */
export type WebhookRegistration =
  Readonly<{ mode: 'webhook' }> | Readonly<{ mode: 'polling'; cause: PollingCause }>;

/** Why Telegram could not be asked: no bot is configured (TEL-28), or the call gave no answer. */
export type WebhookUnavailable = Readonly<{ kind: 'not_configured' }> | BotUnavailable;

/** The last delivery error, with whether it counts: Telegram still holds undelivered updates. */
export type LastDeliveryError = DeliveryError & Readonly<{ isCounted: boolean }>;

/**
 * The stored inbound mode, with Telegram's last delivery error, none, or why Telegram could not
 * be asked (TRV-47).
 */
export type WebhookStatus = Readonly<{
  mode: InboundMode;
  lastError: Result<LastDeliveryError | null, WebhookUnavailable>;
}>;

type Endpoint = Readonly<{ url: string; secret: Secret }>;
type Registered = Promise<Result<WebhookRegistration, WebhookUnavailable>>;

// The route that receives Telegram's updates (module map, route table).
const WEBHOOK_PATH = '/api/telegram/webhook';
const LINK_ID = 1;
// The mode of a link row that no registration wrote: the column's default.
const DEFAULT_MODE: InboundMode = 'webhook';

/** This installation's webhook address: APP_BASE_URL followed by the route, if it is set. */
function webhookAddress(): string | null {
  const address = absoluteUrl(WEBHOOK_PATH);
  return address.ok ? address.value : null;
}

/** The address and the secret token to register, or the variable that one of them lacks. */
function endpoint(): Result<Endpoint, WebhookVariable> {
  const url = webhookAddress();
  if (url === null) {
    return err('APP_BASE_URL');
  }
  const env = readServerEnv();
  const secret = env.ok ? env.env.TELEGRAM_WEBHOOK_SECRET : undefined;
  return secret === undefined ? err('TELEGRAM_WEBHOOK_SECRET') : ok({ url, secret });
}

/**
 * The delivery error that counts (TEL-31): Telegram's last error while the webhook it holds is
 * `address` and at least one update waits undelivered; an error with no update waiting is over.
 */
function countingError(info: WebhookInfo, address: string | null): DeliveryError | null {
  const isThisWebhook = address !== null && info.url === address;
  return isThisWebhook && info.pendingUpdates > 0 ? info.lastError : null;
}

/** Stores `mode` on the link row, created as not linked when missing; `row_version` stays. */
async function storeMode(db: Database, mode: InboundMode): Promise<void> {
  await db
    .insert(telegramLinks)
    .values({ id: LINK_ID, statusChangedAt: new Date(now()), inboundMode: mode })
    .onConflictDoUpdate({ target: telegramLinks.id, set: { inboundMode: mode } });
}

/** Deletes the webhook, keeping its pending updates for polling, then stores `polling`. */
async function poll(db: Database, { bot, ctx }: BotCall, cause: PollingCause): Registered {
  const deleted = await callBotForOwner(db, 0, async () => bot.deleteWebhook(ctx));
  if (!deleted.ok) {
    return deleted;
  }
  await storeMode(db, 'polling');
  return ok({ mode: 'polling', cause });
}

/**
 * Registers this installation's webhook unless the configuration lacks a variable or its
 * delivery error counts, judged on `info`, which Telegram gave before anything changed.
 */
async function register(db: Database, call: BotCall, info: WebhookInfo): Registered {
  const target = endpoint();
  if (!target.ok) {
    return poll(db, call, { kind: 'variable_missing', variable: target.error });
  }
  const failing = countingError(info, target.value.url);
  if (failing !== null) {
    return poll(db, call, { kind: 'delivery_error', ...failing });
  }
  // The secret is revealed only to pass it on to Telegram, which returns it with every update.
  const registration = { url: target.value.url, secretToken: target.value.secret.reveal() };
  const { bot, ctx } = call;
  const answer = await callBotForOwner(
    db,
    0,
    async () => bot.setWebhook(ctx, registration),
    'counted_only',
  );
  if (!answer.ok) {
    return answer;
  }
  if (answer.value.kind === 'refused') {
    return poll(db, call, { kind: 'webhook_refused', description: answer.value.description });
  }
  await storeMode(db, 'webhook');
  return ok({ mode: 'webhook' });
}

/**
 * Registers the bot's webhook, which the installation check runs (TEL-31, TRV-47): reads first
 * what Telegram holds, on every path, since a new registration may forget its delivery error,
 * and a read that gives no answer changes nothing; then polls when the configuration lacks
 * APP_BASE_URL or TELEGRAM_WEBHOOK_SECRET, when Telegram fails to deliver to this installation's
 * webhook (a last error and at least one pending update) or when it refuses the webhook,
 * deleting the webhook then; registers it otherwise, at APP_BASE_URL followed by
 * `/api/telegram/webhook` with the secret token. Every call goes through the quota of Telegram, and
 * none is journaled when it fails, since the check answers the owner at once (TRV-42, CL-TRV-31).
 * Stores only the mode that Telegram confirmed, on the link row, created as not linked when
 * missing, without moving `row_version`; a call that gives no answer, or no bot, changes nothing
 * and is answered as such.
 */
export async function registerWebhook(
  db: Database,
  access: TelegramAccess,
  ctx: CallContext,
): Registered {
  if (!access.ok) {
    return err(access.error);
  }
  const call = { bot: access.bot, ctx };
  const info = await callBotForOwner(db, 0, async () => access.bot.getWebhookInfo(ctx));
  return info.ok ? register(db, call, info.value) : info;
}

/** The stored inbound mode, the column's default while no link row exists (TEL-31). */
async function storedMode(db: Database): Promise<InboundMode> {
  const [link] = await db.select({ mode: telegramLinks.inboundMode }).from(telegramLinks);
  return link?.mode ?? DEFAULT_MODE;
}

/** Telegram's last delivery error and whether it counts, or why Telegram gave none. */
async function lastDeliveryError(
  db: Database,
  access: TelegramAccess,
  ctx: CallContext,
): Promise<Result<LastDeliveryError | null, WebhookUnavailable>> {
  if (!access.ok) {
    return err(access.error);
  }
  const info = await callBotForOwner(db, 0, async () => access.bot.getWebhookInfo(ctx));
  if (!info.ok) {
    return info;
  }
  const { lastError } = info.value;
  const isCounted = countingError(info.value, webhookAddress()) !== null;
  return ok(lastError === null ? null : { ...lastError, isCounted });
}

/**
 * The webhook as the installation check shows it (TEL-31, TRV-47): the stored inbound mode,
 * with Telegram's last delivery error, read within its quota, and whether it counts, or none;
 * or the reason Telegram could not be asked, the mode being answered still.
 */
export async function webhookStatus(
  db: Database,
  access: TelegramAccess,
  ctx: CallContext,
): Promise<WebhookStatus> {
  const mode = await storedMode(db);
  return { mode, lastError: await lastDeliveryError(db, access, ctx) };
}
