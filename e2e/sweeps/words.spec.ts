import { definition, sentence } from '@/lib/wording';

import { expect, test } from '../fixtures/sweep-test';
import {
  bettingProblems,
  frenchProblems,
  gameProblems,
  gapProblems,
  numberProblems,
  problemsOf,
  readScreen,
  stateProblems,
  verdictProblems,
  withdrawalProblems,
  zoneProblems,
} from './assert-words';
import { visit } from './crawl';
import { LOT_1_ROUTES } from './routes';

import type { Fact, ShownScreen } from './assert-words';
import type { Lot1Route, ObjectRoute } from './routes';
import type { Locator, Page } from '@playwright/test';

// The accessibility watch reads the parameters screen, the longest, several times in its test:
// three times Playwright's thirty seconds, as in scope.spec.ts.
const ROUTE_TEST_MS = 90_000;

const fact = (term: string, value: string, heading = ''): Fact => ({
  heading,
  term,
  value,
  isOption: false,
});
const option = (term: string, value: string): Fact => ({ ...fact(term, value), isOption: true });
/** A screen that shows `parts` and nothing else. */
const showing = (parts: Partial<ShownScreen>): ShownScreen => ({
  path: '/',
  language: 'en',
  lines: [],
  facts: [],
  controls: [],
  ...parts,
});

/** The route of the list with the name `name`. */
function routeOf(name: Lot1Route['name']): Lot1Route | ObjectRoute {
  const route = LOT_1_ROUTES.find((listed) => listed.name === name);
  if (route === undefined) {
    throw new Error(`No Lot 1 route has the name ${name}.`);
  }
  return route;
}

/** The values that `screen` shows beside `term`, under `heading` when it is given. */
const valuesBeside = (screen: ShownScreen, term: string, heading?: string): readonly string[] =>
  screen.facts
    .filter((shown) => shown.term === term && shown.heading === (heading ?? shown.heading))
    .map(({ value }) => value);

/** The link of the short notice on `page`, beside its sentence. */
const linkOfShortNotice = (page: Page): Locator =>
  page
    .getByRole('main')
    .getByRole('paragraph')
    .filter({ hasText: 'A measure of the past, an unproven hypothesis, no betting recommendation' })
    .getByRole('link', { name: 'Method and limits' });

const statesAt = (path: string, ...facts: readonly Fact[]): readonly string[] =>
  stateProblems(showing({ path, facts }));
const zoneIn = (...lines: readonly string[]): readonly string[] => zoneProblems(showing({ lines }));

