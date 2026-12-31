/**
 * What the Playwright override of eslint.config.ts restricts in the end-to-end
 * specs and their helpers, on top of Playwright's recommended rules (CLAUDE.md,
 * "End-to-end tests"); eslint-playwright.test.ts probes the whole override.
 *
 * - A spec takes `test` and `expect` from e2e/fixtures/test.ts, which checks
 *   every page that a test visits for accessibility.
 * - A file of a folder of sweeps, a helper included, takes them from
 *   e2e/fixtures/sweep-test.ts, and seeds through its `instance` alone: the tests of a
 *   worker then share their rows, where those of each test would pile up on the server.
 * - No test is skipped, left to fix or expected to fail, in any form: on `test`,
 *   on `test.describe`, or on a test's info, whatever its name or however it is
 *   reached. Playwright's `no-skipped-test` finds a test's info only as a named
 *   parameter, and nothing of Playwright's refuses `fail`.
 * - No test dispatches an event of its own on a locator: no person's input makes
 *   it, and it is the one action on a locator that Playwright runs no handler
 *   before, so the accessibility watch could not check the page first.
 */

/** Playwright's own `test` and `expect`, which lack the accessibility check. */
export const E2E_TEST_IMPORT = {
  name: '@playwright/test',
  importNames: ['test', 'expect'],
  message:
    'Import test and expect from e2e/fixtures/test.ts, which checks every page that a test visits for accessibility.',
};

const SWEEP_TEST =
  'Import test and expect from e2e/fixtures/sweep-test.ts, which checks every page that a test visits for accessibility and shares the rows of a worker between its tests: rows of each test pile up on the one server of the sweeps.';

/**
 * What a file of a folder of sweeps imports from e2e/fixtures/sweep-test.ts instead: the
 * `test` and `expect` of Playwright and of the other specs, and the seed of an instance of
 * a test's own. The other names of these files, types above all, stay free.
 */
export const E2E_SWEEP_IMPORTS = {
  paths: [{ ...E2E_TEST_IMPORT, message: SWEEP_TEST }],
  patterns: [
    {
      regex: String.raw`(?:^|/)fixtures/test(?:\.ts)?$`,
      importNames: ['test', 'expect'],
      message: SWEEP_TEST,
    },
    {
      regex: String.raw`(?:^|/)fixtures/instances(?:\.ts)?$`,
      importNames: ['instanceKey', 'seedInstance'],
      message:
        'Seed through the `instance` of e2e/fixtures/sweep-test.ts, with a numbered copy for each further row: the tests of a worker share its rows, and rows of each test pile up on the one server of the sweeps.',
    },
  ],
};

/**
 * The three annotations of Playwright that leave a test unrun or expect it to
 * fail, whether their name is written as such or as a string; and the event that
 * a locator dispatches, named by its type, which the DOM's own `dispatchEvent`
 * never takes.
 */
export const E2E_SYNTAX = [
  {
    selector:
      'MemberExpression:matches([property.name=/^(?:skip|fixme|fail)$/u], [property.value=/^(?:skip|fixme|fail)$/u])',
    message:
      '`skip`, `fixme` and `fail` leave a test unrun or turn its failure into a pass: a test runs and passes, or it is deleted.',
  },
  {
    selector:
      "CallExpression[callee.property.name='dispatchEvent']:matches([arguments.0.type='Literal'], [arguments.0.type='TemplateLiteral'])",
    message:
      '`dispatchEvent` makes an event that no person makes, and the accessibility watch cannot check the page before it: act with the locator as a person would.',
  },
];
