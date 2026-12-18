import { after, connection } from 'next/server';

import { now } from '@/lib/time';
import { bumpCounter } from '@/lib/wake-plan';

import { isAuthorized } from './bearer';
import { callerOf, continueTick } from './tick';

const UNAUTHORIZED = 401;
const ACCEPTED = 202;
const NO_STORE = { 'Cache-Control': 'no-store' };
const REFUSED = { ...NO_STORE, 'WWW-Authenticate': 'Bearer' };

/**
 * The scheduler's tick (module map §1.6; TRV-25, TRV-65, CL-TRV-25), which every
 * scheduled task enters through. Without `Bearer <CRON_SECRET>` it answers 401 and counts
 * the refusal with its instant, without the database, for the next pass to journal; with
 * it, it answers 202 at once and goes on after its answer.
 */
async function tick(request: Request): Promise<Response> {
  await connection();
  const at = now();
  if (!isAuthorized(request.headers.get('authorization'))) {
    after(bumpCounter({ attempt: 'refused_trigger' }, at));
    return new Response(null, { status: UNAUTHORIZED, headers: REFUSED });
  }
  const caller = callerOf(request.headers);
  after(async () => continueTick(caller, at));
  return new Response(null, { status: ACCEPTED, headers: NO_STORE });
}

/** The tick of Vercel's schedule, which may call with GET (scheduler sheet). */
export async function GET(request: Request): Promise<Response> {
  return tick(request);
}

/** The tick of either caller (scheduler sheet). */
export async function POST(request: Request): Promise<Response> {
  return tick(request);
}
