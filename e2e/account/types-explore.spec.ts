// The exploration round trip on the general draft, which every device and every exploration
// of an idea shares (CL-DSN-17), so it runs on the account server: the paste kept as the
// draft through a reload, the refusal of a research result, the preview and the creation of
// the ticked type, and the abandon of a preview. Both journeys leave no general draft.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

// An exploration response of two invented types, the second without a name, written as an
// AI writes it, its keys in snake case.
const RESPONSE = [
  '{"format": "egoscope-exploration", "format_version": "1.0", "proposed_types": [',
  '  {"name": "Courtside ejection appeal",',
  '   "definition": "The player appeals in public an ejection that the referees gave him.",',
  '   "inclusion_criteria": "A national outlet reports the appeal.",',
  '   "exclusion_criteria": "An appeal that the team files without a word in public.",',
  '   "dating_rule": "The day the appeal is first reported.",',
  '   "known_in_advance": false,',
  '   "generic_example": "Player A of team X appeals his ejection after a game.",',
  '   "documentation_difficulty": "medium"},',
  '  {"definition": "A type that the AI left without a name."}',
  ']}',
].join('\n');
// A research result, which the exploration screen refuses (CA-TAX-17).
const RESEARCH_RESULT = [
  '{"format": "egoscope-backtest", "format_version": "1.0",',
  ' "request_reference": "REQ-2026-0007", "covered_types": ["media-storm"], "events": []}',
].join('\n');

/** Opens the exploration screen, chooses general mode or an idea, and generates the prompt. */
async function generate(page: Page, idea?: string): Promise<void> {
  await page.goto('/types/explore');
  if (idea !== undefined) {
    await page.getByRole('radio', { name: 'Targeted' }).click();
    await page.getByRole('textbox', { name: /Idea, in one sentence/u }).fill(idea);
  }
  await page.getByRole('button', { name: 'Generate the prompt' }).click();
  await expect(page.getByRole('region', { name: 'Prompt' })).toBeVisible();
}

/** Declares the exploration journeys, in journey-order.spec.ts. */
export function typesExplore(): void {
  test.describe('the exploration round trip', () => {
    test('[IHM-31] [IHM-42] [TAX-17] [CA-TAX-17] [CA-TAX-08] keeps a general paste through a reload, refuses a research result, then creates only the ticked type', async ({
      page,
    }) => {
      await logInAsOwner(page);
      await generate(page);
      const field = page.getByRole('textbox', { name: 'Pasted text' });

      await field.fill(RESEARCH_RESULT);
      await page.getByRole('button', { name: 'Check the response' }).click();
      await expect(
        page.getByText('This text is not an exploration response.').first(),
      ).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Preview' })).toHaveCount(0);

      await field.fill(RESPONSE);
      await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
      await page.reload();
      await expect(page.getByRole('region', { name: 'Prompt' })).toHaveCount(0);
      await generate(page);
      await expect(field).toHaveValue(RESPONSE);

      await page.getByRole('button', { name: 'Check the response' }).click();
      const first = page.getByRole('region', { name: 'Proposed type 1' });
      await expect(first.getByText('Courtside ejection appeal').first()).toBeVisible();
      const second = page.getByRole('region', { name: 'Proposed type 2' });
      await expect(
        second.getByText('This type has no name, so it cannot become a proposal.'),
      ).toBeVisible();
      await first.getByRole('checkbox', { name: 'Create a proposal from this type' }).check();
      await page.getByRole('button', { name: 'Create the ticked proposals' }).click();

      await expect(page.getByText('1 proposal created')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Courtside ejection appeal' })).toBeVisible();
      await expect(field).toHaveValue('');
      await page.reload();
      await generate(page);
      await expect(field).toHaveValue('');
    });

    test('[TAX-16] [CL-DSN-17] [TAX-17] [DSN-32] shares the general draft with an exploration of an idea, and abandons its preview', async ({
      page,
    }) => {
      await logInAsOwner(page);
      await generate(page, 'A player is fined for criticizing the referees.');
      const field = page.getByRole('textbox', { name: 'Pasted text' });
      await field.fill(RESPONSE);
      await expect(page.getByText(/^Draft saved at /u)).toBeVisible();

      await generate(page);
      await expect(field).toHaveValue(RESPONSE);
      await page.getByRole('button', { name: 'Check the response' }).click();
      await expect(page.getByRole('region', { name: 'Proposed type 1' })).toBeVisible();
      await page.getByRole('button', { name: 'Abandon the preview' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Continue abandoning' })
        .click();
      await page
        .getByRole('alertdialog', { name: 'Discard the draft for good?' })
        .getByRole('button', { name: 'Discard the draft for good' })
        .click();

      await expect(
        page.getByText('Preview abandoned: the pasted response is discarded.'),
      ).toBeVisible();
      await expect(field).toHaveValue('');
      await page.reload();
      await generate(page);
      await expect(field).toHaveValue('');
    });
  });
}
