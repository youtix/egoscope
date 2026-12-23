// The account that the access journeys leave on the server of the account project, and the
// login that every later journey of that project opens its session with.
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

// A dummy that no deployment holds, like TEST_ACCOUNT_INITIAL, which lint would take for a real
// password under its name alone.
const OWNER_CHOICE = 'chosen-at-the-first-login-of-the-owner';

/** The password that the access journeys choose at the first login of the owner, and leave. */
export const ACCOUNT_PASSWORD = OWNER_CHOICE;

/**
 * Logs the owner in on `page`, from the login page, with `ACCOUNT_PASSWORD`, and expects the
 * Home screen. The journeys of the account project run one at a time, in the order of their
 * numbers, the access journeys first, and every later journey:
 * - logs in with `logInAsOwner`, never through `/api/test/session` nor `signedIn` (the project
 *   stays `signedIn: false`): once the password is chosen, the session control logs in with a
 *   password of its own, so on this server it would count a wrong password, and five lock the
 *   account;
 * - leaves the account as it found it: the password `ACCOUNT_PASSWORD` (a journey that changes
 *   it puts it back), no wrong password counted in the window (a journey that types one moves
 *   the server's clock past the 15-minute window before it ends), and the server's clock never
 *   set back nor released, only moved forward. The access journeys leave it fixed at
 *   2030-02-08T09:00Z, with a lockout that ended on 2030-01-07 on record: a clock released to
 *   the real date would lock every login until 2030.
 *
 * Two journeys written at the same time may share a number, and then run in the order of their
 * names, an order that no run tried before both reached `main`. So, the access journeys
 * excepted, no journey depends on a journey of the same or a higher number:
 * - it starts from the account that the access journeys leave, and asserts only what it seeded,
 *   created or set itself, never a state of the installation that another journey may change
 *   (a setting, the banner of the latest copied request, the general draft, a whole list or a
 *   count);
 * - it puts back every setting of the installation that it changes (the password, the zone,
 *   the research tool address, a parameter, the guide) in an `afterEach` that runs whatever
 *   step fails; where the app offers no way back (the "Later" of the banner), its opening
 *   comment says so, and a journey that needs the other state makes it itself;
 * - it takes its rows from the `instance` fixture, and seeds a shared scenario only where no
 *   per-caller one exists, naming nothing that another seed of that scenario could double;
 * - it moves the server's clock only forward, with `advanceMs`, and one that needs a state
 *   compared with an instant that another journey may have left (a dismissal, a window of
 *   failed logins) moves the clock forward before it makes its own;
 * - it waits for nothing but its own work through the screen, and never assumes that no
 *   recalculation or task requested by another journey is pending.
 */
export async function logInAsOwner(page: Page): Promise<void> {
  await page.goto('/log-in?next=%2F');
  await page.getByLabel('Password').fill(ACCOUNT_PASSWORD);
  await page.getByLabel('Password').press('Enter');
  await expect(
    page,
    'The password that the access journeys leave did not log in: they run first, as journey-000-access-journeys.spec.ts.',
  ).toHaveURL('/');
}
