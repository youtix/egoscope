import { defineConfig, devices } from '@playwright/test';

import {
  accountServer,
  accountServerUrl,
  firstStartServer,
  firstStartServerUrl,
  hermeticServer,
  lot1JourneyServer,
  lot1JourneyServerUrl,
  lot2InstallationServer,
  lot2InstallationServerUrl,
  lot2SweepsServer,
  lot2SweepsServerUrl,
  serverUrl,
  sweepsServer,
  sweepsServerUrl,
} from './e2e/fixtures/hermetic-server';
import { ACCOUNT_JOURNEYS_MATCH } from './scripts/account-journeys';
import { entriesOfGroup, shardOf } from './scripts/e2e-groups';
import { LOT_2_INSTALLATION_MATCH } from './scripts/lot2-journeys';

import type { SessionOptions } from './e2e/fixtures/test';

// Several agents share one small machine: locally, the tests use at most half the
// cores. CI runners are dedicated, so CI keeps Playwright's default.
const isCi = process.env['CI'] === 'true';

// The group of projects that this runner of CI runs, whole or by its share of the spec files,
// with the servers of the group (scripts/e2e-groups.ts): unset, every project runs, against
// every server.
const group = process.env['EGOSCOPE_E2E_GROUP'];

// Each spec runs on the server of its own lot only.
const LOT_2_SPECS = 'lot2/**';
// The guard spec starts servers of its own and opens no page: one project runs it.
const GUARD_SPEC = 'hermetic-guard.spec.ts';
// The journeys that change the account, or a state of the whole installation, run on a
// server of their own, in one project.
const ACCOUNT_SPECS = 'account/**';
// The journeys of a first start, which only read, run on a server of their own.
const FIRST_START_SPECS = 'first-start/**';
// The sweeps of the interface, on a state of the whole installation that they choose, and
// the Lot 1 journey, from an empty installation, run on a server of their own each.
const SWEEPS_SPECS = 'sweeps/**';
const LOT_1_JOURNEY_SPECS = 'lot1-journey/**';
// The Lot 2 journeys of the whole installation, and the sweeps of Lot 2, run on a server of
// their own each.
const LOT_2_INSTALLATION_SPECS = 'lot2-installation/**';
const LOT_2_SWEEPS_SPECS = 'lot2-sweeps/**';
// What the Lot 1 server does not run: the specs of every other server.
const OWN_SERVER_SPECS = [
  LOT_2_SPECS,
  ACCOUNT_SPECS,
  FIRST_START_SPECS,
  SWEEPS_SPECS,
  LOT_1_JOURNEY_SPECS,
  LOT_2_INSTALLATION_SPECS,
  LOT_2_SWEEPS_SPECS,
];

// The two themes that the app follows (IHM-63), one per device: every page that a
// spec visits is checked in both.
const DESKTOP = { ...devices['Desktop Chrome'], colorScheme: 'light' } as const;
const PHONE = { ...devices['Pixel 7'], colorScheme: 'dark' } as const;

/**
 * The end-to-end tests: the production build of the app, in the hermetic mode, in
 * Chromium on a desktop and on a phone, with one server per lot. `bun run e2e`
 * runs them; CLAUDE.md, "End-to-end tests", gives the conventions.
 */
