// The reading of a player's results: the list of the players, the page of the player, their
// profile of the imported type with the source of each of its cases, and the event that the
// calendar gave, which opens to its game.
import { assertNoBettingWords } from '@/lib/wording';

import { expect } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The type derived from the calendar, and its one event: the birthday that the player's team
// plays on, in a season under way whose baseline has too few games yet.
const CALENDAR_TYPE = "Player's birthday";
const BIRTHDAY = '26 October';
const BIRTHDAY_EVENT = 'Mon 26 Oct 2026';
// What a profile without a valid case says instead of a verdict (SEN-31).
const BELOW_THRESHOLD = 'inconclusive for this player (0 valid cases of the 5 needed)';
const NOT_COVERED = 'type not covered by the backtest';

// The figures of the invented league decide the verdict, whose rule the unit tests prove: the
// journey reads that it is one, at the end of its line, after the definition of the term.
const ANY_VERDICT = /(?:inconclusive|(?:possible|probable), (?:increase|decrease))$/u;
const LOW_CONFIDENCE = /Low$/u;

type ReadEvent = Readonly<{ day: string; sourceTitle: string; sourceUrl: string }>;

/**
 * What to read: the player, the validated types, and what the import gave, the type that it
 * covers, over which period, on which day, and its events, each measured in a valid case.
 */
type Results = Readonly<{
  player: string;
  validatedTypes: readonly string[];
  eventType: string;
  coveredPeriod: string;
  importedOn: string;
  events: readonly ReadEvent[];
}>;

/** The screen that `page` shows: the router keeps those it came from, hidden, beside it. */
const shownIn = (page: Page): Locator => page.getByRole('main').filter({ visible: true });

/** The count of the valid cases as a profile writes it, by origin. */
const countOf = ({ events }: Results): string =>
  `${String(events.length)} valid cases: ${String(events.length)} historical`;

/** Finds the player in the list of the players, active and imported, and opens their page. */
async function openPlayer(page: Page, { player, importedOn }: Results): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  const link = page.getByRole('link', { name: player, exact: true });
  const facts = shownIn(page).getByRole('listitem').filter({ has: link }).getByRole('definition');
  await expect(facts.filter({ hasText: /^Active$/u })).toBeVisible();
  await expect(
    facts.filter({ hasText: new RegExp(`^Imported on ${importedOn}$`, 'u') }),
  ).toBeVisible();

  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: player, exact: true })).toBeVisible();
}

/** Reads who the player is, their status with its histories, and their indicators (JOU-25). */
async function readIdentity(main: Locator): Promise<void> {
  const facts = main.getByRole('definition');
  await expect(facts.filter({ hasText: /^Active$/u })).toBeVisible();
  await expect(facts.filter({ hasText: new RegExp(`^${BIRTHDAY}$`, 'u') })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Status history' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Team history' })).toBeVisible();
  await expect(main).toContainText(/Games played\d/u);
  await expect(main).toContainText(/Minutes per game\d/u);
  await expect(main).toContainText(/Last game played\w{3} \d{1,2} \w{3} \d{4}/u);
}

/** Reads the state of the backtest: the request imported, on which day, and what it covers. */
async function readBacktest(main: Locator, results: Results): Promise<void> {
  const { eventType, coveredPeriod, importedOn, events } = results;
  // The table of the requests, which a phone shows as a list.
  const requests = main.getByRole('list', { name: 'Backtest requests' });
  await expect(requests.getByText('Imported', { exact: true })).toBeVisible();
  const history = main.getByRole('region', { name: 'Import history' });
  await expect(history).toContainText(` of ${importedOn}, request `);
  await expect(history).toContainText(`${String(events.length)} added, 0 recognized as duplicates`);
  await expect(main.getByRole('region', { name: 'Coverage' })).toContainText(
    `${eventType}From ${coveredPeriod}, sheet version 1`,
  );
}

/** The events that the page of the player lists, each with its type, its day and its case. */
const eventsIn = (page: Page): Locator =>
  shownIn(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('term').filter({ hasText: /^Reference date$/u }) });

/** Reads the events: those of the import, all measured, and the birthday, which waits for games. */
async function readEvents(page: Page, { eventType, events }: Results): Promise<void> {
  const listed = eventsIn(page);
  await expect(listed).toHaveCount(events.length + 1);
  for (const { day } of events) {
    const event = listed.filter({ hasText: `Reference date${day}` });
    await expect(event.getByRole('link', { name: eventType, exact: true })).toBeVisible();
    await expect(event.getByRole('definition').filter({ hasText: /^Measured$/u })).toBeVisible();
  }
  const birthday = listed.filter({ hasText: `Reference date${BIRTHDAY_EVENT}` });
  await expect(birthday.getByRole('link', { name: CALENDAR_TYPE, exact: true })).toBeVisible();
  await expect(
    birthday.getByRole('definition').filter({ hasText: /^Awaiting game$/u }),
  ).toBeVisible();
}

