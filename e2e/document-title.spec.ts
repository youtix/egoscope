// Every document of the app carries one title in its head from its first bytes, and keeps
// it through every client navigation (IHM-61, WCAG 2.4.2 "Page Titled"): the screen
// reader's announcement of a new screen reads it as soon as the route changes.
import { recordTitleGaps } from './fixtures/document-titles';
import { expect, test } from './fixtures/test';

import type { TitleGap } from './fixtures/document-titles';
import type { Locator, Page } from '@playwright/test';

const TITLE = 'Egoscope';
// The namespace of an HTML element: the title of an `svg`, in that of SVG, names a drawing.
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
// The end of the head of a document, as the server writes it.
const HEAD_END = '</head>';
// The addresses that no link of the navigation leads to: the gallery, a Lot 2 screen
// while the lot is 1, which answers not found, and an address that matches no route,
// which shows the root not-found page.
const OTHER_ADDRESSES = ['/', '/dev/ui', '/alerts', '/no-screen-has-this-address'] as const;
// The login page, which a device without a session sees.
const LOG_IN = '/log-in?next=%2F';

/** The title elements of the HTML namespace in the head that the server writes for `address`. */
async function titlesOfHead(page: Page, address: string): Promise<readonly string[]> {
  const answer = await page.request.get(address);
  const html = await answer.text();
  const end = html.indexOf(HEAD_END);
  expect(end, `The document of ${address} has no end of head`).toBeGreaterThan(0);
  const head = html.slice(0, end);
  const titles = Array.from(
    head.matchAll(/<title\b[^>]*>(?<text>[^<]*)<\/title>/gu),
    (match) => match.groups?.['text'] ?? '',
  );
  expect(
    head.split(/<title\b/u).length - 1,
    `The head of ${address} has a title element that does not close`,
  ).toBe(titles.length);
  return titles;
}

/** The title elements of the HTML namespace of the live document: their text, and whether the head holds them. */
async function titlesOfDocument(page: Page): Promise<readonly unknown[]> {
  return page.evaluate(
    (namespace) =>
      Array.from(globalThis.document.getElementsByTagNameNS(namespace, 'title'), (title) => ({
        text: title.textContent,
        isInHead: title.parentElement === globalThis.document.head,
      })),
    HTML_NAMESPACE,
  );
}

/**
 * Checks that the document of `address` holds one title, "Egoscope", in the head that the
 * server writes and in the live document, and that the live document, once parsed, never
 * had another number of titles, nor an empty one, as `gaps` reads them.
 */
async function expectOneTitle(
  page: Page,
  address: string,
  gaps: () => Promise<readonly TitleGap[]>,
): Promise<void> {
  await test.step(address, async () => {
    expect(
      await titlesOfHead(page, address),
      `The head that the server writes for ${address}`,
    ).toStrictEqual([TITLE]);
    await page.goto(address);
    await expect(page).toHaveTitle(TITLE);
    await expect
      .poll(async () => titlesOfDocument(page), { message: `The live document of ${address}` })
      .toStrictEqual([{ text: TITLE, isInHead: true }]);
    expect(await gaps(), `The moments without one title at ${address}`).toStrictEqual([]);
  });
}

/** The addresses of the links that `links` finds, once the first one shows. */
async function addressesOf(links: Locator): Promise<readonly string[]> {
  await expect(links.first()).toBeVisible();
  const found = await links.all();
  const hrefs = await Promise.all(found.map(async (link) => link.getAttribute('href')));
  return hrefs.filter((href) => href !== null);
}

test.describe('the title of the documents', () => {
  for (const address of OTHER_ADDRESSES) {
    test(`[IHM-61] gives ${address} one title, Egoscope, in its head and in the live document`, async ({
      page,
    }) => {
      const gaps = await recordTitleGaps(page);

      await expectOneTitle(page, address, gaps);
      expect(await gaps()).toStrictEqual([]);
    });
  }

  test('[IHM-61] gives every screen of the navigation bar one title, Egoscope, in its head and in the live document', async ({
    page,
  }) => {
    const gaps = await recordTitleGaps(page);
    await page.goto('/');
    const addresses = await addressesOf(page.getByRole('navigation').getByRole('link'));

    expect(addresses.length).toBeGreaterThan(1);
    for (const address of addresses) {
      await expectOneTitle(page, address, gaps);
    }
  });

  test('[IHM-61] gives every screen of the More menu one title, Egoscope, in its head and in the live document', async ({
    page,
  }) => {
    const gaps = await recordTitleGaps(page);
    await page.goto('/more');
    const addresses = await addressesOf(page.getByRole('main').getByRole('list').getByRole('link'));

    expect(addresses.length).toBeGreaterThan(1);
    for (const address of addresses) {
      await expectOneTitle(page, address, gaps);
    }
  });

  test('[IHM-61] keeps one title, Egoscope, at every move of the navigation bar', async ({
    page,
  }) => {
    const gaps = await recordTitleGaps(page);
    await page.goto('/');
    const navigation = page.getByRole('navigation');
    const links = navigation.getByRole('link');
    await expect(links.first()).toBeVisible();
    // Each entry's name starts with a word of its own: Home's goes on with its count.
    const texts = await links.allInnerTexts();
    const names = texts.map((text) => text.trim().split(/\s/u, 1)[0] ?? '');
    const hrefs = await addressesOf(links);
    const entries = names.map((name, index) => ({ name, href: hrefs[index] ?? '' }));
    // From Home, to each other entry, then back to Home.
    const moves = [...entries.slice(1), ...entries.slice(0, 1)];

    expect(moves.length).toBeGreaterThan(1);
    for (const { name, href } of moves) {
      await navigation.getByRole('link', { name }).click();
      await expect(page).toHaveURL(href);
      await expect(page).toHaveTitle(TITLE);
    }
    expect(await gaps()).toStrictEqual([]);
  });

  test.describe('without a session', () => {
    test.use({ signedIn: false });

    test('[IHM-61] gives the login page one title, Egoscope, in its head and in the live document', async ({
      page,
    }) => {
      const gaps = await recordTitleGaps(page);

      await expectOneTitle(page, LOG_IN, gaps);
      expect(await gaps()).toStrictEqual([]);
    });
  });
});
