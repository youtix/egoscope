// The merge of validated types, whose types change the proposals and the coverage of the
// whole installation, so it runs in the account project, after every journey of a lower
// number. It logs in with the password that the access journeys leave, chooses and merges only
// the types of its own instances, which no other journey reads, and leaves the account as it
// found it.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

const CHOOSE = 'Choose these types';
const SUMMARY = 'These types were not chosen';
const MERGE = 'Merge these types';
const COVERS_UNION =
  'Does the merged sheet cover at least everything that the sheets of the chosen types cover?';
const COVERS_MORE = 'Does the merged sheet also cover facts that none of these sheets covers?';
// The points of the checklist of a research type (TAX-12, CL-TAX-20).
const RESEARCH_POINTS = 8;

/** A type of the instance, by its place among the three. */
type OwnType = Readonly<{ id: string; name: string }>;

/** The three types of the instance, in the order it wrote them. */
function threeTypes(types: readonly OwnType[]): readonly [OwnType, OwnType, OwnType] {
  const [first, second, third] = types;
  if (first === undefined || second === undefined || third === undefined) {
    throw new Error('The instance wrote fewer than three types.');
  }
  return [first, second, third];
}

/** The box of `type` among the types to merge. */
const boxOf = (page: Page, type: OwnType): Locator =>
  page.getByRole('checkbox', { name: type.name, exact: true });

/** The choice of `type` as the surviving type. */
const survivorOf = (page: Page, type: OwnType): Locator =>
  page.getByRole('radio', { name: type.name, exact: true });

/** Sends the choice as it stands, and waits for the reason of its refusal. */
async function sendRefused(page: Page, reason: string): Promise<void> {
  await page.getByRole('button', { name: CHOOSE }).click();
  await expect(page.getByRole('alert', { name: SUMMARY })).toContainText(reason);
}

/** Answers `question` on the merged sheet with no. */
async function answerNo(page: Page, question: string): Promise<void> {
  await page
    .getByRole('radiogroup', { name: question })
    .getByRole('radio', { name: 'No', exact: true })
    .check();
}

/** The chosen types and the result of their merge, together, with the three events of the instance. */
async function expectMerged(page: Page, survivor: OwnType, absorbed: OwnType): Promise<void> {
  const main = page.getByRole('main');
  await expect(
    main.getByText(`${absorbed.name} is merged into ${survivor.name}.`, { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByText(`The sheet of ${survivor.name} is now at version 2.`, { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByText(`${survivor.name} now has 3 events to review.`, { exact: true }),
  ).toBeVisible();
  await expect(main.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeVisible();
}

test.describe('the merge of types', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[TAX-27] [CL-TAX-20] refuses an incomplete choice, shows the chosen types and the surviving type, and changes the choice', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed('own-types-to-merge');
    const [rift, feud, standoff] = threeTypes(written.types);

    await page.goto('/types/merge');
    await expect(page.getByRole('heading', { level: 1, name: 'Merge' })).toBeVisible();

    await boxOf(page, rift).check();
    await sendRefused(page, 'Choose two types or more to merge.');

    await boxOf(page, feud).check();
    await sendRefused(page, 'Choose the surviving type among the types to merge.');

    await survivorOf(page, standoff).check();
    await sendRefused(
      page,
      'The surviving type is not among the types to merge: tick it too, or choose another surviving type.',
    );

    await expect(boxOf(page, rift)).toBeChecked();
    await expect(boxOf(page, feud)).toBeChecked();
    await expect(boxOf(page, standoff)).not.toBeChecked();
    await survivorOf(page, feud).check();
    await page.getByRole('button', { name: CHOOSE }).click();

    const params = `type=${feud.id}&type=${rift.id}&survivor=${feud.id}`;
    await expect(page).toHaveURL(`/types/merge?${params}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByText('Surviving type', { exact: true })).toBeVisible();
    await expect(main.getByText('Absorbed types', { exact: true })).toBeVisible();
    await expect(main.getByRole('listitem')).toHaveText([rift.name]);
    const links = main.getByRole('link');
    await expect(links).toHaveText([feud.name, rift.name, 'Change the choice']);
    await expect(links.nth(0)).toHaveAttribute('href', `/types/${feud.id}`);
    await expect(links.nth(1)).toHaveAttribute('href', `/types/${rift.id}`);
    await expect(links.nth(2)).toHaveAttribute('href', '/types/merge');

    await page.getByRole('link', { name: 'Change the choice' }).click();

    await expect(page).toHaveURL('/types/merge');
    await expect(boxOf(page, rift)).not.toBeChecked();
    await expect(boxOf(page, feud)).not.toBeChecked();
    await expect(boxOf(page, standoff)).not.toBeChecked();
    await expect(survivorOf(page, feud)).not.toBeChecked();
    await expect(page.getByRole('alert', { name: SUMMARY })).toHaveCount(0);
  });

  test('[TAX-27] shows the first step without a reason and with nothing ticked after a refused address left by Types then Merge', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed('own-types-to-merge');
    const [rift] = threeTypes(written.types);

    await page.goto(`/types/merge?type=${rift.id}&survivor=${rift.id}`);
    await expect(page.getByRole('alert', { name: SUMMARY })).toContainText(
      'Choose two types or more to merge.',
    );
    await expect(boxOf(page, rift)).toBeChecked();
    await expect(survivorOf(page, rift)).toBeChecked();

    await page.getByRole('link', { name: 'Types', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Types' })).toBeVisible();
    await page.getByRole('link', { name: 'Merge', exact: true }).click();

    await expect(page).toHaveURL('/types/merge');
    await expect(boxOf(page, rift)).not.toBeChecked();
    await expect(survivorOf(page, rift)).not.toBeChecked();
    await expect(page.getByRole('alert', { name: SUMMARY })).toHaveCount(0);
  });

  test('[TAX-27] [TAX-26] [TAX-25] [TAX-12] [CL-TAX-08] merges two types once every point is confirmed, and leads to the events to review', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed('own-types-to-merge');
    const [rift, feud] = threeTypes(written.types);

    await page.goto('/types/merge');
    await boxOf(page, rift).check();
    await boxOf(page, feud).check();
    await survivorOf(page, rift).check();
    await page.getByRole('button', { name: CHOOSE }).click();
    const address = `/types/merge?type=${rift.id}&type=${feud.id}&survivor=${rift.id}`;
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeVisible();

    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(rift.name);
    await answerNo(page, COVERS_UNION);
    await answerNo(page, COVERS_MORE);
    const points = page
      .getByRole('group', { name: 'Clean and datable checklist' })
      .getByRole('checkbox');
    await expect(points).toHaveCount(RESEARCH_POINTS);
    for (let index = 1; index < RESEARCH_POINTS; index += 1) {
      await points.nth(index).check();
    }
    await page.getByRole('button', { name: MERGE }).click();
    await expect(page.getByRole('alert', { name: 'These types were not merged' })).toContainText(
      'Confirm this point before you go on: The type is recognized by a public, observable fact.',
    );

    await expect(points.nth(1)).toBeChecked();
    await points.first().check();
    await page.getByRole('button', { name: MERGE }).click();

    await expectMerged(page, rift, feud);
    await page.getByRole('main').getByRole('link', { name: 'Events to review' }).click();
    await expect(page).toHaveURL(`/types/${rift.id}/review-events`);
    await expect(page.getByRole('heading', { level: 1, name: 'Events to review' })).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(address);
    await expectMerged(page, rift, feud);
  });
});
