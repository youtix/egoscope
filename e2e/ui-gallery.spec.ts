import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// Puts a share sheet in the page, whatever the device has: it reports the text shared,
// or fails with the named error, as a sheet that the person closes (AbortError) does.
async function installShareSheet(page: Page, failure: string | undefined): Promise<void> {
  await page.evaluate((errorName) => {
    Object.defineProperty(navigator, 'share', {
      value: async () => {
        await Promise.resolve();
        if (errorName !== undefined) {
          throw new DOMException(errorName, errorName);
        }
      },
      configurable: true,
    });
  }, failure);
}

// The two themes that the app follows (IHM-63). Each project already runs one;
// every test here runs in both, on the desktop and on the phone.
const THEMES = ['light', 'dark'] as const;

// What each theme paints, from the tokens of src/app/globals.css: the page, its
// text and the main action.
const THEME_COLORS = {
  light: { canvas: 'rgb(255, 255, 255)', ink: 'rgb(24, 24, 27)', accent: 'rgb(29, 78, 216)' },
  dark: { canvas: 'rgb(9, 9, 11)', ink: 'rgb(244, 244, 245)', accent: 'rgb(147, 197, 253)' },
} as const;

// The largest text size that WCAG 2.2 AA asks a page to take without loss: 200%.
const LARGE_TEXT = 'html { font-size: 200% !important; }';
const LARGE_TEXT_FACTOR = 2;

// How a visually hidden text, written for screen readers alone, is cut on purpose.
const VISUALLY_HIDDEN = 'inset(50%)';
// How much of an element's markup a failure shows, enough to find it.
const SHOWN_MARKUP = 120;

// The mean gaps of the gallery's figures: an increase, a decrease and one that
// rounds to zero, each on nine valid cases.
const MEAN_GAP_SAMPLES = 3;

/**
 * The elements of the page whose content is wider than their box, cut or pushed
 * sideways, apart from the texts hidden for screen readers, and whether the page
 * itself scrolls sideways (IHM-01, IHM-60).
 */
async function overflows(page: Page): Promise<Readonly<{ page: boolean; elements: string[] }>> {
  return page.evaluate(
    ([hidden, markupLength]) => {
      const root = globalThis.document.documentElement;
      const boxes = [...globalThis.document.body.querySelectorAll('*')].filter(
        (box) => globalThis.getComputedStyle(box).clipPath !== hidden,
      );
      return {
        page: root.scrollWidth > root.clientWidth,
        elements: boxes
          .filter((box) => box.scrollWidth > box.clientWidth + 1)
          .map((box) => box.outerHTML.slice(0, markupLength)),
      };
    },
    [VISUALLY_HIDDEN, SHOWN_MARKUP] as const,
  );
}

/** The computed size of the text of `text`, in CSS pixels. */
async function fontSize(text: Locator): Promise<number> {
  return text.evaluate((element) =>
    Number(globalThis.getComputedStyle(element).fontSize.replace(/px$/u, '')),
  );
}

// The gallery's title, which holds a glossary term, and the term's definition.
const GALLERY_TITLE = 'Component gallery, with the term Type sheet';
const TYPE_SHEET_DEFINITION =
  'The definition of an event type: what it covers, its inclusion and exclusion criteria, and an example.';
const EVENT_DEFINITION =
  'A public, dated fact about a followed player that may touch his ego, filed under one event type and dated by the moment it became public.';

