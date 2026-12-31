/**
 * The visit that every sweep of the interface makes: it opens a route of routes.ts, waits
 * until its screen is whole, and says whether the screen is built or still a placeholder,
 * its title alone. No list says which screen is built, so a sweep checks each one from the
 * day it merges.
 */
import { errors } from '@playwright/test';

import { expect, test } from '../fixtures/sweep-test';

import type { Lot1Route, ObjectRoute, Seed } from './routes';
import type { Page } from '@playwright/test';

/** What a visit found: the address that it opened, and whether its screen is built. */
export type Visit = Readonly<{ address: string; kind: 'placeholder' | 'built' }>;

// How long a screen that shows its title alone may take to show a block before the visit
// calls it a placeholder.
const LATE_BLOCK_MS = 2000;
/**
 * How long an assertion on a screen that has just changed may take: the accessibility watch
 * reads the whole document before it, for several seconds on a long screen such as the
 * parameters.
 */
export const WATCHED_ASSERTION_MS = 20_000;
// What a screen, or a block of it, says until it arrives.
const LOADING = 'Loading the screen';

/**
 * What `<main>` holds on the page of a missing item, and nothing else (CL-IHM-19). The template
 * starts at `main`, since one without a root also matches a part of the screen.
 */
export const MISSING_ITEM = `
- main:
  - /children: deep-equal
  - heading "This item no longer exists" [level=1]
  - link "Go to Home":
    - /url: /
`;

/** What `<main>` holds on the placeholder of a screen: its title, and nothing else. */
const titleAlone = (heading: string): string => `
- main:
  - /children: deep-equal
  - heading "${heading}" [level=1]
`;

/**
 * Whether every block of `<main>` has arrived: none says that it is loading, and React has
 * left no `<template>`, which holds the place of a block that has not arrived, or whose failure
 * the browser has yet to show, even where nothing says so. Runs in the page.
 */
const isWhole = (loading: string): boolean => {
  const main = globalThis.document.querySelector('main');
  return (
    main !== null && main.querySelector('template') === null && !main.textContent.includes(loading)
  );
};

/** Whether `<main>` holds more than a header with the title alone in it. Runs in the page. */
const hasMoreThanItsTitle = (): boolean => {
  const { document } = globalThis;
  const title = document.querySelector('main > header:only-child > h1:only-child');
  return document.querySelector('main') !== null && title === null;
};

/** Whether the screen that `page` shows is built, a block that comes late included. */
async function isBuilt(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(hasMoreThanItsTitle, undefined, { timeout: LATE_BLOCK_MS });
    return true;
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      return false;
    }
    throw error;
  }
}

/**
 * Opens `route` on `page`, on an object that `seed` writes when the route shows one, and waits
 * until the screen is whole. Fails unless the screen then has the route's own first-level
 * heading, so on the page of a missing item and on the error screen. A placeholder is named in
 * the report of the test, by an annotation. The owner is signed in.
 */
export async function visit(
  page: Page,
  seed: Seed,
  route: Lot1Route | ObjectRoute,
): Promise<Visit> {
  const address = 'seededAddress' in route ? await route.seededAddress(seed) : route.address;
  await page.goto(address);
  await expect
    .poll(async () => page.evaluate(isWhole, LOADING), `A block of ${address} never arrived`)
    .toBe(true);
  const kind = (await isBuilt(page)) ? 'built' : 'placeholder';
  // Last, since the page of a missing item may take the place of a header already shown. By its
  // name, which leaves out the definition that the button of a glossary term keeps hidden.
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveAccessibleName(
    route.heading,
    { timeout: WATCHED_ASSERTION_MS },
  );
  if (kind === 'placeholder') {
    test.info().annotations.push({ type: 'placeholder', description: address });
  }
  return { address, kind };
}

/**
 * After `visited`, the visit of `route`, opens the route with an identifier that matches
 * nothing, and gives what `<main>` must then hold: the page of a missing item. A placeholder,
 * which shows its title whatever the identifier, stays open instead, with its title alone.
 */
export async function openUnknown(
  page: Page,
  route: ObjectRoute,
  { kind }: Visit,
): Promise<string> {
  if (kind === 'placeholder') {
    return titleAlone(route.heading);
  }
  await page.goto(route.unknownAddress);
  return MISSING_ITEM;
}
