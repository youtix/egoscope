// Proves the order of the account journeys: the account project runs every spec file of
// e2e/account/, and none below it, with one worker, and each file is named
// journey-NNN-<name>.spec.ts, the access journeys at 000 and 010, the closing check at 999 and
// every other journey at a multiple of ten. The order holds because of Playwright's runner
// (1.65.1): `collectFiles` of lib/runner/index.js sorts the entries of each folder by their
// names; `createTestGroups` makes one group per worker hash and file, in that order; the
// Dispatcher takes its queue first in, first out, runs no more groups of a project at once than
// its `workers` allow (`_findFirstJobToRun`), and puts the rest of a failed file at the head of
// the queue; `FullProjectInternal` of lib/common/index.js lets no `--workers` override the
// project's. Three things that a file can say change the order, and the guard refuses each in
// the files of the folder: a worker hash of its own (a `test.use` or an extended `test`), a mode
// of its own, and a test lock, for which `_findFirstJobToRun` passes over a file whose lock
// another project holds, or, for the lock `-exclusive-`, while anything runs. It holds no list
// of the journeys: a new journey adds its file and edits no test.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ACCOUNT_JOURNEYS_MATCH, journeyFolderProblems } from './account-journeys';

const E2E = path.join(import.meta.dirname, '..', 'e2e');
const ACCOUNT_DIR = path.join(E2E, 'account');
// The two lines that the closing check holds.
const LOGS_IN = '    await logInAsOwner(page);';
const EXPECTS_HOME =
  "    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();";
const CLOSING_CHECK = ['test(…, async ({ page }) => {', LOGS_IN, EXPECTS_HOME, '});'].join('\n');
const PROBLEM_OF = {
  closing: 'does not log the owner in and expect Home, as the closing check does',
  lock: 'declares a test lock, which may let the files after it run before it',
  misnamed:
    'is not named journey-NNN-<name>.spec.ts: the word journey, three digits, then a kebab-case name of letters',
  mode: 'sets a mode of its own, which would change the order of its tests',
  unrun:
    'is no spec file, so its tests would never run: a journey ends in .spec.ts, and the name of a helper starts with another word than journey',
  worker:
    'uses or extends test, which may give its tests a worker of their own and move them out of their order',
};

/** A folder of the account journeys whose files hold the texts of `sources`. */
function folderOf(
  sources: Readonly<Record<string, string>>,
): Parameters<typeof journeyFolderProblems>[0] {
  return { files: Object.keys(sources), sources };
}

/** The folders of `root` and below it, as POSIX paths relative to `root`. */
function foldersBelow(root: string): readonly string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .map((folder) => folder.split(path.sep).join('/'));
}

// Two journeys at 040, one named with one word and one with three, two helpers, the access
// journeys and the closing check. Some of their words come near the forms that the guard refuses.
const VALID: Readonly<Record<string, string>> = {
  'journey-040-help-guide.spec.ts': "test.describe('the help guide', () => {});",
  'journey-999-closing-check.spec.ts': CLOSING_CHECK,
  'account-state.ts':
    '// No test.use( here, nor test.describe.configure, nor base.extend: a helper may name them.',
  'next-journey-rows.ts': 'export const ROWS = 3;',
  'journey-050-parameters.spec.ts':
    '// Five wrong passwords lock the account, no serial number, nothing in parallel: test.use it.',
  'journey-060-import-of-events.spec.ts': "test('…', () => { settings.serialized(); });",
  'journey-010-after-access.spec.ts': "test.describe('after the access journeys', () => {});",
  'journey-040-display-settings.spec.ts': "test.describe('the display settings', () => {});",
  'journey-000-access-journeys.spec.ts': "test.describe('the account journeys', () => {});",
};

/** The problems of the valid folder once `replacement` stands for `line` in its closing check. */
function closingWith(line: string, replacement: string): readonly string[] {
  const closing = CLOSING_CHECK.replace(line, () => replacement);
  return journeyFolderProblems(
    folderOf({ ...VALID, 'journey-999-closing-check.spec.ts': closing }),
  );
}