test.describe('the Lot 1 routes', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-50] [VUE-02] [CA-VUE-02] [IHM-12] [CA-VUE-08] [IHM-13] [IHM-14] [CL-IHM-04] [CL-IHM-07] [CL-VUE-04] words "${route.heading}" at ${route.address} in English, without a betting word, its states, numbers, hours and games in their one form`, async ({
      page,
      instance,
    }) => {
      await visit(page, instance.seed, route);

      const screen = await readScreen(page);
      expect(screen.language).toBe('en');
      expect(screen.lines).toContain(route.heading);
      expect(problemsOf(screen)).toStrictEqual([]);
    });
  }
});

test.describe('what each check meets on the screens of a player with cases', () => {
  test('[IHM-50] [CA-VUE-08] meets states on the player page', async ({ page, instance }) => {
    await visit(page, instance.seed, routeOf('player'));

    const screen = await readScreen(page);
    expect(valuesBeside(screen, 'Status', 'Backtest requests')).toStrictEqual(['Imported']);
    expect(valuesBeside(screen, 'Status')).toContain('Paused');
    expect(valuesBeside(screen, 'Case')).toContain('Measured');
    await expect(linkOfShortNotice(page)).toHaveAttribute('href', '/method');
  });

  test('[CA-VUE-08] meets the state of the type on its sheet', async ({ page, instance }) => {
    await visit(page, instance.seed, routeOf('typeSheet'));

    expect(valuesBeside(await readScreen(page), 'Status')).toStrictEqual(['Validated']);
  });

  test('[CA-VUE-08] [IHM-13] [IHM-14] [CL-IHM-07] meets the state of the case, its gap with a sign and its game with its US day', async ({
    page,
    instance,
  }) => {
    await visit(page, instance.seed, routeOf('case'));

    const screen = await readScreen(page);
    expect(valuesBeside(screen, 'Status')).toContain('Measured');
    expect(valuesBeside(screen, 'Gap').join('\n')).toMatch(/^[+−]\d\.\d{2}\b/u);
    expect(valuesBeside(screen, 'Measured game').join('\n')).toContain(' evening in the US');
  });

  test('[IHM-50] [IHM-14] [CL-IHM-04] meets a verdict, an hour under the statement of the zone and the short notice on the profile detail', async ({
    page,
    instance,
  }) => {
    await visit(page, instance.seed, routeOf('profile'));

    const screen = await readScreen(page);
    expect(valuesBeside(screen, 'Verdict')).toContain('possible, increase');
    expect(screen.lines).toContain('Times in Paris time');
    expect(valuesBeside(screen, 'Measured game').join('\n')).toMatch(/\d{4}, \d{2}:\d{2} — /u);
    await expect(linkOfShortNotice(page)).toHaveAttribute('href', '/method');
  });

  for (const name of ['generalTrend', 'profiles'] as const) {
    const route = routeOf(name);

    test(`[IHM-50] shows the short notice at ${route.address}`, async ({ page, instance }) => {
      await visit(page, instance.seed, route);

      await expect(linkOfShortNotice(page)).toHaveAttribute('href', '/method');
    });
  }
});

test.describe('the reading', () => {
  test('[IHM-12] reads the words of the app, and leaves out the others', async ({ page }) => {
    await page.route('/help', async (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Help</title></head><body><main>
          <h1>Help</h1><p hidden>Hidden</p>
          <dl><dt>Sources</dt><dd><ul><li><a href="/a">Un titre</a> <span>Un journal</span> <span>Published Wed 18 Nov 2026</span></li></ul></dd></dl>
          <dl><dt>Link</dt><dd><a href="/b">Une adresse</a></dd><dt>Outlet</dt><dd>Un journal</dd><dt>Title</dt><dd>Un titre</dd><dt>Published</dt><dd>Thu 19 Nov 2026</dd></dl>
          <dl><dt>Identifier</dt><dd>media-storm</dd></dl>
          <div role="region" aria-label="Prompt">Un texte</div>
          <label for="note">Note</label><textarea id="note">Un mot</textarea>
          <h2>Requests</h2><p><span>Verdict</span> <span>possible,
            increase</span></p>
          <table><thead><tr><th>Reference</th><th>Status</th></tr></thead><tbody><tr><td>REQ-2026-0001</td><td>To do</td></tr></tbody></table>
          <label for="level">Level</label><select id="level"><option>Every level</option></select><button type="button">Withdraw</button>
        </main></body></html>`,
      }),
    );
    await page.goto('/help');

    const { lines, facts, controls } = await readScreen(page);

    expect(lines.join(' | ')).toBe(
      'Help | Sources | Published Wed 18 Nov 2026 | Link | Outlet | Title | Published | Thu 19 Nov 2026 | Identifier | Note | Requests | Verdict possible, increase | Reference | Status | REQ-2026-0001 | To do | Level | Every level | Withdraw',
    );
    expect(facts.filter(({ heading }) => heading === 'Requests')).toStrictEqual([
      fact('Verdict', 'possible, increase', 'Requests'),
      fact('Reference', 'REQ-2026-0001', 'Requests'),
      fact('Status', 'To do', 'Requests'),
      { ...option('Level', 'Every level'), heading: 'Requests' },
    ]);
    expect(controls).toStrictEqual(['Un titre', 'Une adresse', 'Withdraw']);
  });
});

