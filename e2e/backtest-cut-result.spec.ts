import { pastedResult } from './fixtures/pasted-result';
import { expect, test } from './fixtures/test';

import type { InstanceAnswer } from './fixtures/instances';
import type { Page } from '@playwright/test';

// The requested period of the instance, `media-storm` over both dates, as the screens write it.
const REQUEST_START = 'Tue 24 Oct 2023';
const REQUEST_END = 'Sun 8 Nov 2026';
// The public date of the third event of the pasted result, the last that the cut leaves
// complete, and the day before it, where the recovery ends the covered period.
const LAST_RECOVERED_DATE = 'Tue 22 Apr 2025';
const SHORTENED_END = 'Mon 21 Apr 2025';
const UNCOVERED_SINCE_LAST_EVENT = new RegExp(
  `^Media storm, uncovered from ${LAST_RECOVERED_DATE} to `,
  'u',
);
// The whole import and the supplement that follows it, whose screens the accessibility watch
// checks at each step: twice Playwright's thirty seconds.
const WHOLE_IMPORT_MS = 60_000;
const REQUEST_SCREEN = /\/backtests\/\d+$/u;
const SUMMARY_SCREEN = /\/import\?import=\d+$/u;

/**
 * The pasted result as a research AI that stops inside its fourth event leaves it: the date
 * that does not exist corrected, so that no event is refused, then everything from the sources
 * of the last event on is missing, the end of the fence included.
 */
function cutResult(instance: InstanceAnswer<'own-request-to-do'>): string {
  const whole = pastedResult(instance).replace('2025-02-30', '2025-02-28');
  return whole.slice(0, whole.lastIndexOf('"sources"'));
}

const preview = (page: Page) => page.getByRole('region', { name: 'Result of the check' });
const summary = (page: Page) => page.getByRole('region', { name: 'Summary' });

/** A fact of the request that the page shows, such as its kind or its status. */
const factOf = (page: Page, value: RegExp) =>
  page.getByRole('main').getByRole('definition').filter({ hasText: value });

test.describe('the import of a cut research result', () => {
  test('[IMP-05] [BKT-06] recovers the complete events of a cut result over a shortened period, and requests the rest from its summary', async ({
    page,
    instance,
  }) => {
    test.setTimeout(WHOLE_IMPORT_MS);
    const seeded = await instance.seed('own-request-to-do');
    const { request, player } = seeded;
    await page.goto(`/backtests/${String(request.id)}`);
    await page.getByRole('link', { name: 'Paste result' }).click();
    await expect(page).toHaveURL(`/backtests/${String(request.id)}/import`);

    await page.getByRole('textbox', { name: 'Pasted text' }).fill(cutResult(seeded));
    await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(preview(page)).toBeFocused();

    await expect(
      preview(page).getByText(
        `The answer stops during event 4. 3 complete events can be recovered: the covered period then ends on ${SHORTENED_END},`,
      ),
    ).toBeVisible();
    const covered = preview(page).getByRole('region', { name: 'Covered' });
    await expect(covered.getByRole('term')).toHaveText('Media storm');
    await expect(covered.getByRole('definition')).toHaveText(
      `From ${REQUEST_START} to ${SHORTENED_END}`,
    );
    await expect(
      preview(page).getByRole('region', { name: 'Gaps' }).getByRole('listitem'),
    ).toHaveText(`Media storm, uncovered from ${LAST_RECOVERED_DATE} to ${REQUEST_END}`);

    await page.getByRole('button', { name: 'Save 3 recovered events' }).click();

    await expect(page).toHaveURL(SUMMARY_SCREEN);
    await expect(
      summary(page).getByRole('heading', { name: 'Proposed supplements' }),
    ).toBeVisible();
    await expect(
      summary(page).getByRole('listitem').filter({ hasText: UNCOVERED_SINCE_LAST_EVENT }),
    ).toBeVisible();
    await summary(page).getByRole('button', { name: 'Accept the supplement' }).click();

    await expect(page).toHaveURL(REQUEST_SCREEN);
    await expect(page).not.toHaveURL(`/backtests/${String(request.id)}`);
    const supplement = page.url();
    await expect(factOf(page, /^Supplementary request$/u)).toBeVisible();
    await expect(factOf(page, /^To do$/u)).toBeVisible();
    await expect(
      page.getByRole('main').getByRole('listitem').filter({ hasText: 'Media storm' }),
    ).toContainText(`From ${LAST_RECOVERED_DATE} to `);

    await page.getByRole('main').getByRole('link', { name: player.name, exact: true }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);

    // Other journeys validate types of their own, which propose supplements to this player
    // too: the journey finds its proposal by its type and its first uncovered day. A proposal
    // is a list item that holds the list of its lines, so it is the one with the words that
    // say to wait. Its line leads to the sheet of the type, its other link to the request.
    const proposal = page
      .getByRole('region', { name: 'Backtest', exact: true })
      .getByRole('region', { name: 'Proposed supplements' })
      .getByRole('listitem')
      .filter({ hasText: UNCOVERED_SINCE_LAST_EVENT })
      .filter({
        has: page.getByText('Available once the current request is imported or canceled.'),
      });
    await expect(proposal).toBeVisible();
    await proposal.getByRole('link').filter({ hasNotText: UNCOVERED_SINCE_LAST_EVENT }).click();

    await expect(page).toHaveURL(supplement);
  });
});
