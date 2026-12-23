// The validation of a research proposal, which proposes a supplement to every profiled
// player of the server: journey-order.spec.ts runs it after the account journeys before it,
// on the account server, where no other journey reads the proposals. It logs in with the
// password that the access journeys leave and changes nothing of the account: it leaves a
// validated type of its own instance, and a supplement accepted for its own player.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const ACCEPT = 'Accept the supplement';
// The eight points of TAX-12, the dating point among them.
const POINT_COUNT = 8;

/** Declares the journey of the validation of a type, in journey-order.spec.ts. */
export function typeValidation(): void {
  test.describe('the validation of a type', () => {
    test('[CA-TAX-11] [CA-TAX-02] [TAX-20] validates a research proposal once each point is confirmed, then proposes a supplement to its profiled player and accepts it', async ({
      page,
      instance,
    }) => {
      const { player } = await instance.seed('own-profiled-player');
      const { research } = await instance.seed('own-types-to-validate');
      await logInAsOwner(page);

      await page.goto(`/types/${research.id}/validate`);
      const checklist = page.getByRole('group', { name: 'Clean and datable checklist' });
      await expect(checklist.getByRole('checkbox')).toHaveCount(POINT_COUNT);
      const boxes = await checklist.getByRole('checkbox').all();
      for (const box of boxes) {
        await box.check();
      }
      await page.getByRole('button', { name: 'Validate this type' }).click();

      await expect(page.getByText('This type is validated.')).toBeVisible();
      await expect(page.getByRole('group', { name: 'Clean and datable checklist' })).toHaveCount(0);
      const line = page.getByRole('listitem').filter({ hasText: player.name });
      await expect(line.getByRole('button', { name: ACCEPT })).toBeVisible();

      await line.getByRole('button', { name: ACCEPT }).click();

      await expect(line.getByRole('button', { name: ACCEPT })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Open the type sheet' })).toHaveAttribute(
        'href',
        `/types/${research.id}`,
      );
    });
  });
}
