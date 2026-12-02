/**
 * The recorder of the moments when a document has no title, or more than one: the
 * document's head must keep one title element through every client navigation,
 * redirect and change of search parameters (IHM-61, WCAG 2.4.2 "Page Titled"), since
 * the screen reader's announcement of a new screen reads it at once.
 */
import type { Page } from '@playwright/test';

/** A moment when the document at `address` had `titles` title elements, `title` its title. */
export type TitleGap = Readonly<{ address: string; titles: number; title: string }>;

/** What the page script needs: the binding that tells the test, and the namespace of HTML. */
type Telling = Readonly<{ binding: string; namespace: string }>;

const TELLING: Telling = {
  binding: '__egoscopeTitleGap',
  namespace: 'http://www.w3.org/1999/xhtml',
};

/**
 * Tells the test, through `binding`, each time the document's DOM changes into a state
 * that has no title element of the HTML namespace, more than one, or an empty
 * `document.title`. The title of an `svg`, in the namespace of SVG, names a drawing and
 * is not counted. Armed at `DOMContentLoaded`, so that a document still being parsed,
 * whose head is not complete yet, is not counted. Runs in the page, in every new
 * document, before the document's own scripts.
 */
function tellTitleGaps({ binding, namespace }: Telling): void {
  const check = (): void => {
    const tell: unknown = Reflect.get(globalThis, binding);
    const titles = document.getElementsByTagNameNS(namespace, 'title').length;
    if (typeof tell !== 'function' || (titles === 1 && document.title !== '')) {
      return;
    }
    const address = `${location.pathname}${location.search}`;
    Reflect.apply(tell, globalThis, [{ address, titles, title: document.title }]);
  };
  document.addEventListener('DOMContentLoaded', () => {
    check();
    new MutationObserver(check).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
}

/** Whether `value` is a moment that the page script told. */
function isTitleGap(value: unknown): value is TitleGap {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'address') === 'string' &&
    typeof Reflect.get(value, 'titles') === 'number' &&
    typeof Reflect.get(value, 'title') === 'string'
  );
}

/**
 * Records, from the next document that `page` loads, every moment when its document has
 * no title, or more than one. Returns the function that reads the records: they outlive
 * the document that made them, each one reaching the test as the page makes it, and the
 * function first makes a round trip to the document that the page shows, which answers
 * after every record that the page made before, so that none is still on its way.
 */
export async function recordTitleGaps(page: Page): Promise<() => Promise<readonly TitleGap[]>> {
  const gaps: TitleGap[] = [];
  await page.exposeBinding(TELLING.binding, (_source, gap: unknown) => {
    if (isTitleGap(gap)) {
      gaps.push(gap);
    }
  });
  await page.addInitScript(tellTitleGaps, TELLING);
  return async () => {
    await page.evaluate(() => globalThis.document.readyState);
    return [...gaps];
  };
}
