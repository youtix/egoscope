// The time of the journey and the ticks of its scheduler. A tick is answered before its work
// begins, so its answer proves nothing of that work: a leg posts ticks until the screen shows it.
import { TEST_CRON_SECRET } from '../fixtures/hermetic-server';
import { expect } from '../fixtures/test';

import type { APIRequestContext, Page } from '@playwright/test';

// Half an hour after the last refresh of the invented league, in the middle of its third season,
// and an hour before the next daily update of the statistics, at 15:00 in Paris: the ticks of
// the whole journey stay under that hour, since that update fills the birthdays by itself.
const JOURNEY_STARTS_AT = '2026-11-08T13:00:00Z';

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
const TICK_ACCEPTED = 202;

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

/** Fixes the server's clock and the page's at the instant the journey starts from. */
export async function startClocks(page: Page): Promise<void> {
  await setClock(page.request, { at: JOURNEY_STARTS_AT });
  await keepNavigationEntries(page);
  await page.clock.install({ time: JOURNEY_STARTS_AT });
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
