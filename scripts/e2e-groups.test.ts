// Proves the split of the end-to-end tests over the runners of CI: each group of
// scripts/e2e-groups.ts loads whole projects of playwright.config.ts, unchanged, with the
// servers that they ask; every project is in exactly one group, every group has each of its
// shards on exactly one runner, and every spec file under e2e/ runs in some project, so that
// each pair of a project and a spec file runs on exactly one runner; the account journeys are
// never sharded; and the matrix of the real workflow is the table of the runners.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { E2E_GROUPS, E2E_RUNNERS } from './e2e-groups';

import type { SessionOptions } from '../e2e/fixtures/test';
import type { PlaywrightTestConfig } from '@playwright/test';

const ROOT = path.join(import.meta.dirname, '..');
// Where Next.js says it listens, as `next start --hostname 127.0.0.1 --port 0` prints it.
const LISTENING = '- Local:         http://127.0.0.1:43123';
// A port of its own for each server, under the variable that its projects read.
const PORTS = {
  EGOSCOPE_E2E_LOT1_PORT: '43123',
  EGOSCOPE_E2E_ACCOUNT_PORT: '43124',
  EGOSCOPE_E2E_FIRST_START_PORT: '43125',
  EGOSCOPE_E2E_LOT2_PORT: '43126',
  EGOSCOPE_E2E_SWEEPS_PORT: '43127',
  EGOSCOPE_E2E_LOT1_JOURNEY_PORT: '43128',
  EGOSCOPE_E2E_LOT2_INSTALLATION_PORT: '43129',
  EGOSCOPE_E2E_LOT2_SWEEPS_PORT: '43130',
};
const PORT_OF = new Map(Object.entries(PORTS));
const GROUP_NAMES = [
  'desktop',
  'phone',
  'other-servers',
  'whole-app',
  'lot2-installation',
  'lot2-sweeps',
];
const RUNNER_NAMES = [
  'desktop-1',
  'desktop-2',
  'phone-1',
  'phone-2',
  'other-servers',
  'whole-app-1',
  'whole-app-2',
  'whole-app-3',
  'whole-app-4',
  'whole-app-5',
  'whole-app-6',
  'lot2-installation',
  'lot2-sweeps',
];
// Every value that EGOSCOPE_E2E_GROUP takes, as the refusal of any other lists them.
const VALUES =
  'desktop, desktop-1, desktop-2, phone, phone-1, phone-2, other-servers, whole-app, ' +
  'whole-app-1, whole-app-2, whole-app-3, whole-app-4, whole-app-5, whole-app-6, ' +
  'lot2-installation, lot2-sweeps';
// The start of Playwright, which compiles and loads every spec file, on a busy machine.
const LIST_TIMEOUT_MS = 120_000;
// The list of the tests takes about a third of a megabyte: room for a suite many times larger.
const LIST_LIMIT_BYTES = 64 * 1024 * 1024;

// What a test reads of the list that Playwright's JSON reporter prints: one suite per file.
const LISTED_FILE = z.object({ file: z.string() });
const LISTED = z.object({
  suites: z.array(LISTED_FILE),
  errors: z.array(z.unknown()),
});

const STEP = z.looseObject({ run: z.string().optional(), name: z.string().optional() });
const PLAYWRIGHT_JOB = z.object({
  'timeout-minutes': z.number(),
  strategy: z.unknown(),
  steps: z.array(STEP),
});
const FINAL_JOB = z.object({ needs: z.unknown() });
const JOBS = z.object({ playwright: PLAYWRIGHT_JOB, e2e: FINAL_JOB });
const E2E_WORKFLOW = z.object({ jobs: JOBS });

/** The configuration as a runner or a group loads it, or as `bun run e2e` does without one. */
async function loadConfig(group?: string): Promise<PlaywrightTestConfig<SessionOptions>> {
  vi.stubEnv('EGOSCOPE_E2E_GROUP', group);
  vi.resetModules();
  const { default: config } = await import('../playwright.config');
  return config;
}

/** The web servers of `config`, in their order. */
function serversOf({ webServer = [] }: PlaywrightTestConfig<SessionOptions>) {
  return Array.isArray(webServer) ? webServer : [webServer];
}

/** The job `playwright` and the final job of the repository's own e2e.yml. */
function realJobs(): z.infer<typeof JOBS> {
  const text = readFileSync(path.join(ROOT, '.github/workflows/e2e.yml'), 'utf8');
  return E2E_WORKFLOW.parse(parse(text)).jobs;
}

const sorted = (names: readonly string[]): string[] =>
  names.toSorted((left, right) => left.localeCompare(right, 'en'));