/**
 * Reads the verdict of the player that `scope` shows, never without its confidence and its valid
 * cases, and gives it. It comes first, before that of the general trend of the type.
 */
async function readVerdict(scope: Locator, results: Results, expected: RegExp): Promise<string> {
  const lines = scope.getByRole('paragraph');
  const verdict = lines.filter({ hasText: /^Verdict/u }).first();
  await expect(verdict).toHaveText(expected);
  await expect(lines.filter({ hasText: /^Profile confidence/u }).first()).toHaveText(
    LOW_CONFIDENCE,
  );
  const count = new RegExp(`^${countOf(results)}$`, 'u');
  await expect(lines.filter({ hasText: count })).toBeVisible();
  return ANY_VERDICT.exec((await verdict.textContent()) ?? '')?.[0] ?? '';
}

/** Reads the line of each validated type, and gives the verdict of the imported one (CL-JOU-23). */
async function readProfileLines(main: Locator, results: Results): Promise<string> {
  const lineOf = (type: string): Locator => main.getByRole('listitem', { name: type, exact: true });
  for (const type of results.validatedTypes) {
    await expect(lineOf(type)).toBeVisible();
    await expect(lineOf(type).getByText(NOT_COVERED)).toHaveCount(0);
  }
  await expect(lineOf(CALENDAR_TYPE).getByText(BELOW_THRESHOLD)).toBeVisible();
  return readVerdict(lineOf(results.eventType), results, ANY_VERDICT);
}

/** Reads the profile detail of the imported type, whose verdict is the one of the player's page. */
async function readProfile(page: Page, results: Results, verdict: string): Promise<void> {
  await page.getByRole('link', { name: `Open the profile of ${results.eventType}` }).click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}\/profiles\/[\da-z-]+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
  const main = shownIn(page);
  await expect(main.getByRole('definition').filter({ hasText: results.player })).toBeVisible();
  await readVerdict(main, results, new RegExp(`${verdict}$`, 'u'));
  assertNoBettingWords(await main.innerText());
}

/** The links to the valid cases of the profile that `page` shows, of the event of `day` alone when given. */
function validCasesOf(page: Page, day = ''): Locator {
  const openCase = { name: 'Open the case' };
  return shownIn(page)
    .getByRole('region', { name: /^Valid cases/u })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', openCase), hasText: day })
    .getByRole('link', openCase);
}

/** Opens each valid case of the profile, which leads to the source of its event, and comes back (CA-VUE-05). */
async function readSources(page: Page, events: readonly ReadEvent[]): Promise<void> {
  const profilePath = new URL(page.url()).pathname;
  await expect(validCasesOf(page)).toHaveCount(events.length);
  const cases: Readonly<{ event: ReadEvent; address: string }>[] = [];
  for (const event of events) {
    const address = await validCasesOf(page, event.day).getAttribute('href');
    cases.push({ event, address: address ?? '' });
  }
  expect(new Set(cases.map(({ address }) => address)).size).toBe(events.length);

  for (const { event, address } of cases) {
    await validCasesOf(page, event.day).click();
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { level: 1, name: 'Case detail' })).toBeVisible();
    await expect(
      shownIn(page).getByRole('link', { name: event.sourceTitle, exact: true }),
    ).toHaveAttribute('href', event.sourceUrl);
    await page.goBack();
    await expect(page).toHaveURL(profilePath);
  }
}

/** Opens the birthday from the page of the player: its game takes the place of a source (CL-VUE-15). */
async function readBirthday(page: Page, player: string): Promise<void> {
  await shownIn(page).getByRole('link', { name: player, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await eventsIn(page).getByRole('link', { name: CALENDAR_TYPE, exact: true }).click();

  await expect(page).toHaveURL(/\/events\/\d+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Event page' })).toBeVisible();
  const main = shownIn(page);
  await expect(main).toContainText(
    /Derived game\w+day \d{1,2} \w+ \d{4}, \d{2}:\d{2} .+Opponent.+Home or away(?:Home|Away)Basis of the derivation/u,
  );
  await expect(main).toContainText(`Basis of the derivationHis recorded birthday: ${BIRTHDAY}`);
  await expect(main.getByRole('term').filter({ hasText: /^Sources$/u })).toHaveCount(0);
}

/**
 * Reads the results of the player: the list, their page, their profile of the imported type with
 * the source of each of its cases, and the game of the birthday.
 */
export async function readResults(page: Page, results: Results): Promise<void> {
  await openPlayer(page, results);
  const main = shownIn(page);
  await readIdentity(main);
  await readBacktest(main, results);
  await readEvents(page, results);
  const verdict = await readProfileLines(main, results);
  assertNoBettingWords(await main.innerText());

  await readProfile(page, results, verdict);
  await readSources(page, results.events);
  await readBirthday(page, results.player);
}