test.describe('the checks', () => {
  test('[VUE-02] [CA-VUE-02] [IHM-50] quotes a line with a betting word, and lets the short notice through', () => {
    const screen = showing({
      lines: ['The odds of the game', sentence('interface.shortNotice'), 'Tip-off at 01:30'],
    });

    expect(bettingProblems(screen)).toStrictEqual(['betting word: "The odds of the game"']);
  });

  test('[IHM-50] quotes a verdict in other words, and a line that calls a finding certain', () => {
    const screen = showing({
      facts: [
        fact('Verdict', 'possible, increase'),
        fact('Verdict', 'inconclusive'),
        fact('Verdict', 'Before inconclusive After probable, decrease'),
        fact('Verdict', 'Probable, increase'),
        fact('Verdict', 'probable'),
        fact('Verdict', definition('verdict').text),
        fact('Verdict', 'The conclusion of a profile'),
        fact('Verdict', 'Before inconclusive After likely'),
        option('Verdict', 'All verdicts'),
        option('Verdict', 'Probable'),
        option('Verdict', 'Certain'),
      ],
      lines: [
        'This profile is proven',
        'The verdict is Confirmed.',
        'A guaranteed sensitivity',
        'An unproven profile',
        'Local hypothesis, to be confirmed',
      ],
    });

    expect(verdictProblems(screen)).toStrictEqual([
      'verdict: "Certain"',
      'verdict: "Probable, increase"',
      'verdict: "probable"',
      'verdict: "The conclusion of a profile"',
      'verdict: "Before inconclusive After likely"',
      'certainty: "This profile is proven"',
      'certainty: "The verdict is Confirmed."',
      'certainty: "A guaranteed sensitivity"',
    ]);
  });

  test('[IHM-12] quotes a line with a French label, and no English word that looks like one', () => {
    const screen = showing({
      lines: [
        'Copier le prompt',
        'mer. 18 nov.',
        'Méthode et limites',
        'détecté après le coup d’envoi',
        'Historical case, collected, plus one possible verdict',
      ],
    });

    expect(frenchProblems(screen)).toStrictEqual([
      'French: "Copier le prompt"',
      'French: "mer. 18 nov."',
      'French: "Méthode et limites"',
      'French: "détecté après le coup d’envoi"',
    ]);
  });

  test('[VUE-08] [CA-VUE-08] judges each state against the one set of its place', () => {
    expect(
      statesAt(
        '/players',
        fact('Status', 'Paused'),
        fact('Status', 'Validated'),
        option('Status', 'All statuses'),
        fact('Backtest', 'Imported on Sun 8 Nov 2026'),
        fact('Backtest', 'Imported'),
      ),
    ).toStrictEqual(['Status: "Validated"', 'Backtest: "Imported"']);
    expect(
      statesAt(
        '/players/3f2b8c1e',
        fact('Status', 'Active', 'Alaric Penhale'),
        fact('Status', 'Final', 'Alaric Penhale'),
        fact('Status', 'Provisional partial', 'Season baseline'),
        fact('Status', 'Active', 'Season baseline'),
        fact('Status', 'To do', 'Backtest requests'),
        fact('Status', 'Paused', 'Backtest requests'),
        fact('Case', 'Not in a case yet'),
        fact('Case', 'Ongoing'),
      ),
    ).toStrictEqual(['Status: "Final"', 'Status: "Active"', 'Status: "Paused"', 'Case: "Ongoing"']);
    expect(
      statesAt('/cases/7', fact('Status', 'Excluded (doubtful case)'), fact('Status', 'Excluded')),
    ).toStrictEqual(['Status: "Excluded"']);
    expect(
      statesAt(
        '/types/media-storm',
        fact('Status', 'Withdrawn Archived'),
        fact('Status', 'Active'),
      ),
    ).toStrictEqual(['Status: "Active"']);
    expect(
      statesAt('/backtests/31', fact('Status', 'Canceled'), fact('Status', 'Cancelled')),
    ).toStrictEqual(['Status: "Cancelled"']);
    expect(statesAt('/events/12', fact('Case', 'Measured'), fact('Case', 'Valid'))).toStrictEqual([
      'Case: "Valid"',
    ]);
    // A state in a place that no set covers never passes in silence.
    expect(statesAt('/help', fact('Status', 'Active'))).toStrictEqual(['Status: "Active"']);
  });

  test('[IHM-13] [CL-IHM-03] [CL-IHM-04] quotes a number, an hour or a date in another form, and no reference, season, year or key', () => {
    const screen = showing({
      lines: [
        'Index 0,751',
        'Mean -0.43',
        'Read 1204 articles',
        'Read 12345 articles',
        'At 1:30 pm',
        'At 5 AM',
        'On 2026-11-18',
        'On 18/11/2026',
        '0.751, 1,000 and 12,345',
        'Mean −0.43 in 2024-25',
        'REQ-2026-0001 and case 1204',
        'Wed 18 Nov 2026, 01:30',
        'Alaric Penhale 1234567890, own-cases-0123456789',
      ],
    });

    expect(numberProblems(screen)).toStrictEqual([
      'decimal comma: "Index 0,751"',
      'hyphen as a minus sign: "Mean -0.43"',
      'thousands without a comma: "Read 1204 articles"',
      'thousands without a comma: "Read 12345 articles"',
      '12-hour clock: "At 1:30 pm"',
      '12-hour clock: "At 5 AM"',
      'date in numbers: "On 2026-11-18"',
      'date in numbers: "On 18/11/2026"',
    ]);
  });

  test('[IHM-13] [CL-IHM-03] quotes a gap without its sign, and a zero with one', () => {
    const screen = showing({
      facts: [
        fact('Gap', '+0.80 Provisional'),
        fact('Gap', '0.80'),
        fact('Gap', '-0.43'),
        fact('Mean gap', '0.00'),
        fact('Mean gap', '+0.00'),
        fact('Range', 'from −0.10 to +0.35'),
        fact('Range', 'from −0.10 to 0.35'),
        fact('Including excluded cases', '0.05 Range from −0.10 to +0.35 7 cases'),
        fact('Dispersion', '0.78'),
      ],
      lines: ['−0.43 Final', '0.43 Final', '0.751'],
    });

    expect(gapProblems(screen)).toStrictEqual([
      'sign of a gap: "0.80"',
      'sign of a gap: "-0.43"',
      'sign of a gap: "+0.00"',
      'sign of a gap: "from −0.10 to 0.35"',
      'sign of a gap: "0.05 Range from −0.10 to +0.35 7 cases"',
      'sign of a gap: "0.43 Final"',
    ]);
  });

  test('[IHM-14] [CL-IHM-04] asks for the zone once, above the first hour in the short form', () => {
    const statement = 'Times in Paris time';
    const hour = 'Added on Wed 18 Nov 2026, 01:30';

    expect(zoneIn(statement, hour, hour)).toStrictEqual([]);
    expect(zoneIn(statement)).toStrictEqual([]);
    expect(zoneIn('Wednesday 18 November 2026, 01:30 Paris time')).toStrictEqual([]);
    expect(zoneIn(hour)).toStrictEqual([`no zone above: "${hour}"`]);
    expect(zoneIn(hour, statement)).toStrictEqual([`no zone above: "${hour}"`]);
    expect(zoneIn(statement, hour, statement)).toStrictEqual([`zone stated again: "${statement}"`]);
  });

  test('[IHM-14] [CL-IHM-07] [CA-IHM-15] quotes a game without its US day, with one too many, or with the hour of the venue', () => {
    const lateGame = 'Wed 18 Nov 2026, 01:30 — Tuesday evening in the US';

    const screen = showing({
      facts: [
        fact('Next game', lateGame),
        fact(
          'Measured game',
          'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US',
        ),
        fact('Measured game', 'Thu 22 Jan 2026, 20:00 against Chicago Bulls'),
        fact('Deadline', 'Wed 18 Nov 2026, time TBD'),
        fact('Next game', 'Sat 14 Mar 2026, 05:30'),
        fact('Next game', 'Wed 18 Nov 2026, 00:00'),
        fact('Derived game', 'Wed 18 Nov 2026, 01:30 — Wednesday evening in the US'),
        option('Game', 'Thu 22 Jan 2026, 20:00 — Thursday afternoon in the US'),
        fact('Next game', 'Thu 22 Jan 2026, 20:00, 14:00 at the arena'),
        fact('Added on', 'Wed 18 Nov 2026, 01:30'),
      ],
      lines: [
        lateGame,
        'Sun 8 Nov 2026, 02:00 — Saturday night in the US',
        'Wed 11 Nov 2026, 04:30 Los Angeles time — Tuesday evening in the US',
      ],
    });

    expect(gameProblems(screen)).toStrictEqual([
      'US day of a game: "Wed 18 Nov 2026, 00:00"',
      'US day of a game: "Wed 18 Nov 2026, 01:30 — Wednesday evening in the US"',
      'US day of a game: "Thu 22 Jan 2026, 20:00 — Thursday afternoon in the US"',
      'US day of a game: "Sun 8 Nov 2026, 02:00 — Saturday night in the US"',
      'US day of a game: "Wed 11 Nov 2026, 04:30 Los Angeles time — Tuesday evening in the US"',
      'hour of the venue: "Thu 22 Jan 2026, 20:00, 14:00 at the arena"',
      'hour of the venue: "Wed 11 Nov 2026, 04:30 Los Angeles time — Tuesday evening in the US"',
    ]);
  });

  test('[CL-VUE-04] keeps "Withdraw" and "Withdrawn" for the players and the types', () => {
    const controls = ['Withdraw', 'Withdraw and erase', 'Withdraw and erase this event'];
    const lines = ['Withdrawn', 'Withdrawn events'];

    expect(withdrawalProblems(showing({ path: '/events/12', controls, lines }))).toStrictEqual([
      'withdrawal: "Withdraw"',
      'state of an event: "Withdrawn"',
    ]);
    expect(withdrawalProblems(showing({ path: '/profiles', controls, lines }))).toStrictEqual([
      'withdrawal: "Withdraw"',
    ]);
    for (const path of ['/players/3f2b8c1e', '/types/media-storm']) {
      expect(withdrawalProblems(showing({ path, controls, lines }))).toStrictEqual([]);
    }
  });
});