/** Loads the configuration as a developer's machine does, on the ports of `PORTS`. */
function stubEnvironment(): void {
  vi.stubEnv('CI', '');
  for (const [variable, port] of PORT_OF) {
    vi.stubEnv(variable, port);
  }
}

describe('the groups of the end-to-end tests', () => {
  beforeEach(stubEnvironment);

  it('puts every project in exactly one group, as the full configuration declares it', async () => {
    const full = await loadConfig();
    const joined: unknown[] = [];
    for (const { name } of E2E_GROUPS) {
      const { projects = [] } = await loadConfig(name);
      joined.push(...projects);
    }

    expect(joined).toStrictEqual(full.projects);
    expect(E2E_GROUPS.flatMap(({ projects }) => projects)).toStrictEqual(
      full.projects?.map(({ name }) => name),
    );
  });

  it.each([
    { group: 'desktop', names: ['lot 1'] },
    { group: 'phone', names: ['lot 1'] },
    { group: 'other-servers', names: ['lot 1', 'account journeys', 'first start', 'lot 2'] },
    { group: 'whole-app', names: ['lot 1', 'sweeps', 'lot 1 journey'] },
    { group: 'lot2-installation', names: ['lot 2', 'lot 2 installation'] },
    { group: 'lot2-sweeps', names: ['lot 2', 'lot 2 sweeps'] },
  ])(
    'starts for $group the servers $names alone, as the full configuration declares them',
    async ({ group, names }) => {
      const full = serversOf(await loadConfig());
      const servers = serversOf(await loadConfig(group));

      expect(servers.map(({ name }) => name)).toStrictEqual(names);
      expect(servers).toStrictEqual(full.filter(({ name = '' }) => names.includes(name)));
      expect(E2E_GROUPS.find(({ name }) => name === group)?.servers).toStrictEqual(names);
    },
  );

  it.each(GROUP_NAMES)('starts the server that each project of %s asks', async (group) => {
    const config = await loadConfig(group);
    // Playwright stores the port of a server in the variable of the named group, in capitals.
    const variables = serversOf(config).flatMap(({ wait }) =>
      Object.keys(wait?.stdout?.exec(LISTENING)?.groups ?? {}),
    );
    const started = new Set(
      variables.map((name) => `http://127.0.0.1:${PORT_OF.get(name.toUpperCase()) ?? 'none'}`),
    );
    const { projects = [] } = config;

    expect(projects).not.toStrictEqual([]);
    expect(projects.filter(({ use }) => !started.has(use?.baseURL ?? ''))).toStrictEqual([]);
  });

  it.each([{ group: undefined }, { group: '' }])(
    'runs the thirteen projects against the eight servers when the group is $group',
    async ({ group }) => {
      const config = await loadConfig(group);

      expect(config.projects?.map(({ name }) => name)).toStrictEqual([
        'desktop',
        'phone',
        'account',
        'desktop-first-start',
        'phone-first-start',
        'desktop-lot2',
        'phone-lot2',
        'desktop-sweeps',
        'phone-sweeps',
        'phone-lot1-journey',
        'phone-lot2-installation',
        'desktop-lot2-sweeps',
        'phone-lot2-sweeps',
      ]);
      expect(serversOf(config).map(({ name }) => name)).toStrictEqual([
        'lot 1',
        'account journeys',
        'first start',
        'sweeps',
        'lot 1 journey',
        'lot 2',
        'lot 2 installation',
        'lot 2 sweeps',
      ]);
      expect(config.shard).toBeNull();
    },
  );

  it.each(['tablet', 'desktop-0', 'desktop-3', 'other-servers-1'])(
    'refuses %s, which is no group and no runner, and names every valid value',
    async (value) => {
      await expect(loadConfig(value)).rejects.toThrow(
        new Error(
          `EGOSCOPE_E2E_GROUP is "${value}", which is no group and no runner: use one of ${VALUES}.`,
        ),
      );
    },
  );
});

