import { expect, test } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The reminder of IHM-55 that no backtest can be requested without a validated type (BKT-02).
const NO_REQUEST_POSSIBLE =
  'To request a backtest, first validate an event type that research can look for. Types derived from the calendar need no backtest.';
const CANDIDATE_TYPE_COUNT = 9;
// The two seeded calendar-derived types, the only ones (CL-TAX-20), and their mark.
const BIRTHDAY = "Player's birthday";
const FORMER_TEAM = 'Game against a former team';
const CALENDAR_DERIVED_TYPES = [BIRTHDAY, FORMER_TEAM];
const CALENDAR_MARK = 'derived from the calendar';
// The first seeded proposal in the order of the screen (TAX-10), a type that research can look
// for, the two calendar-derived ones coming right after it, and its sheet. Since it comes
// first, this journey does not show that the link passes over a calendar-derived proposal:
// the unit tests of the Types screen do.
const FIRST_RESEARCH_PROPOSAL = 'Death of a loved one';
const FIRST_RESEARCH_SHEET = '/types/bereavement';

/** The "derived from the calendar" mark of the listed type named `name`. */
const calendarMarkOf = (page: Page, name: string): Locator =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) })
    .getByRole('definition')
    .filter({ hasText: CALENDAR_MARK });

test.describe('Types on a first start', () => {
  // The reference data alone, the nine candidate types, which a fresh database lacks and a
  // deployment's first start holds. This spec seeds no scenario and changes nothing.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[CA-TAX-03] [IHM-55] lists the nine candidate types as proposals of origin scoping on a first start, with no validated type', async ({
    page,
  }) => {
    await page.goto('/types');

    await expect(page.getByRole('heading', { level: 1, name: 'Types' })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'No validated type yet' }),
    ).toBeVisible();
    await expect(page.getByText(NO_REQUEST_POSSIBLE)).toBeVisible();
    const proposed = page.getByRole('region', { name: 'Proposed' });
    await expect(proposed.getByText('9 types')).toBeVisible();
    await expect(proposed.getByRole('listitem')).toHaveCount(CANDIDATE_TYPE_COUNT);
    await expect(proposed.getByRole('definition').filter({ hasText: 'Scoping' })).toHaveCount(
      CANDIDATE_TYPE_COUNT,
    );
    await expect(
      page.getByRole('region', { name: 'Validated' }).getByText('0 types'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Merge' })).toHaveCount(0);
  });

  test('[CL-TAX-20] marks the two seeded calendar-derived types, and no other, as derived from the calendar on a first start', async ({
    page,
  }) => {
    await page.goto('/types');

    await expect(page.getByRole('definition').filter({ hasText: CALENDAR_MARK })).toHaveCount(
      CALENDAR_DERIVED_TYPES.length,
    );
    await expect(calendarMarkOf(page, BIRTHDAY)).toBeVisible();
    await expect(calendarMarkOf(page, FORMER_TEAM)).toBeVisible();
  });

  test('[IHM-55] [IHM-56] [SEN-19] leads from the state without a validated type to the first research proposal, whose sheet has no trend and no backtest to request', async ({
    page,
  }) => {
    await page.goto('/types');

    await page
      .getByRole('link', { name: `Review the proposal "${FIRST_RESEARCH_PROPOSAL}"` })
      .click();

    await expect(page).toHaveURL(FIRST_RESEARCH_SHEET);
    await expect(
      page.getByRole('heading', { level: 3, name: 'No trend for this type' }),
    ).toBeVisible();
    await expect(
      page.getByText(
        'A proposed type serves no calculation until you validate it, so it has no case and no trend.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Request a backtest' })).toHaveCount(0);
  });
});