for (const colorScheme of THEMES) {
  test.describe(`the component gallery in the ${colorScheme} theme`, () => {
    test.use({ colorScheme, permissions: ['clipboard-read', 'clipboard-write'] });

    test.beforeEach(async ({ page }) => {
      const response = await page.goto('/dev/ui');

      expect(response?.status()).toBe(200);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Component gallery' }),
      ).toBeVisible();
    });

    test('[IHM-61] [IHM-62] [IHM-63] shows every component in its first state, within WCAG 2.2 AA', async ({
      page,
    }) => {
      await expect(page.getByRole('button', { name: 'Main action' })).toBeVisible();
      await expect(page.getByRole('switch', { name: 'Sound' })).toBeChecked();
      await expect(page.getByRole('tablist', { name: 'Sample panels' })).toBeVisible();
      await expect(page.getByText('Loading the samples')).toBeAttached();
    });

    test("[IHM-63] paints the page and its components in the colors of the device's theme", async ({
      page,
    }) => {
      const colors = THEME_COLORS[colorScheme];

      const canvas = await page.evaluate(
        () => globalThis.getComputedStyle(globalThis.document.body).backgroundColor,
      );
      expect(canvas).toBe(colors.canvas);
      await expect(page.getByRole('main')).toHaveCSS('color', colors.ink);
      await expect(page.getByRole('button', { name: 'Main action' })).toHaveCSS(
        'background-color',
        colors.accent,
      );
    });

    test('[IHM-60] follows the text size up to twice its own, every text whole, with no sideways scroll', async ({
      page,
      accessibility,
    }) => {
      // A field's label, an action, a state and a figure of a table, at the text size of the device.
      const texts = [
        page.getByText('Time zone', { exact: true }),
        page.getByRole('button', { name: 'Main action' }),
        page.getByText('Finished state', { exact: true }),
        page.getByText('1,204', { exact: true }).filter({ visible: true }),
      ];
      // One at a time, as each read waits for the accessibility watch.
      const sizes: number[] = [];
      for (const text of texts) {
        sizes.push(await fontSize(text));
      }

      await page.addStyleTag({ content: LARGE_TEXT });
      await accessibility.check();

      for (const [index, text] of texts.entries()) {
        await expect(text).toHaveCSS(
          'font-size',
          `${String(LARGE_TEXT_FACTOR * (sizes[index] ?? 0))}px`,
        );
      }
      expect(await overflows(page)).toStrictEqual({ page: false, elements: [] });
    });

    test('[IHM-60] [CL-IHM-08] keeps a long word inside the box of every component, an error included, at twice the text size', async ({
      page,
      accessibility,
    }) => {
      const words = page.getByRole('region', { name: 'Long words' });
      const check = words.getByRole('button', { name: 'Check the long word' });
      // A button in a box as narrow as its content still counts its whole word: it has one line.
      const unbroken = await words.getByRole('button', { name: 'Unbroken' }).boundingBox();
      const oneLine = await check.boundingBox();
      expect(unbroken?.height).toBe(oneLine?.height);
      await check.click();
      await expect(words.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');

      await page.addStyleTag({ content: LARGE_TEXT });
      await accessibility.check();
      expect(await overflows(page)).toStrictEqual({ page: false, elements: [] });
    });

    test('[IHM-63] works in landscape as in portrait, with no sideways scroll', async ({
      page,
    }) => {
      const portrait = page.viewportSize();
      expect(portrait).not.toBeNull();
      await page.setViewportSize({
        width: portrait?.height ?? 0,
        height: portrait?.width ?? 0,
      });

      await expect(
        page.getByRole('heading', { level: 1, name: 'Component gallery' }),
      ).toBeVisible();
      expect(await overflows(page)).toStrictEqual({ page: false, elements: [] });
    });

    test('[IHM-39] [IHM-63] unfolds the long text, copies it and shares it', async ({ page }) => {
      const text = page.getByRole('region', { name: 'Folded text', exact: true });
      await page.getByRole('button', { name: 'Show all' }).click();
      await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();

      await page.getByRole('button', { name: 'Copy the text' }).click();
      await expect(page.getByText('Text copied', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Share' }).click();
      await expect(text).toContainText('You are a careful research assistant.');
      await expect(page.getByText('Text copied, to paste where you want')).toBeVisible();
    });

    test('[BKT-20] [CL-BKT-12] [IHM-61] tells a completed share, a canceled one and a copy after a failed one', async ({
      page,
    }) => {
      const share = page.getByRole('button', { name: 'Share' });
      await expect(page.getByText('Last share: none yet')).toBeVisible();

      await installShareSheet(page, undefined);
      await share.click();
      await expect(page.getByText('Last share: shared')).toBeVisible();

      await installShareSheet(page, 'AbortError');
      await share.click();
      await expect(page.getByText('Last share: canceled')).toBeVisible();

      await installShareSheet(page, 'NotAllowedError');
      await share.click();
      await expect(page.getByText('Last share: copied')).toBeVisible();
      await expect(page.getByText('Text copied, to paste where you want')).toBeVisible();
    });

    test('[IHM-61] opens and closes the disclosure by a tap, by Enter and by Space, showing its state beyond color', async ({
      page,
    }) => {
      // The summary is found by its text, which it holds itself, and keys go to it as to a button.
      const summary = page.getByText('Show the detail of the sample', { exact: true });
      const body = page.getByText('The detail of the sample, shown on demand.');
      // The chevron's rotation, which turns when the block is open.
      const angle = async (): Promise<string> =>
        summary.evaluate((element) => {
          const chevron = element.lastElementChild;
          return chevron === null ? '' : globalThis.getComputedStyle(chevron).rotate;
        });
      await expect(body).toBeHidden();
      const closedAngle = await angle();

      await summary.click();
      await expect(body).toBeVisible();
      // An opened block has no native triangle beside its own chevron: the `list-none` class
      // takes the list marker away.
      await expect(summary).toHaveCSS('list-style-type', 'none');
      await expect.poll(angle).not.toBe(closedAngle);
      await summary.click();
      await expect(body).toBeHidden();

      await summary.press('Enter');
      await expect(body).toBeVisible();
      await summary.press('Enter');
      await expect(body).toBeHidden();

      await summary.press('Space');
      await expect(body).toBeVisible();
      await expect(summary).toBeFocused();
      await summary.press('Space');
      await expect(body).toBeHidden();
      await expect.poll(angle).toBe(closedAngle);
    });

    test('[IHM-61] shows the error summary and the field errors, then a saved sample', async ({
      page,
    }) => {
      const fields = page.getByRole('region', { name: 'Fields' });
      await fields.getByRole('button', { name: 'Show the password' }).click();
      await expect(fields.getByRole('button', { name: 'Show the password' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await fields.getByRole('button', { name: 'Save' }).click();

      const summary = fields.getByRole('alert', { name: 'The sample was not saved' });
      await expect(summary).toBeFocused();
      await expect(fields.getByRole('textbox', { name: 'Display name' })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      const understood = fields.getByRole('checkbox', { name: 'I have read the explanation' });
      await expect(understood).toHaveAttribute('aria-invalid', 'true');
      await expect(fields.getByRole('checkbox', { name: 'Keep a copy' })).toBeChecked();
      await summary.getByRole('link', { name: 'Enter a display name.' }).click();
      await expect(fields.getByRole('textbox', { name: 'Display name' })).toBeFocused();

      await fields.getByRole('textbox', { name: 'Display name' }).fill('Sample');
      await fields.getByText('Duplicate').click();
      await understood.check();
      await fields.getByRole('button', { name: 'Save' }).click();
      await expect(fields.getByText('The sample is saved.')).toBeVisible();
    });

    test('tells the choice of a list as it is made, before the form is sent', async ({ page }) => {
      const fields = page.getByRole('region', { name: 'Fields' });
      await expect(
        fields.getByText('Chosen zone, before the form is sent: Europe/Paris'),
      ).toBeVisible();

      await fields.getByRole('combobox', { name: 'Time zone' }).selectOption('New York time');

      await expect(
        fields.getByText('Chosen zone, before the form is sent: America/New_York'),
      ).toBeVisible();
    });

    test('[IHM-61] shows a submit button that waits for its action, deaf to presses', async ({
      page,
    }) => {
      const actions = page.getByRole('region', { name: 'Actions' });
      const send = actions.getByRole('button', { name: 'Send the sample' });
      await send.click();

      await expect(send).toHaveAttribute('aria-disabled', 'true');
      await expect(send).toBeFocused();
      await actions.getByRole('button', { name: 'End the wait' }).click();
      await expect(send).not.toHaveAttribute('aria-disabled');
    });

    test('[IHM-28] [IHM-39] says how to copy and paste by hand where the device offers no clipboard', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined });
      });
      await page.reload();

      const refused = page.getByText(
        'Copy refused: the text is selected, copy it with a long press.',
      );
      await page.getByRole('button', { name: 'Copy the text' }).click();
      await expect(refused).toHaveCount(1);
      await page.getByRole('button', { name: 'Share' }).click();
      await expect(refused).toHaveCount(2);
      await page
        .getByRole('region', { name: 'Paste area' })
        .getByRole('button', { name: 'Paste' })
        .click();
      await expect(
        page.getByText('Paste refused: hold a finger on the area, then choose Paste.'),
      ).toBeVisible();
    });

    test('[CL-IHM-18] keeps the input visible beside the current version of a note changed elsewhere', async ({
      page,
    }) => {
      const section = page.getByRole('region', { name: 'Changed elsewhere' });
      await section.getByRole('textbox', { name: 'Note' }).fill('Read every evening, twice.');
      await section.getByRole('button', { name: 'Save the note' }).click();

      await expect(section.getByRole('alert')).toContainText(
        'Read every morning, before the first game of the day.',
      );
      await expect(section.getByRole('textbox', { name: 'Note' })).toHaveValue(
        'Read every evening, twice.',
      );
    });

    test('[IHM-28] pastes the clipboard into the paste area', async ({ page }) => {
      await page.getByRole('button', { name: 'Copy the text' }).click();
      await expect(page.getByText('Text copied', { exact: true })).toBeVisible();

      await page
        .getByRole('region', { name: 'Paste area' })
        .getByRole('button', { name: 'Paste' })
        .click();

      await expect(page.getByRole('textbox', { name: 'Pasted text' })).toHaveValue(
        /^You are a careful research assistant\./u,
      );
    });

    test('[IHM-28] [CL-IMP-27] refuses a file over the limit of the paste area, with its size, and leaves the field empty', async ({
      page,
    }) => {
      const area = page.getByRole('region', { name: 'Paste area' });
      const opening = page.waitForEvent('filechooser');
      await area.getByRole('button', { name: 'Choose a text file' }).click();
      const chooser = await opening;

      await chooser.setFiles({
        name: 'result.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('x'.repeat(65_537)),
      });

      await expect(
        page.getByText('This file is 65,537 bytes, over the 64 KiB limit.'),
      ).toBeVisible();
      await expect(area.getByRole('textbox', { name: 'Pasted text' })).toHaveValue('');
    });

    test('[IHM-61] opens the dialog, and the confirmations asked once and twice', async ({
      page,
    }) => {
      await page.getByRole('button', { name: 'Open the dialog' }).click();
      await expect(page.getByRole('dialog', { name: 'A sample dialog' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page.getByRole('button', { name: 'Open the dialog' })).toBeFocused();

      await page.getByRole('button', { name: 'Archive the sample' }).click();
      await expect(page.getByRole('alertdialog', { name: 'Archive the sample?' })).toBeVisible();
      await page.getByRole('button', { name: 'Archive', exact: true }).click();
      await expect(page.getByText('The sample is archived.')).toBeVisible();

      await page.getByRole('button', { name: 'Erase the sample' }).click();
      await expect(page.getByRole('alertdialog', { name: 'Erase the sample?' })).toBeVisible();
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Erase for good?' })).toBeFocused();
      await page.getByRole('button', { name: 'Erase for good' }).click();
      await expect(page.getByText('The sample is erased.')).toBeVisible();

      await expect(page.getByRole('button', { name: 'Remove the sample' })).toBeDisabled();
      await expect(page.getByText('Removing the sample needs a connection.')).toBeVisible();
    });

    test("[IHM-15] [CL-IHM-26] opens a term's definition with one tap or one key, and closes it", async ({
      page,
    }) => {
      const term = page.getByRole('button', { name: 'Profile confidence' });
      const definition = page.getByText(
        'The level, low, medium or high, of a profile or a general trend, which says what its verdict rests on.',
      );
      await expect(definition).toBeHidden();

      await term.click();
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();

      await term.press('Enter');
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();
      await expect(term).toBeFocused();
    });

    test('[IHM-15] opens the definition of a term in the heading of the page, which stays its one first-level heading', async ({
      page,
    }) => {
      const heading = page.getByRole('heading', { level: 1 });
      const term = heading.getByRole('button', { name: 'Type sheet', exact: true });
      const definition = page.getByText(TYPE_SHEET_DEFINITION, { exact: true });
      await expect(heading).toHaveCount(1);
      await expect(heading).toHaveAccessibleName(GALLERY_TITLE);
      await expect(definition).toBeHidden();

      await term.click();
      await expect(definition).toBeVisible();
      await expect(heading).toHaveAccessibleName(`${GALLERY_TITLE} ${TYPE_SHEET_DEFINITION}`);
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();
      await expect(heading).toHaveAccessibleName(GALLERY_TITLE);
      await expect(term).toBeFocused();
    });

    test("[IHM-15] [CL-IHM-26] opens the definition of a record fact's term, and closes it", async ({
      page,
    }) => {
      const blocks = page.getByRole('region', { name: 'Blocks' });
      const term = blocks.getByRole('term').filter({ hasText: /^Player/u });
      const button = term.getByRole('button', { name: 'Player', exact: true });
      const definition = page.getByText('An NBA player you put on the follow list.', {
        exact: true,
      });
      await expect(definition).toBeHidden();

      await button.click();
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();

      await button.press('Enter');
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();
      await expect(button).toBeFocused();
    });

    test("[IHM-15] opens the definition of a term in a card's title, and closes it", async ({
      page,
    }) => {
      const blocks = page.getByRole('region', { name: 'Blocks' });
      const heading = blocks.getByRole('heading', { level: 3, name: 'Events', exact: true });
      const button = heading.getByRole('button', { name: 'Events', exact: true });
      const definition = page.getByText(EVENT_DEFINITION, { exact: true });
      await expect(definition).toBeHidden();

      await button.click();
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();
      await expect(button).toBeFocused();
    });

    test('[IHM-15] [CL-IHM-26] opens the definition of each first label of the figures, and only the first label is a button', async ({
      page,
    }) => {
      const terms = [
        {
          label: 'Verdict',
          text: 'The conclusion of a profile or a trend: probable, possible or inconclusive.',
        },
        {
          label: 'Profile confidence',
          text: 'The level, low, medium or high, of a profile or a general trend, which says what its verdict rests on.',
        },
        {
          label: 'Range',
          text: 'Twice the expected noise on either side of the mean gap, shown with it to show the uncertainty that comes from the number of cases.',
        },
      ];

      for (const { label, text } of terms) {
        const term = page.getByRole('button', { name: label, exact: true });
        const definition = page.getByText(text, { exact: true });
        await expect(term).toHaveCount(1);
        await expect(definition).toBeHidden();

        await term.click();
        await expect(definition).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(definition).toBeHidden();
      }
    });

    test("[IHM-15] [CL-IHM-26] opens the definition of a term written in the plural, which is the term's own", async ({
      page,
    }) => {
      const figures = page.getByRole('region', { name: 'Figures' });
      const term = figures.getByRole('button', { name: 'Detected events', exact: true });
      const definition = page.getByText('An event that the daily detection found in the press.', {
        exact: true,
      });
      await expect(term).toHaveCount(1);
      await expect(definition).toBeHidden();

      await term.click();
      await expect(definition).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(definition).toBeHidden();

      await expect(figures.getByText('Detected events', { exact: true })).toHaveCount(2);
      await expect(
        figures.getByRole('button', { name: 'Detected event', exact: true }),
      ).toHaveCount(0);
    });

    test('[IHM-47] [CA-IHM-10] writes "increase" and "decrease" beside gaps of +0.60 and −0.60, both alike', async ({
      page,
    }) => {
      const figures = page.getByRole('region', { name: 'Figures' });
      const increase = figures.getByText('increase', { exact: true });
      const decrease = figures.getByText('decrease', { exact: true });
      await expect(figures.getByText('+0.60', { exact: true })).toBeVisible();
      await expect(figures.getByText('\u{2212}0.60', { exact: true })).toBeVisible();

      for (const property of ['font-size', 'font-weight', 'color']) {
        const shown = await increase.evaluate(
          (element, name) => globalThis.getComputedStyle(element).getPropertyValue(name),
          property,
        );
        await expect(decrease).toHaveCSS(property, shown);
      }
    });

    test('[IHM-45] [IHM-46] [SEN-38] [SEN-39] shows each state of the figures', async ({
      page,
    }) => {
      const figures = page.getByRole('region', { name: 'Figures' });
      const texts = [
        'probable, decrease',
        'High',
        '21 valid cases',
        'inconclusive',
        'Medium',
        '1 valid case',
        '0.00',
        'from \u{2212}0.40 to +0.40',
        '7 valid cases: 7 historical',
        '2 valid cases: 2 tracked',
        '1 valid case: 1 historical',
        '1 of 1',
        '1 "probable" profile of 1',
      ];
      for (const text of texts) {
        await expect(figures.getByText(text, { exact: true })).toBeVisible();
      }
      await expect(figures.getByText('Mean gap', { exact: true })).toHaveCount(MEAN_GAP_SAMPLES);
      await expect(figures.getByText('9 valid cases', { exact: true })).toHaveCount(
        MEAN_GAP_SAMPLES,
      );
    });

    test('shows the second tab, and the list filtered on its own address', async ({ page }) => {
      await page.getByRole('tab', { name: 'Second panel' }).click();
      await expect(page.getByRole('tabpanel', { name: 'Second panel' })).toBeVisible();

      const samples = page.getByRole('search', { name: 'Samples', exact: true });
      await samples.getByRole('combobox', { name: 'State' }).selectOption('Closed');
      await samples.getByRole('button', { name: 'Apply' }).click();
      await expect(page).toHaveURL(/\/dev\/ui\?state=closed&q=$/u);
      await expect(samples.getByRole('combobox', { name: 'State' })).toHaveValue('closed');
    });
  });
}