describe('the runners of the end-to-end tests', () => {
  beforeEach(stubEnvironment);

  it.each(E2E_GROUPS)(
    'share the whole of $name: each loads its projects and servers, and each shard has one runner',
    async ({ name: group, runners, projects, servers }) => {
      const full = await loadConfig();
      const wholeProjects = full.projects?.filter(({ name = '' }) => projects.includes(name));
      const wholeServers = serversOf(full).filter(({ name = '' }) => servers.includes(name));
      const names = RUNNER_NAMES.filter((name) => name === group || name.startsWith(`${group}-`));
      const shards: unknown[] = [];
      for (const name of names) {
        const config = await loadConfig(name);
        shards.push(config.shard);

        expect(config.projects).toStrictEqual(wholeProjects);
        expect(serversOf(config)).toStrictEqual(wholeServers);
      }

      expect(shards).toStrictEqual(
        runners === 1
          ? [null]
          : Array.from({ length: runners }, (_, index) => ({ current: index + 1, total: runners })),
      );
    },
  );

  it('never shard the account journeys, which one runner alone loads, nor any project that runs in order', async () => {
    const configs: PlaywrightTestConfig<SessionOptions>[] = [];
    for (const { name } of E2E_RUNNERS) {
      configs.push(await loadConfig(name));
    }
    const withAccount = configs.filter(({ projects = [] }) =>
      projects.some(({ name }) => name === 'account'),
    );
    const inOrder = configs.filter(({ projects = [] }) =>
      projects.some(({ workers }) => workers === 1),
    );

    expect(withAccount.map(({ shard }) => shard)).toStrictEqual([null]);
    expect(inOrder.map(({ shard }) => shard).filter((shard) => shard !== null)).toStrictEqual([]);
  });

  it.each(['desktop', 'phone', 'whole-app'])(
    'leave the name of %s, a shared group, to the whole group, with no shard',
    async (group) => {
      const config = await loadConfig(group);

      expect(config.projects?.map(({ name }) => name)).toStrictEqual(
        E2E_GROUPS.find(({ name }) => name === group)?.projects,
      );
      expect(config.shard).toBeNull();
    },
  );
});

describe('the spec files of the end-to-end tests', () => {
  it(
    'run in one project at least, every one of them, subfolders included',
    { timeout: LIST_TIMEOUT_MS },
    () => {
      // The list mode starts no server and opens no browser. Its environment is its own, so
      // that no variable of this run or of the shell narrows the list or moves the report.
      const { status, stdout, stderr } = spawnSync(
        path.join(ROOT, 'node_modules/.bin/playwright'),
        ['test', '--list', '--reporter=json'],
        {
          cwd: ROOT,
          encoding: 'utf8',
          env: { NODE_ENV: 'test', PATH: process.env['PATH'] },
          maxBuffer: LIST_LIMIT_BYTES,
          timeout: LIST_TIMEOUT_MS,
        },
      );
      const files = readdirSync(path.join(ROOT, 'e2e'), { encoding: 'utf8', recursive: true });

      expect({ status, stderr }).toMatchObject({ status: 0 });

      const listed = LISTED.parse(JSON.parse(stdout));

      expect(listed.errors).toStrictEqual([]);
      expect(sorted(listed.suites.map(({ file }) => file))).toStrictEqual(
        sorted(files.filter((file) => file.endsWith('.spec.ts'))),
      );
    },
  );
});

describe('the workflow of the end-to-end tests', () => {
  it('runs one job per runner of the table, 20 minutes each, none of which a failed one cancels, and judges them all', () => {
    const { playwright, e2e } = realJobs();

    const names = E2E_RUNNERS.map(({ name }) => name);

    expect(E2E_GROUPS.map(({ name }) => name)).toStrictEqual(GROUP_NAMES);
    expect(names).toStrictEqual(RUNNER_NAMES);
    // The whole strategy: an `exclude` would drop a runner without a word.
    expect(playwright.strategy).toStrictEqual({
      'fail-fast': false,
      matrix: { group: names },
    });
    expect(playwright['timeout-minutes']).toBe(20);
    expect(e2e.needs).toStrictEqual(['playwright']);
  });

  it('gives each job its group, and its report a name of its own that a re-run overwrites', () => {
    const { steps } = realJobs().playwright;

    expect(steps.filter(({ run }) => run === 'bun run e2e')).toStrictEqual([
      {
        name: 'Build the app and run the end-to-end tests of the group',
        env: { EGOSCOPE_E2E_GROUP: `\${{ matrix.group }}` },
        run: 'bun run e2e',
      },
    ]);
    expect(steps.at(-1)).toMatchObject({
      if: `\${{ failure() }}`,
      with: {
        name: `playwright-report-\${{ matrix.group }}`,
        path: 'reports/e2e/',
        overwrite: true,
      },
    });
  });

  it('installs Chromium alone, in 3 minutes at most, with no system package from the mirror', () => {
    const { steps } = realJobs().playwright;

    expect(steps.filter(({ run }) => run?.includes('playwright install') === true)).toStrictEqual([
      {
        name: 'Install Chromium, unless restored',
        'timeout-minutes': 3,
        run: 'bun x --no-install playwright install --only-shell chromium',
      },
    ]);
    expect(steps.filter(({ run }) => run?.includes('--with-deps') === true)).toStrictEqual([]);
  });
});
