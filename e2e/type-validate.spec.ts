// The validation screen of a proposal, on the shared server: the refusal of an incomplete
// sheet and the checklist of a complete one. The journey validates nothing, since a
// validation proposes supplements to every profiled player of the server, which other
// journeys read: the validation itself runs in e2e/account/journey-040-type-validation.spec.ts.
import { expect, test } from './fixtures/test';

const CHECKLIST = 'Clean and datable checklist';
const VALIDATE = 'Validate this type';
const NOT_VALIDATED = 'The type was not validated';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const PRESS_DATING =
  'The dating rule gives a single reference date, established by a dated press source.';
const SCHEDULE_DATING =
  'The dating rule gives a single reference date, established by the schedule.';
const NO_REAL_PERSON = 'The example names no real person.';
// The eight points of TAX-12, the dating point among them.
const POINT_COUNT = 8;

test.describe('the validation screen', () => {
  test('[CA-TAX-01] [TAX-01] refuses a proposal without its dating rule, names what is missing, and leads to its sheet', async ({
    page,
    instance,
  }) => {
    const { undated } = await instance.seed('own-types-to-validate');

    await page.goto(`/types/${undated.id}/validate`);

    await expect(page.getByRole('heading', { level: 1, name: 'Validation' })).toBeVisible();
    await expect(page.getByText(undated.name, { exact: true })).toBeVisible();
    await expect(page.getByRole('status')).toHaveText(
      'This proposal cannot be validated until its sheet is complete. Missing: Dating rule. Edit the type sheet to complete it.',
    );
    await expect(page.getByRole('link', { name: 'Edit the type sheet' })).toHaveAttribute(
      'href',
      `/types/${undated.id}/edit`,
    );
    await expect(page.getByRole('group', { name: CHECKLIST })).toHaveCount(0);
  });

  test('[CA-TAX-02] [TAX-12] [CL-TAX-20] shows the eight points of a complete proposal, and refuses its validation until each is confirmed', async ({
    page,
    instance,
  }) => {
    const { research, calendarDerived } = await instance.seed('own-types-to-validate');

    await page.goto(`/types/${research.id}/validate`);

    const checklist = page.getByRole('group', { name: CHECKLIST });
    await expect(checklist.getByRole('checkbox')).toHaveCount(POINT_COUNT);
    await expect(checklist.getByRole('checkbox', { name: PRESS_DATING })).toBeVisible();
    const boxes = await checklist.getByRole('checkbox').all();
    for (const box of boxes) {
      await box.check();
    }
    await checklist.getByRole('checkbox', { name: NO_REAL_PERSON }).uncheck();
    await page.getByRole('button', { name: VALIDATE }).click();

    const summary = page.getByRole('alert').filter({ hasText: NOT_VALIDATED });
    await expect(summary.getByRole('link')).toHaveText([
      `Confirm this point before you go on: ${NO_REAL_PERSON}`,
    ]);
    await expect(checklist.getByRole('checkbox', { name: PRESS_DATING })).toBeChecked();
    await expect(checklist.getByRole('checkbox', { name: NO_REAL_PERSON })).not.toBeChecked();

    await page.context().setOffline(true);
    await expect(page.getByRole('button', { name: VALIDATE })).toBeDisabled();
    await expect(page.getByText(OFFLINE_REASON)).toBeVisible();
    await page.context().setOffline(false);

    await page.goto(`/types/${calendarDerived.id}/validate`);
    await expect(
      page.getByRole('definition').filter({ hasText: calendarDerived.name }),
    ).toBeVisible();
    const schedule = page.getByRole('group', { name: CHECKLIST });
    await expect(schedule.getByRole('checkbox', { name: SCHEDULE_DATING })).toBeVisible();
    await expect(schedule.getByRole('checkbox', { name: PRESS_DATING })).toHaveCount(0);
  });
});
