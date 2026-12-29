/**
 * The way back to the screen that the owner asked for (CA-IHM-02), from plain paths such as
 * a Telegram link will carry (TEL-07): a device without a session sees the login screen
 * alone, then, once the owner has logged in, that very screen, and no address ever carries a
 * token (IHM-10). Each test only reads the rows of an instance of its own.
 */
import { addDays, toIsoDate } from '@/lib/time';

import { expect, test } from './fixtures/test';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

// The password that the session control, src/app/api/test/session/route.ts, chooses for the
// hermetic account. Never type another one: five wrong passwords lock the account that
// every other spec shares.
const CHOSEN = 'chosen-by-the-session-control';
const SESSION_OPENED = 204;
const SESSION_COOKIE = '__Host-egoscope-session';
// The title of the one source of each case of own-player-with-cases.
const SOURCE_TITLE = 'A day of wide coverage';

test.use({ signedIn: false });

/**
 * Has the account hold the password `CHOSEN`, whichever spec runs first. The session that
 * the control opens stays in the cookies of `request`, which the page does not share.
 */
async function ensurePasswordChosen(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/session');
  expect(answer.status(), 'The session control opened no session').toBe(SESSION_OPENED);
}

/** Every address that `page` asks for from now on, redirects included. */
function addressesOf(page: Page): readonly string[] {
  const asked: string[] = [];
  page.on('request', (sent) => {
    asked.push(sent.url());
  });
  return asked;
}

/** Opens `path` without a session: the login screen shows alone, with nothing `ofTheScreen`. */
async function openWithoutSession(
  page: Page,
  path: string,
  ofTheScreen: readonly Locator[],
): Promise<void> {
  await page.goto(path);
  await expect(page).toHaveURL(`/log-in?${new URLSearchParams({ next: path }).toString()}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Log in');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const shown of ofTheScreen) {
    await expect(shown).toHaveCount(0);
  }
}

/** Logs in as the owner does, and waits for the address of `path`, with nothing added. */
async function logInTo(page: Page, path: string): Promise<void> {
  await page.getByLabel('Password', { exact: true }).fill(CHOSEN);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(path);
}

/** With the session open, neither its token nor the password is in an address (IHM-10). */
async function expectNoSecretInAddresses(page: Page, asked: readonly string[]): Promise<void> {
  const cookies = await page.context().cookies();
  const session = cookies.find(({ name }) => name === SESSION_COOKIE);
  const token = session?.value.split('.', 1)[0] ?? '';
  expect(token, 'The login set no session cookie').not.toBe('');
  const carrying = [...asked, page.url()].filter(
    (address) => address.includes(token) || address.includes(CHOSEN),
  );
  expect(carrying).toStrictEqual([]);
}

/** The first of `rows`, which an instance always answers. */
function firstOf<Row>(rows: readonly Row[]): Row {
  const [first] = rows;
  if (first === undefined) {
    throw new Error('The instance answered no row');
  }
  return first;
}

test.describe('the return to the screen asked for before a login', () => {
  test('[CA-IHM-02] [IHM-05] [IHM-10] [IHM-11] shows a request asked without a session only once the owner has logged in', async ({
    page,
    request,
    instance,
  }) => {
    const asked = addressesOf(page);
    await ensurePasswordChosen(request);
    const { player, request: backtest } = await instance.seed('own-request-to-do');
    const path = `/backtests/${String(backtest.id)}`;
    const heading = page.getByRole('heading', { level: 1, name: 'Request', exact: true });
    const reference = page.getByText(backtest.reference, { exact: true });

    await openWithoutSession(page, path, [
      heading,
      page.getByText(backtest.reference),
      page.getByText(player.name),
    ]);
    await logInTo(page, path);

    await expect(heading).toBeVisible();
    await expect(reference).toBeVisible();
    await expectNoSecretInAddresses(page, asked);
  });

  test('[CA-IHM-02] [IHM-05] [IHM-10] [IHM-11] shows a player page asked without a session only once the owner has logged in', async ({
    page,
    request,
    instance,
  }) => {
    const asked = addressesOf(page);
    await ensurePasswordChosen(request);
    const { player } = await instance.seed('own-player-with-cases');
    const path = `/players/${player.id}`;
    const heading = page.getByRole('heading', { level: 1, name: 'Player page' });
    const name = page.getByRole('heading', { level: 2, name: player.name });

    await openWithoutSession(page, path, [heading, page.getByText(player.name)]);
    await logInTo(page, path);

    await expect(heading).toBeVisible();
    await expect(name).toBeVisible();
    await expectNoSecretInAddresses(page, asked);
  });

  test('[CA-IHM-02] [IHM-05] [IHM-10] [IHM-11] shows a case asked without a session only once the owner has logged in', async ({
    page,
    request,
    instance,
  }) => {
    const asked = addressesOf(page);
    await ensurePasswordChosen(request);
    const { player, cases } = await instance.seed('own-player-with-cases');
    const first = firstOf(cases);
    const path = `/cases/${String(first.id)}`;
    const heading = page.getByRole('heading', { level: 1, name: 'Case detail' });
    const source = page.getByRole('link', { name: SOURCE_TITLE });
    // The event of a case is dated the day before its game, and its source's address with it.
    const eventOn = addDays(toIsoDate(first.gameDay), -1);

    await openWithoutSession(page, path, [heading, source, page.getByText(player.name)]);
    await logInTo(page, path);

    await expect(heading).toBeVisible();
    await expect(source).toHaveAttribute(
      'href',
      `https://news.example.com/own-player-with-cases/${instance.key}/${eventOn}`,
    );
    await expectNoSecretInAddresses(page, asked);
  });
});
