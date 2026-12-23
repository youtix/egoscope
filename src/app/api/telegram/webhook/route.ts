import { after, connection } from 'next/server';

import { logger } from '@/lib/log';
import { isLotActive } from '@/lib/navigation';
import { handleInbound } from '@/lib/notifications';
import { telegram } from '@/lib/telegram';
import { now } from '@/lib/time';

const OK = 200;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const SECRET_HEADER = 'x-telegram-bot-api-secret-token';
const NO_STORE = { 'Cache-Control': 'no-store' };

const answer = (status: number): Response => new Response(null, { status, headers: NO_STORE });

/** The JSON of the request's body, or `null` while it is no JSON. */
async function bodyOf(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/**
 * Telegram's webhook (module map §3.5; TEL-31, TRV-67, CL-TRV-21, CL-TRV-25, CL-TEL-06). A Lot 1
 * build answers 404 before anything else. A call without the secret token of the bot, or while
 * the bot is not configured, gets 401 and nothing else: no count, no entry, no database. With
 * the secret, an update gets 200 at once and goes to `handleInbound` after the answer, which
 * opens the database only for the linked chat or a pending link code and counts any other
 * update without it; a body that is no update gets 200 too, so that Telegram does not deliver
 * it again, and one warning that holds neither the body nor a header.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!isLotActive(2)) {
    return answer(NOT_FOUND);
  }
  const at = now();
  const access = telegram();
  if (!access.ok || !access.bot.verifyWebhookSecret(request.headers.get(SECRET_HEADER))) {
    return answer(UNAUTHORIZED);
  }
  const { bot } = access;
  const parsed = bot.parseUpdate(await bodyOf(request));
  if (!parsed.ok) {
    logger.warn('A Telegram webhook call carried a body that is not an update.');
    return answer(OK);
  }
  after(async () => handleInbound(bot, parsed.update, at));
  return answer(OK);
}
