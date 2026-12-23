import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The two themes that the app follows (IHM-63). Each project already runs one;
// every test here runs in both, on the desktop and on the phone.
const THEMES = ['light', 'dark'] as const;

const RESEARCH_DEFINITION =
  "The level, high, medium or low, that the research AI gives each historical event under the prompt's rule.";
const DETECTION_DEFINITION =
  "A score from 0 to 100 that the classification gives a fact, the model's own rating rather than a probability; below the detection threshold, no event is created.";
const FRAGILE_DEFINITION =
  'A verdict whose level or direction changes when the case that supports it most is set aside; the profile confidence then drops one level.';

// The side of a target that a thumb hits comfortably, in CSS pixels (CL-IHM-08).
const TOUCH_TARGET_PIXELS = 44;

// What applying the sample of cases with "Fragile" ticked loads.
const FRAGILE_APPLIED = /\/dev\/ui\?confidence=&fragile=on$/u;

/** The words of a field's label, which come before the hidden copy that names its button. */
function labelWords(within: Locator, words: string): Locator {
  return within.getByText(words, { exact: true }).first();
}

/** The sample of fields of the gallery, its section. */
function fieldsOf(page: Page): Locator {
  return page.getByRole('region', { name: 'Fields' });
}

/** The filter of sample cases, its search landmark. */
function sampleCases(page: Page): Locator {
  return page.getByRole('search', { name: 'Sample cases' });
}

/** The bounding box of `target`, once it shows. */
async function boxOf(
  target: Locator,
): Promise<Readonly<{ x: number; y: number; width: number; height: number }>> {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  if (box === null) {
    throw new TypeError('A shown element has a box.');
  }
  return box;
}

for (const colorScheme of THEMES) {
  test.describe(`the terms of the gallery's fields in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test.beforeEach(async ({ page }) => {
      const response = await page.goto('/dev/ui');

      expect(response?.status()).toBe(200);
      await expect(sampleCases(page)).toBeVisible();
    });

    test("[IHM-15] [CL-IHM-26] [IHM-62] opens a field's definition beside its label, which keeps the field's name and still focuses it", async ({
      page,
    }) => {
      const fields = fieldsOf(page);
      const button = fields.getByRole('button', { name: 'Research confidence' });
      const definition = fields.getByText(RESEARCH_DEFINITION, { exact: true });
      const list = fields.getByRole('combobox', { name: 'Research confidence' });
      await expect(definition).toBeHidden();

      await button.click();

      await expect(definition).toBeVisible();
      await expect(list).toHaveAccessibleName('Research confidence');

      await page.keyboard.press('Escape');

      await expect(definition).toBeHidden();
      await expect(button).toBeFocused();

      await labelWords(fields, 'Research confidence').click();

      await expect(list).toBeFocused();
      await expect(definition).toBeHidden();
    });

    test('[IHM-15] [IHM-18] opens the definitions of a filter, whose box only its words tick, and applies it', async ({
      page,
    }) => {
      const cases = sampleCases(page);
      const confidence = cases.getByRole('button', { name: 'Detection confidence' });
      const fragile = cases.getByRole('button', { name: 'Fragile' });
      const box = cases.getByRole('checkbox', { name: 'Fragile' });

      await confidence.click();

      await expect(cases.getByText(DETECTION_DEFINITION, { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');

      await labelWords(cases, 'Fragile').click();

      await expect(box).toBeChecked();

      await fragile.click();

      await expect(cases.getByText(FRAGILE_DEFINITION, { exact: true })).toBeVisible();
      await expect(box).toBeChecked();
      await page.keyboard.press('Escape');

      await cases.getByRole('button', { name: 'Apply' }).click();

      await expect(page).toHaveURL(FRAGILE_APPLIED);
      await expect(cases.getByRole('combobox', { name: 'Detection confidence' })).toHaveValue('');
      await expect(box).toBeChecked();
      await expect(confidence).toBeVisible();
      await expect(fragile).toBeVisible();
    });

    test('[IHM-60] [CL-IHM-26] wraps a long label beside its definition button, not above it', async ({
      page,
    }) => {
      const fields = fieldsOf(page);

      const wrapped = await boxOf(labelWords(fields, 'Playing-time threshold'));
      const oneLine = await boxOf(labelWords(fields, 'Research confidence'));
      const button = await boxOf(fields.getByRole('button', { name: 'Playing-time threshold' }));

      expect(wrapped.height).toBeGreaterThan(oneLine.height);
      expect(button.x).toBeGreaterThanOrEqual(wrapped.x + wrapped.width);
      const middle = button.y + button.height / 2;
      expect(middle).toBeGreaterThan(wrapped.y);
      expect(middle).toBeLessThan(wrapped.y + wrapped.height);
    });

    test('[IHM-61] gives each definition button a target of 44 by 44 pixels, beside its label', async ({
      page,
    }) => {
      const fields = fieldsOf(page);
      const cases = sampleCases(page);
      const terms = [
        { section: fields, words: 'Research confidence' },
        { section: cases, words: 'Detection confidence' },
        { section: cases, words: 'Fragile' },
      ];

      for (const { section, words } of terms) {
        const button = await boxOf(section.getByRole('button', { name: words }));
        const label = await boxOf(labelWords(section, words));
        expect(button.width).toBeGreaterThanOrEqual(TOUCH_TARGET_PIXELS);
        expect(button.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PIXELS);
        expect(button.x).toBeGreaterThanOrEqual(label.x + label.width);
        expect(button.y).toBeLessThanOrEqual(label.y);
        expect(button.y + button.height).toBeGreaterThanOrEqual(label.y + label.height);
      }
    });
  });
}
