// Proves the order of the account journeys: the account project runs the one list of
// journey-order.ts, which calls every journey file of e2e/account/ once, in the order of
// ACCOUNT_JOURNEYS, and no journey runs its tests in a mode of its own.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ACCOUNT_JOURNEYS, ACCOUNT_ORDER, journeyOrder } from './journey-order';

const E2E = path.join(import.meta.dirname, '..', 'e2e');
const ACCOUNT_DIR = path.join(E2E, 'account');
const SPEC = '.spec.ts';
// A mode of Playwright that would change how the tests of a journey file run.
const MODE = /\.(?:configure|serial|parallel)\b/u;
// A test, a hook or a `test.use` that a journey file declares outside its function, where it
// runs when the list imports the file, before the journeys above it, or applies to them all.
const TOP_LEVEL_TEST = /^test\b/mu;
const NEITHER = 'is neither a comment, an import of a journey nor a call of one';

/** `names`, sorted the same way on every machine. */
function sorted(names: readonly string[]): readonly string[] {
  return names.toSorted((left, right) => left.localeCompare(right, 'en'));
}

describe('the order of the account journeys', () => {
  it('runs the journeys that the list calls, in the order of ACCOUNT_JOURNEYS, with no problem', () => {
    const source = readFileSync(path.join(E2E, ACCOUNT_ORDER), 'utf8');

    expect(ACCOUNT_ORDER).toBe('account/journey-order.spec.ts');
    expect(journeyOrder(source)).toStrictEqual({ files: ACCOUNT_JOURNEYS, problems: [] });
  });

  it('finds no spec file in e2e/account/ or its subfolders but the list and the journeys of ACCOUNT_JOURNEYS', () => {
    const specs = readdirSync(ACCOUNT_DIR, { encoding: 'utf8', recursive: true }).filter((name) =>
      name.endsWith(SPEC),
    );

    expect(sorted(specs)).toStrictEqual(
      sorted(['journey-order.spec.ts', ...ACCOUNT_JOURNEYS.map((file) => `${file}${SPEC}`)]),
    );
  });

  it.each(ACCOUNT_JOURNEYS)(
    'lets %s set no mode of its own and declare no test outside its function',
    (file) => {
      const source = readFileSync(path.join(ACCOUNT_DIR, `${file}${SPEC}`), 'utf8');

      expect(source).not.toMatch(MODE);
      expect(source).not.toMatch(TOP_LEVEL_TEST);
    },
  );

  it('leaves the tests of a file in the order they are declared: the configuration sets no fullyParallel', async () => {
    vi.resetModules();
    const { default: config } = await import('../playwright.config');

    expect(config.fullyParallel).toBeUndefined();
    expect(config.projects?.find(({ name }) => name === 'account')?.testMatch).toBe(ACCOUNT_ORDER);
  });

  it('refuses a list that calls its journeys in order but does not end with the closing check', () => {
    const sample = [
      "import { expect, test } from '../fixtures/test';",
      "import { accessJourneys } from './access-journeys.spec';",
      "import { logInAsOwner } from './account-state';",
      '',
      'accessJourneys();',
      "test.describe('the end of the account journeys', () => {",
      "  test('finds the account as the access journeys left it', async ({ page }) => {",
      '    await logInAsOwner(page);',
      '  });',
      '});',
      '',
    ].join('\n');

    expect(journeyOrder(sample)).toStrictEqual({
      files: ['access-journeys'],
      problems: [
        ...[6, 7, 8, 9, 10].map(
          (line) => `e2e/account/journey-order.spec.ts:${String(line)}: ${NEITHER}`,
        ),
        'e2e/account/journey-order.spec.ts:11: ends without the closing check',
      ],
    });
  });

  it('refuses a list whose closing check stands above a call instead of at its end', () => {
    const sample = [
      "import { expect, test } from '../fixtures/test';",
      "import { accessJourneys } from './access-journeys.spec';",
      "import { logInAsOwner } from './account-state';",
      '',
      "test.describe('the end of the account journeys', () => {",
      "  test('finds the account as the access journeys left it', async ({ page }) => {",
      '    await logInAsOwner(page);',
      "    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();",
      '  });',
      '});',
      'accessJourneys();',
      '',
    ].join('\n');

    expect(journeyOrder(sample)).toStrictEqual({
      files: ['access-journeys'],
      problems: [
        ...[5, 6, 7, 8, 9, 10].map(
          (line) => `e2e/account/journey-order.spec.ts:${String(line)}: ${NEITHER}`,
        ),
        'e2e/account/journey-order.spec.ts:12: ends without the closing check',
      ],
    });
  });

  it('passes blank lines and comments, and refuses every other line that is not an import of a journey or its one call, and a list without its closing check', () => {
    const sample = [
      '// A list of journeys.',
      '',
      'accessJourneys();',
      "import { accessJourneys } from './access-journeys.spec';",
      "import { afterAccess } from './access-journeys.spec';",
      "import { accountHelpGuide } from './account-help-guide.spec';",
      "import { settings } from './settings-account.spec';",
      'accessJourneys();',
      'afterAccess();',
      'accountHelpGuide();',
      'accessJourneys();',
      "test('a journey of its own', () => {});",
      "import { helpGuide } from '../help-guide.spec';",
      "import { helpGuide } from './help-guide';",
      'accountHelpGuide()',
      'if (ready) accountHelpGuide();',
      'accountHelpGuide(); accessJourneys();',
      " import { afterAccess } from './after-access.spec';",
      "import { afterAccess } from './after-access.spec'; afterAccess();",
      ' // An indented comment.',
    ].join('\n');

    expect(journeyOrder(sample)).toStrictEqual({
      files: ['access-journeys', 'account-help-guide'],
      problems: [
        'e2e/account/journey-order.spec.ts:3: calls accessJourneys, which no import above brings',
        'e2e/account/journey-order.spec.ts:5: imports afterAccess from ./access-journeys.spec, which is not the function named after that file',
        'e2e/account/journey-order.spec.ts:7: imports settings from ./settings-account.spec, which is not the function named after that file',
        'e2e/account/journey-order.spec.ts:9: calls afterAccess, which no import above brings',
        'e2e/account/journey-order.spec.ts:11: calls accessJourneys again',
        ...[12, 13, 14, 15, 16, 17, 18, 19, 20].map(
          (line) => `e2e/account/journey-order.spec.ts:${String(line)}: ${NEITHER}`,
        ),
        'e2e/account/journey-order.spec.ts:20: ends without the closing check',
      ],
    });
  });
});
