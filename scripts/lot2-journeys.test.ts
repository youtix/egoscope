// Proves the rules of e2e/lot2-installation/: its project runs every spec file of the folder,
// and none below it, on a phone, with one worker, so in the order of their names, for the reasons
// that account-journeys.test.ts gives; each file is named journey-NNN-<name>.spec.ts, the start at
// 000 and every other journey at a multiple of ten; none sets the server's clock by itself; and
// the secrets of its server are held by no other than those that need them.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { TEST_CRON_SECRET, TEST_TELEGRAM_WEBHOOK_SECRET } from '../e2e/fixtures/hermetic-server';
import { lot2JourneyFolderProblems, LOT_2_INSTALLATION_MATCH } from './lot2-journeys';

import type { SessionOptions } from '../e2e/fixtures/test';
import type { PlaywrightTestConfig } from '@playwright/test';

const FOLDER = 'e2e/lot2-installation';
const FOLDER_DIR = path.join(import.meta.dirname, '..', FOLDER);
const START = 'journey-000-start.spec.ts';
const WORKER_PROBLEM =
  'uses or extends test, which may give its tests a worker of their own and move them out of their order';
const CLOCK_PROBLEM =
  'names /api/test/clock: the clock moves through e2e/fixtures/ticks.ts, which never sets it back';

// The start, two journeys of one number, the last one, and a helper that names the shared clocks.
const VALID: Readonly<Record<string, string>> = {
  [START]: "await startClocks(page, '2026-11-07T13:00:00Z');",
  'journey-010-alert-to-validation.spec.ts': "test('…', () => {});",
  'journey-010-webhook.spec.ts': "test('…', () => {});",
  'journey-900-late-collection.spec.ts': "test('…', () => {});",
  'steps.ts': "import { moveClocks } from '../fixtures/ticks';",
};

/** The problems of a folder whose files hold the texts of `sources`. */
const problemsOf = (sources: Readonly<Record<string, string>>): readonly string[] =>
  lot2JourneyFolderProblems({ files: Object.keys(sources), sources });

/** The configuration, as Playwright loads it with no group. */
async function loadConfig(): Promise<PlaywrightTestConfig<SessionOptions>> {
  vi.stubEnv('CI', '');
  vi.stubEnv('EGOSCOPE_E2E_GROUP', '');
  vi.resetModules();
  const { default: config } = await import('../playwright.config');
  return config;
}

describe('the folder of the Lot 2 installation journeys', () => {
  it('finds no problem in e2e/lot2-installation/ as it stands, read from the disk with its subfolders', () => {
    const files = readdirSync(FOLDER_DIR, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(FOLDER_DIR, path.join(entry.parentPath, entry.name)))
      .map((file) => file.split(path.sep).join('/'));
    const sources = Object.fromEntries(
      files.map((file) => [file, readFileSync(path.join(FOLDER_DIR, file), 'utf8')]),
    );

    expect(files).toContain(START);
    expect(lot2JourneyFolderProblems({ files, sources })).toStrictEqual([]);
  });

  it('finds no problem in a valid folder: the start, two journeys of one number, the last one and a helper', () => {
    expect(problemsOf(VALID)).toStrictEqual([]);
  });

  it('names one problem for each file that breaks a rule, in the order of the paths, with its exact text', () => {
    const sample = {
      ...VALID,
      '020-no-prefix.spec.ts': '',
      'journey-000-another-start.spec.ts': '',
      'journey-020-clock.spec.ts': "await request.post('/api/test/clock', { data: { at } });",
      'journey-025-odd-number.spec.ts': '',
      'journey-030-locks.spec.ts': "test('…', { lock: 'settings' }, () => {});",
      'journey-040-serial.spec.ts': "test.describe.serial('…', () => {});",
      'journey-050-permissions.spec.ts': "test.use({ permissions: ['clipboard-read'] });",
      'journey-060-forgotten.ts': '',
      'nested/journey-070-nested.spec.ts': '',
      'owner-test.ts': 'export const test = base.extend({});',
      'reset.ts': 'await request.post(`/api/test/clock`, { data: { release: true } });',
    };

    expect(problemsOf(sample)).toStrictEqual([
      `${FOLDER}/020-no-prefix.spec.ts: is not named journey-NNN-<name>.spec.ts: the word journey, three digits, then a kebab-case name of letters`,
      `${FOLDER}/journey-000-another-start.spec.ts: holds 000, which only journey-000-start.spec.ts holds`,
      `${FOLDER}/journey-020-clock.spec.ts: ${CLOCK_PROBLEM}`,
      `${FOLDER}/journey-025-odd-number.spec.ts: holds 025, which is not a multiple of ten`,
      `${FOLDER}/journey-030-locks.spec.ts: declares a test lock, which may let the files after it run before it`,
      `${FOLDER}/journey-040-serial.spec.ts: sets a mode of its own, which would change the order of its tests`,
      `${FOLDER}/journey-050-permissions.spec.ts: ${WORKER_PROBLEM}`,
      `${FOLDER}/journey-060-forgotten.ts: is no spec file, so its tests would never run: a journey ends in .spec.ts, and the name of a helper starts with another word than journey`,
      `${FOLDER}/nested/journey-070-nested.spec.ts: lies in a subfolder, which the phone-lot2-installation project does not run`,
      `${FOLDER}/owner-test.ts: ${WORKER_PROBLEM}`,
      `${FOLDER}/reset.ts: ${CLOCK_PROBLEM}`,
    ]);
  });

  it('names the start when it is missing', () => {
    expect(problemsOf({ 'journey-010-webhook.spec.ts': '' })).toStrictEqual([
      `${FOLDER}/${START}: is missing: it opens the run at the earliest instant`,
    ]);
  });
});

describe('the run of the Lot 2 installation journeys', () => {
  it('takes every spec file of the folder, on a phone alone, with one worker, and leaves the tests of a file in the order they are declared', async () => {
    const config = await loadConfig();
    const running = config.projects?.filter(({ testMatch }) =>
      String(testMatch).startsWith('lot2-installation/'),
    );

    expect(LOT_2_INSTALLATION_MATCH).toBe('lot2-installation/*.spec.ts');
    expect(config.fullyParallel).toBeUndefined();
    expect(running).toMatchObject([
      {
        name: 'phone-lot2-installation',
        testMatch: LOT_2_INSTALLATION_MATCH,
        workers: 1,
        use: { isMobile: true },
      },
    ]);
    expect(running?.[0]?.fullyParallel).toBeUndefined();
    expect(running?.[0]?.testIgnore).toBeUndefined();
  });

  it('[TRV-64] [TRV-65] gives the secret of the tick to the servers of the Lot 1 journey and of the Lot 2 installation alone, that of the webhook to the latter alone, and no two secrets the same value', async () => {
    const { webServer } = await loadConfig();
    const servers = Array.isArray(webServer) ? webServer : [];
    const holdersOf = (secret: string): readonly (string | undefined)[] =>
      servers.filter(({ env = {} }) => Object.values(env).includes(secret)).map(({ name }) => name);
    const ledgerKeys = servers.map(({ env }) => env?.['FINGERPRINT_KEY']);

    expect(holdersOf(TEST_CRON_SECRET)).toStrictEqual(['lot 1 journey', 'lot 2 installation']);
    expect(holdersOf(TEST_TELEGRAM_WEBHOOK_SECRET)).toStrictEqual(['lot 2 installation']);
    expect(new Set([TEST_CRON_SECRET, TEST_TELEGRAM_WEBHOOK_SECRET, ...ledgerKeys]).size).toBe(3);
  });
});