export default defineConfig<SessionOptions>({
  testDir: 'e2e',
  // Vitest owns the .test.ts suffix.
  testMatch: '**/*.spec.ts',
  forbidOnly: true,
  retries: 0,
  shard: shardOf(group),
  ...(!isCi && { workers: '50%' }),
  // The report, its trace viewer included, and the traces and screenshots of the
  // failed tests go under reports/, which no tool reads, like every other report.
  outputDir: 'reports/e2e/results',
  // The list reporter prints each test with its duration, in CI after the github one,
  // which annotates the failures.
  reporter: [
    ...(isCi ? [['github'] as const] : []),
    ['list'],
    ['html', { open: 'never', outputFolder: 'reports/e2e/report' }],
  ],
  use: {
    // The device's language and time zone, the app's defaults, on every machine.
    locale: 'en-US',
    timezoneId: 'Europe/Paris',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: entriesOfGroup(group, 'servers', [
    hermeticServer(1),
    // The next four start once the Lot 1 server listens, on the build that it made.
    accountServer(),
    firstStartServer(),
    sweepsServer(),
    lot1JourneyServer(),
    // --- Slot: the Lot 2 server -------------------------------------------------------
    // A second hermetic server, with EGOSCOPE_LOT=2, on a port of its own, from a build
    // in a folder of its own, which it makes once the servers of the Lot 1 build listen.
    hermeticServer(2),
    // The last two start once the Lot 2 server listens, on the build that it made.
    lot2InstallationServer(),
    lot2SweepsServer(),
  ]),
  projects: entriesOfGroup(group, 'projects', [
    {
      name: 'desktop',
      testIgnore: OWN_SERVER_SPECS,
      use: { ...DESKTOP, baseURL: serverUrl(1) },
    },
    {
      name: 'phone',
      testIgnore: [...OWN_SERVER_SPECS, GUARD_SPEC],
      use: { ...PHONE, baseURL: serverUrl(1) },
    },
    // The account journeys, which open their sessions themselves, on the desktop, the phone
    // joining as a second device. They are one spec file each, and run one file at a time on
    // the account server, in the order of their names, which scripts/account-journeys.test.ts
    // pins; a file's tests run in the order they are declared.
    {
      name: 'account',
      testMatch: ACCOUNT_JOURNEYS_MATCH,
      workers: 1,
      use: { ...DESKTOP, baseURL: accountServerUrl(), signedIn: false },
    },
    // The journeys of a first start, signed in, on the desktop and on the phone, so that
    // the first-start state of each page is checked in both themes.
    {
      name: 'desktop-first-start',
      testMatch: `${FIRST_START_SPECS}/*.spec.ts`,
      use: { ...DESKTOP, baseURL: firstStartServerUrl() },
    },
    {
      name: 'phone-first-start',
      testMatch: `${FIRST_START_SPECS}/*.spec.ts`,
      use: { ...PHONE, baseURL: firstStartServerUrl() },
    },
    // --- Slot: the Lot 2 projects ----------------------------------------------------
    // The specs under e2e/lot2/, and only those, on the desktop and on the phone, against
    // the Lot 2 server.
    {
      name: 'desktop-lot2',
      testMatch: `${LOT_2_SPECS}/*.spec.ts`,
      use: { ...DESKTOP, baseURL: serverUrl(2) },
    },
    {
      name: 'phone-lot2',
      testMatch: `${LOT_2_SPECS}/*.spec.ts`,
      use: { ...PHONE, baseURL: serverUrl(2) },
    },
    // The sweeps of the interface, on the desktop and on the phone, so that each screen is
    // checked in both themes; then the Lot 1 journey, on the phone alone.
    {
      name: 'desktop-sweeps',
      testMatch: `${SWEEPS_SPECS}/*.spec.ts`,
      use: { ...DESKTOP, baseURL: sweepsServerUrl() },
    },
    {
      name: 'phone-sweeps',
      testMatch: `${SWEEPS_SPECS}/*.spec.ts`,
      use: { ...PHONE, baseURL: sweepsServerUrl() },
    },
    {
      name: 'phone-lot1-journey',
      testMatch: `${LOT_1_JOURNEY_SPECS}/*.spec.ts`,
      use: { ...PHONE, baseURL: lot1JourneyServerUrl() },
    },
    // The Lot 2 journeys of the whole installation, on the phone alone, one file at a time in
    // the order of their names, which scripts/lot2-journeys.test.ts pins; then the sweeps of
    // Lot 2, on the desktop and on the phone.
    {
      name: 'phone-lot2-installation',
      testMatch: LOT_2_INSTALLATION_MATCH,
      workers: 1,
      use: { ...PHONE, baseURL: lot2InstallationServerUrl() },
    },
    {
      name: 'desktop-lot2-sweeps',
      testMatch: `${LOT_2_SWEEPS_SPECS}/*.spec.ts`,
      use: { ...DESKTOP, baseURL: lot2SweepsServerUrl() },
    },
    {
      name: 'phone-lot2-sweeps',
      testMatch: `${LOT_2_SWEEPS_SPECS}/*.spec.ts`,
      use: { ...PHONE, baseURL: lot2SweepsServerUrl() },
    },
  ]),
});