describe('the folder of the account journeys', () => {
  it('finds no problem in e2e/account/ as it stands, read from the disk with its subfolders', () => {
    const files = readdirSync(ACCOUNT_DIR, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(ACCOUNT_DIR, path.join(entry.parentPath, entry.name)))
      .map((file) => file.split(path.sep).join('/'));
    const sources = Object.fromEntries(
      files.map((file) => [file, readFileSync(path.join(ACCOUNT_DIR, file), 'utf8')]),
    );

    expect(files).toContain('journey-000-access-journeys.spec.ts');
    expect(journeyFolderProblems({ files, sources })).toStrictEqual([]);
  });

  it('finds no problem in a valid folder: the access journeys, two journeys of one number, names of one to three words, two helpers and the closing check', () => {
    expect(journeyFolderProblems(folderOf(VALID))).toStrictEqual([]);
  });

  it('names one problem for each file that would leave the run or change its order, in the order of the paths by code unit', () => {
    const sample = {
      ...VALID,
      'journey-999-closing-check.spec.ts': ['test(…, async ({ page }) => {', LOGS_IN, '});'].join(
        '\n',
      ),
      'journey-080-uses-test.spec.ts': "test.use({ signedIn: true });\ntest('…', () => {});",
      'nested/journey-050-nested.spec.ts': "test('…', () => {});",
      'journey-060-configured.spec.ts': "test.describe.configure({ mode: 'default' });",
      'journey-045-odd-number.spec.ts': "test('…', () => {});",
      'journey-999-another-end.spec.ts': CLOSING_CHECK,
      'journey-000-another-start.spec.ts': "test('…', () => {});",
      'journey-010-another-follow-up.spec.ts': "test('…', () => {});",
      'journey-070-serial.spec.ts': "test.describe.serial('…', () => {});",
      'journey-090-parallel.spec.ts': "test.describe.parallel('…', () => {});",
      'fixtures.ts': 'export const test = base.extend({});',
      'journey-110-forgotten.ts': "test('…', () => {});",
      'Journey-100-capital.spec.ts': "test('…', () => {});",
      '100-leading-number.spec.ts': "test('…', () => {});",
      'journey-100-script.spec.js': "test('…', () => {});",
      'journey-100-two_words.spec.ts': "test('…', () => {});",
    };

    expect(journeyFolderProblems(folderOf(sample))).toStrictEqual([
      `e2e/account/100-leading-number.spec.ts: ${PROBLEM_OF.misnamed}`,
      `e2e/account/Journey-100-capital.spec.ts: ${PROBLEM_OF.misnamed}`,
      `e2e/account/fixtures.ts: ${PROBLEM_OF.worker}`,
      'e2e/account/journey-000-another-start.spec.ts: holds 000, which only the access journeys hold',
      'e2e/account/journey-010-another-follow-up.spec.ts: holds 010, which only the access journeys hold',
      'e2e/account/journey-045-odd-number.spec.ts: holds 045, which is not a multiple of ten',
      `e2e/account/journey-060-configured.spec.ts: ${PROBLEM_OF.mode}`,
      `e2e/account/journey-070-serial.spec.ts: ${PROBLEM_OF.mode}`,
      `e2e/account/journey-080-uses-test.spec.ts: ${PROBLEM_OF.worker}`,
      `e2e/account/journey-090-parallel.spec.ts: ${PROBLEM_OF.mode}`,
      `e2e/account/journey-100-script.spec.js: ${PROBLEM_OF.misnamed}`,
      `e2e/account/journey-100-two_words.spec.ts: ${PROBLEM_OF.misnamed}`,
      `e2e/account/journey-110-forgotten.ts: ${PROBLEM_OF.unrun}`,
      'e2e/account/journey-999-another-end.spec.ts: holds 999, which only the closing check holds',
      `e2e/account/journey-999-closing-check.spec.ts: ${PROBLEM_OF.closing}`,
      'e2e/account/nested/journey-050-nested.spec.ts: lies in a subfolder, which the account project does not run',
    ]);
  });

  it.each([
    ['a word before journey', 'next-journey-040-x.spec.ts'],
    ['another extension', 'journey-040-x.spec.tsx'],
    ['two digits', 'journey-40-x.spec.ts'],
    ['four digits', 'journey-1000-x.spec.ts'],
    ['a digit in its first word', 'journey-040-lot2.spec.ts'],
    ['a digit in a later word', 'journey-040-help-lot2.spec.ts'],
    ['a capital in its first word', 'journey-040-helpGuide.spec.ts'],
    ['a capital in a later word', 'journey-040-help-Guide.spec.ts'],
    ['no name', 'journey-040-.spec.ts'],
    ['an empty word in the name', 'journey-040-help--guide.spec.ts'],
  ])('refuses the name of a spec file with %s, %s', (_, name) => {
    expect(journeyFolderProblems(folderOf({ ...VALID, [name]: '' }))).toStrictEqual([
      `e2e/account/${name}: ${PROBLEM_OF.misnamed}`,
    ]);
  });

  it('refuses an even number that is not a multiple of ten', () => {
    const name = 'journey-042-even-number.spec.ts';

    expect(journeyFolderProblems(folderOf({ ...VALID, [name]: '' }))).toStrictEqual([
      `e2e/account/${name}: holds 042, which is not a multiple of ten`,
    ]);
  });

  it.each([
    ['a spec file', 'journey-070-extends.spec.ts'],
    ['a helper', 'owner-test.ts'],
  ])('refuses an extension of test in %s, with the types of its fixtures or without', (_, name) => {
    const typed =
      "const test = base.extend<object, { owner: string }>({ owner: [async ({}, use) => { await use('…'); }, { scope: 'worker' }] });";

    for (const source of [typed, 'const test = base.extend({});']) {
      expect(journeyFolderProblems(folderOf({ ...VALID, [name]: source }))).toStrictEqual([
        `e2e/account/${name}: ${PROBLEM_OF.worker}`,
      ]);
    }
  });

  it.each([
    [
      'on a test',
      'journey-070-locks.spec.ts',
      "test('…', { lock: 'display-settings' }, async () => {});",
    ],
    [
      'on a describe, the exclusive one',
      'journey-070-locks.spec.ts',
      "test.describe('…', {\n  // Alone.\n  lock: ['-exclusive-'],\n}, () => {});",
    ],
    ['written as a shorthand', 'journey-070-locks.spec.ts', "test('…', { lock }, () => {});"],
    [
      'written as a shorthand among other details',
      'journey-070-locks.spec.ts',
      "test('…', { tag, lock, annotation }, () => {});",
    ],
    ['in the details of a helper', 'details.ts', "export const DETAILS = { lock: 'settings' };"],
  ])('refuses a test lock %s', (_, name, source) => {
    expect(journeyFolderProblems(folderOf({ ...VALID, [name]: source }))).toStrictEqual([
      `e2e/account/${name}: ${PROBLEM_OF.lock}`,
    ]);
  });

  it('names every problem of one file, in the order of the checks', () => {
    const sample = {
      ...VALID,
      'journey-075-all-wrong.spec.ts':
        "test.use({});\ntest.describe.configure({ mode: 'serial', lock: 'settings' });",
    };

    expect(journeyFolderProblems(folderOf(sample))).toStrictEqual([
      'e2e/account/journey-075-all-wrong.spec.ts: holds 075, which is not a multiple of ten',
      `e2e/account/journey-075-all-wrong.spec.ts: ${PROBLEM_OF.mode}`,
      `e2e/account/journey-075-all-wrong.spec.ts: ${PROBLEM_OF.worker}`,
      `e2e/account/journey-075-all-wrong.spec.ts: ${PROBLEM_OF.lock}`,
    ]);
  });

  it('asks the closing check for the login of the owner and for Home, each, neither left out nor commented out', () => {
    const wrong = [`e2e/account/journey-999-closing-check.spec.ts: ${PROBLEM_OF.closing}`];

    for (const line of [LOGS_IN, EXPECTS_HOME]) {
      expect(closingWith(line, '')).toStrictEqual(wrong);
      expect(closingWith(line, `//${line}`)).toStrictEqual(wrong);
    }
  });

  it('names the three files that the run needs when they are missing, after the problems of the others', () => {
    const sample = { 'journey-045-odd-number.spec.ts': '', 'account-state.ts': '' };

    expect(journeyFolderProblems(folderOf(sample))).toStrictEqual([
      'e2e/account/journey-045-odd-number.spec.ts: holds 045, which is not a multiple of ten',
      'e2e/account/journey-000-access-journeys.spec.ts: is missing: the access journeys open the run',
      'e2e/account/journey-010-after-access.spec.ts: is missing: it proves that the run goes on from the access journeys',
      'e2e/account/journey-999-closing-check.spec.ts: is missing: the closing check ends the run',
    ]);
  });

  it('finds no folder named account in e2e/ but e2e/account/, which the testMatch of the account project alone would also run', () => {
    expect(
      foldersBelow(E2E).filter((folder) => path.posix.basename(folder) === 'account'),
    ).toStrictEqual(['account']);
  });

  it('runs the account project on every spec file of e2e/account/, with one worker, and leaves the tests of a file in the order they are declared', async () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('EGOSCOPE_E2E_LOT1_PORT', '');
    vi.stubEnv('EGOSCOPE_E2E_ACCOUNT_PORT', '');
    vi.stubEnv('EGOSCOPE_E2E_FIRST_START_PORT', '');
    vi.stubEnv('EGOSCOPE_E2E_LOT2_PORT', '');
    vi.stubEnv('EGOSCOPE_E2E_GROUP', '');
    vi.resetModules();
    const { default: config } = await import('../playwright.config');
    const account = config.projects?.find(({ name }) => name === 'account');

    expect(ACCOUNT_JOURNEYS_MATCH).toBe('account/*.spec.ts');
    expect(config.fullyParallel).toBeUndefined();
    expect(account).toMatchObject({ testMatch: ACCOUNT_JOURNEYS_MATCH, workers: 1 });
    expect(account?.fullyParallel).toBeUndefined();
    expect(account?.testIgnore).toBeUndefined();
  });
});
