// The clocks of a journey and the ticks of its scheduler, for the servers that hold a secret of
// the tick. A tick is answered before its work begins, so its answer proves nothing of that work:
// a journey posts ticks until the screen shows it. The clocks only ever move forward, since the
// journeys of a server follow one another on one clock.
import { z } from 'zod';

import { compareInstants, parseTimestamp } from '@/lib/time';

import { TEST_CRON_SECRET } from './hermetic-server';
import { expect } from './test';

import type { EpochMs } from '@/lib/time';
import type { APIRequestContext, Page } from '@playwright/test';

const MINUTE_MS = 60_000;
// More than a minute after the tick before it: the app drops one that comes sooner.
const BETWEEN_TICKS_MS = 2 * MINUTE_MS;
// Four times two minutes stay under the ten after which a pass that still runs loses its lease,
// and a second one would run beside it. One tick does the work when none is lost: a tick posted
// during a pass, or during the check that the opening of the app makes, does nothing.
const MOST_TICKS = 4;
// A pass reads three seasons of the league, and a tick posted while it runs is lost.
const LOOKED_FOR_MS = 20_000;
// The fixed clock stands still, and the app orders some facts by their instants: a player whose
// identity is confirmed at the very instant of a read is taken for one that this read knew, and
// their games are not asked again. So what follows the work comes a second after it.
const AFTER_WORK_MS = 1000;

const CLOCK_SET = 200;
const CLOCK_NOT_FIXED = 409;
const TICK_ACCEPTED = 202;

// What the clock control answers: the instant that the server's clock now reads, in ISO 8601.
const CLOCK_ANSWER = z.strictObject({ now: z.string() });

/** Work of the scheduler: its name, for the failure, and whether the screen shows it done. */
type Work = Readonly<{ name: string; isDone: () => Promise<boolean> }>;

/** Sets the server's clock with `command`: `{ at }`, or `{ advanceMs }` once it is fixed. */
async function setClock(
  request: APIRequestContext,
  command: Readonly<{ at: string }> | Readonly<{ advanceMs: number }>,
): Promise<void> {
  const answer = await request.post('/api/test/clock', { data: command });
  expect(answer.status(), 'The clock control refused the command').toBe(CLOCK_SET);
}

/** The instant that the server's clock is fixed at, or undefined while it is not fixed. */
async function fixedInstant(request: APIRequestContext): Promise<string | undefined> {
  // An advance of nothing reads a fixed clock without moving it.
  const answer = await request.post('/api/test/clock', { data: { advanceMs: 0 } });
  if (answer.status() === CLOCK_NOT_FIXED) {
    return undefined;
  }
  expect(answer.status(), 'The clock control did not read the clock').toBe(CLOCK_SET);
  return CLOCK_ANSWER.parse(await answer.json()).now;
}

/** The instant that `text` writes in ISO 8601. */
function instantOf(text: string): EpochMs {
  const read = parseTimestamp(text);
  if (!read.ok || read.timestamp.kind !== 'instant') {
    throw new Error(`"${text}" is no instant in ISO 8601.`);
  }
  return read.timestamp.at;
}

/** Fixes the server's clock at `at`; fails, before it moves, when it is fixed at a later instant. */
async function fixForward(request: APIRequestContext, at: string): Promise<void> {
  const fixedAt = await fixedInstant(request);
  if (fixedAt !== undefined && compareInstants(instantOf(at), instantOf(fixedAt)) < 0) {
    throw new Error(`The server's clock reads ${fixedAt} and never goes back: ${at} is earlier.`);
  }
  await setClock(request, { at });
}

/**
 * Keeps, on every page to come, the browser's own list of how the page was loaded, which the
 * clock of Playwright empties: by it the app tells its opening from a reload, and brings the
 * owner back to the last screen (IHM-41). It comes before the clock, whose object it completes.
 */
async function keepNavigationEntries(page: Page): Promise<void> {
  await page.context().addInitScript(() => {
    const browserOwn = performance;
    let inForce = browserOwn;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      get: () => inForce,
      set: (ofTheClock: Performance) => {
        inForce = ofTheClock;
        inForce.getEntriesByType = browserOwn.getEntriesByType.bind(browserOwn);
      },
    });
  });
}

/**
 * Fixes the server's clock and the page's at `at`, the instant a journey starts from, in ISO
 * 8601. When an earlier journey left the server's clock at a later instant, it fails with both
 * instants before anything moves.
 */
export async function startClocks(page: Page, at: string): Promise<void> {
  await fixForward(page.request, at);
  await keepNavigationEntries(page);
  await page.clock.install({ time: at });
}

/**
 * Moves the server's clock and the page's on to `to`, a later instant of the same journey, once
 * `startClocks` ran. An earlier instant fails as it does there.
 */
export async function moveClocks(page: Page, to: string): Promise<void> {
  await fixForward(page.request, to);
  await page.clock.setSystemTime(to);
}

/** Moves the server's clock on, then posts a tick, which the app accepts. */
async function postTick(request: APIRequestContext): Promise<void> {
  await setClock(request, { advanceMs: BETWEEN_TICKS_MS });
  const answer = await request.post('/api/tick', {
    headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
  });
  expect(answer.status(), 'The app refused the tick').toBe(TICK_ACCEPTED);
}

/** Looks again and again until the work is done, and says whether it is when the time is up. */
async function isDoneInTime(work: Work): Promise<boolean> {
  let look = Promise.resolve(false);
  try {
    await expect
      .poll(
        async () => {
          look = work.isDone();
          return look;
        },
        { timeout: LOOKED_FOR_MS },
      )
      .toBe(true);
    return true;
  } catch {
    // The end of the time leaves the last look under way: it ends here, before the next tick,
    // and its answer counts. A look that failed fails here too.
    return await look;
  }
}

/** Posts ticks until the work is done, none when it is already; fails past the bound. */
async function postTicks(request: APIRequestContext, work: Work): Promise<void> {
  if (await work.isDone()) {
    return;
  }
  for (let tick = 1; tick <= MOST_TICKS; tick += 1) {
    await postTick(request);
    if (await isDoneInTime(work)) {
      return;
    }
  }
  throw new Error(`${work.name}: not done after ${String(MOST_TICKS)} ticks of the scheduler.`);
}

/**
 * Posts ticks until `isDone`, which looks at the screen, answers true; fails past the bound.
 * The server's clock then reads an instant later than that of the work.
 */
export async function tickUntil(request: APIRequestContext, work: Work): Promise<void> {
  await postTicks(request, work);
  await setClock(request, { advanceMs: AFTER_WORK_MS });
}
