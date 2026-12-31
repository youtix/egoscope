// The import of a fact that the app already detected, from the paste to the summary. It runs in
// the account project because the save starts a pass of the scheduler, which runs every task that
// is due, over every player of the installation: on the shared Lot 2 server, whose specs start no
// pass, the statistics update would measure again the cases of the seeds that other journeys read
// there (`LOT_2_WAITING` of src/lib/testing/fixed-point-lot2.ts names those seeds). The import
// screen is the same in both lots.
//
// The account server stands in 2030: the journey takes its days from the server's clock, which it
// moves only forward. It types no wrong password, changes no setting and declines no event.
import { devices } from '@playwright/test';
import { z } from 'zod';

import { addDays, toIsoDate } from '@/lib/time';

import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { InstanceAnswer } from '../fixtures/instances';
import type { IsoDate } from '@/lib/time';
import type { APIRequestContext, Page } from '@playwright/test';

// The per-caller scenario of this journey: its request that is not urgent has one detected
// media storm, public two days before the seed, and asks a period that ends on its day.
const OWN_DETECTION_REQUEST = 'own-detection-request';
const DETECTED_AGE_DAYS = 2;
const PAST_DAY = '2024-03-12';
// A login and a whole import, whose screens the accessibility watch checks at each step: three
// times Playwright's thirty seconds.
const LOGIN_AND_IMPORT_MS = 90_000;
// The account project runs on the desktop alone, so each test opens its device itself: the two
// of the other journeys, each in its theme (IHM-63).
const DEVICES = [
  { device: 'desktop', options: { ...devices['Desktop Chrome'], colorScheme: 'light' } },
  { device: 'phone', options: { ...devices['Pixel 7'], colorScheme: 'dark' } },
] as const;
// The clock control answers the instant that it reads once moved: by a second, the least that
// this journey needs, since it compares with no instant of another.
const CLOCK_STEP_MS = 1000;
const CLOCK_ANSWER = z.object({ now: z.iso.datetime() });
const DATE_LENGTH = 'YYYY-MM-DD'.length;

const preview = (page: Page) => page.getByRole('region', { name: 'Result of the check' });
const summary = (page: Page) => page.getByRole('region', { name: 'Summary' });

/** The day of the server's clock, in UTC. */
async function serverDay(request: APIRequestContext): Promise<IsoDate> {
  const answer = await request.post('/api/test/clock', { data: { advanceMs: CLOCK_STEP_MS } });
  expect(answer.status(), 'The clock control refused the command').toBe(200);
  return toIsoDate(CLOCK_ANSWER.parse(await answer.json()).now.slice(0, DATE_LENGTH));
}

/**
 * A result of format 1.0 for the request that is not urgent, whose period ends on `end`, with a
 * media storm on each of `days`.
 */
function resultOf(
  { settled, eventType }: InstanceAnswer<typeof OWN_DETECTION_REQUEST>,
  { days, end }: Readonly<{ days: readonly string[]; end: string }>,
): string {
  const { request, player } = settled;
  const events = days.map((day) => ({
    ['event_type']: eventType.id,
    ['public_date']: day,
    description: `The national press covers the player on ${day}.`,
    sources: [
      {
        url: `https://www.national-sports.example/news/${request.reference}/${day}`,
        outlet: 'A national sports outlet (fictitious)',
        title: 'A day of wide coverage',
        ['publication_date']: day,
      },
    ],
    confidence: 'high',
  }));
  return JSON.stringify({
    format: 'egoscope-backtest',
    ['format_version']: '1.0',
    ['request_reference']: request.reference,
    player: { id: player.id, name: player.name },
    ['covered_types']: [eventType.id],
    ['covered_period']: { start: '2023-10-24', end },
    events,
    ['unverified_leads']: [],
    limitations: [],
  });
}

test.describe('the import of a fact that the app already detected', () => {
  for (const { device, options } of DEVICES) {
    test(`[IMP-27] [SUI-07] shows the detected event beside the event of the result, never offers to add it again, and saves the other event alone, on the ${device}`, async ({
      browser,
      baseURL,
      request: server,
      accessibility,
      instance,
    }) => {
      test.setTimeout(LOGIN_AND_IMPORT_MS);
      const context = await browser.newContext({
        ...options,
        ...(baseURL !== undefined && { baseURL }),
      });
      const page = await context.newPage();
      await accessibility.watch(page);
      await logInAsOwner(page);
      const today = await serverDay(server);
      const seeded = await instance.seed(OWN_DETECTION_REQUEST);
      const { request, playedEvent } = seeded.settled;
      const detectedDay = addDays(today, -DETECTED_AGE_DAYS);
      await page.goto(`/backtests/${String(request.id)}/import`);
      await page
        .getByRole('textbox', { name: 'Pasted text' })
        .fill(resultOf(seeded, { days: [detectedDay, PAST_DAY], end: today }));
      await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
      await page.getByRole('button', { name: 'Check', exact: true }).click();
      await expect(preview(page)).toBeFocused();

      await preview(page).getByText('Duplicate, not added: 1 event').click();
      const sides = preview(page).getByRole('listitem');
      const inResult = sides.filter({
        has: page.getByRole('heading', { name: 'Event 1 in this result' }),
      });
      const saved = sides.filter({ has: page.getByRole('heading', { name: 'Already saved' }) });
      await expect(inResult.last()).toContainText(
        `The national press covers the player on ${detectedDay}.`,
      );
      await expect(saved.last()).toContainText(playedEvent.description);
      await expect(saved.last().getByText('Detected', { exact: true })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: 'Distinct events' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      await expect(page).toHaveURL(/\/import\?import=\d+$/u);
      await expect(summary(page)).toContainText(/Added1, of which/u);
      await expect(summary(page)).toContainText(/Duplicate, not added1/u);
    });
  }
});
