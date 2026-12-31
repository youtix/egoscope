// Proves what the end-to-end run is: the production build in the hermetic mode, one
// server per lot with its lot set explicitly, on a port that the system picks when the
// server starts, and two projects, a desktop and a phone, that run the Lot 1 specs
// against the Lot 1 server; beside them, four more starts of that build: for the journeys
// that change the account, in a project of their own, for the journeys of a first start,
// which only read, and for the sweeps of the interface, in two projects each, a desktop
// and a phone, and for the Lot 1 journey, on a phone alone, whose server holds a secret of
// the tick; then the Lot 2 server, from a build of its own, and two projects that run the
// specs of e2e/lot2/ alone against it; beside it, two more starts of that build: for the
// Lot 2 journeys of the whole installation, on a phone alone and one file at a time, whose
// server alone of the Lot 2 ones holds secrets, and for the sweeps of Lot 2, on a desktop
// and on a phone. It also guards that the first-start journeys only read.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { TEST_ACCOUNT_INITIAL } from './e2e/fixtures/hermetic-server';

import type { SessionOptions } from './e2e/fixtures/test';
import type { PlaywrightTestConfig } from '@playwright/test';

// Where Next.js says it listens, as `next start --hostname 127.0.0.1 --port 0` prints it.
const LISTENING = '- Local:         http://127.0.0.1:43123';
// The schema of the server's environment, which a test outside src/ reads as text: the
// schema is server-only, and a tool imports a module only through its barrel.
const SCHEMA_FILE = path.join(import.meta.dirname, 'src/lib/env/server-env.ts');
const SHAPE_START = 'const serverEnvShape = {\n';
const SHAPE_END = '\n};\n';
// A variable of the schema, at the indent of its shape: "  LOG_LEVEL: z.enum(…)".
const DECLARED = /^ {2}(?<name>[A-Z][A-Z\d_]*):/gmu;
// The two variables that the servers set beside those of the schema: Next.js's own, and
// the harness's, which gives the Lot 2 build its folder.
const BESIDE_THE_SCHEMA: ReadonlySet<string> = new Set([
  'NEXT_TELEMETRY_DISABLED',
  'EGOSCOPE_E2E_LOT2_BUILD',
]);

/** The variables that the schema of src/lib/env/server-env.ts declares, in its order. */
function schemaVariables(): readonly string[] {
  const source = readFileSync(SCHEMA_FILE, 'utf8');
  const start = source.indexOf(SHAPE_START);
  const shape = source.slice(start, source.indexOf(SHAPE_END, start));
  return Array.from(shape.matchAll(DECLARED), (match) => match.groups?.['name'] ?? '');
}
// The environment of every hermetic server: every variable of the schema pinned empty, all
// the fakes, the account's dummy initial password, a dummy key of the withdrawal ledger
// (32 equal bytes in base64url), and no credential.
const HERMETIC_ENV = {
  ...Object.fromEntries(schemaVariables().map((name) => [name, ''])),
  EGOSCOPE_FAKES: 'all',
  EGOSCOPE_LOT: '1',
  EGOSCOPE_E2E_LOT2_BUILD: 'false',
  INITIAL_PASSWORD: TEST_ACCOUNT_INITIAL,
  FINGERPRINT_KEY: Buffer.alloc(32, 1).toString('base64url'),
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
};
// The same for the Lot 2 server, whose build goes to a folder of its own.
const LOT_2_ENV = { ...HERMETIC_ENV, EGOSCOPE_LOT: '2', EGOSCOPE_E2E_LOT2_BUILD: 'true' };
// The same for the server of the Lot 1 journey, which holds a dummy secret of the tick.
const LOT_1_JOURNEY_ENV = {
  ...HERMETIC_ENV,
  CRON_SECRET: Buffer.alloc(32, 2).toString('base64url'),
};
// The same as the Lot 2 server for the one of the Lot 2 installation, which holds the same
// secret of the tick, one of Telegram's webhook and an address of the app, all dummies.
const LOT_2_INSTALLATION_ENV = {
  ...LOT_2_ENV,
  APP_BASE_URL: 'https://egoscope.example.invalid',
  CRON_SECRET: LOT_1_JOURNEY_ENV.CRON_SECRET,
  TELEGRAM_WEBHOOK_SECRET: Buffer.alloc(32, 3).toString('base64url'),
};
// What the server that makes a build shares with that of the other lot, and what every
// start of a build after the first shares, in the table of the servers.
const BUILD_AND_START = {
  command: 'bun scripts/next-build.ts && next start --hostname 127.0.0.1 --port 0',
  stdout: 'pipe',
  timeout: 300_000,
};
const SECOND_START = {
  command: 'next start --hostname 127.0.0.1 --port 0',
  stdout: 'pipe',
  timeout: 60_000,
};

// The journeys of a first start, the fixtures they take, and the one control they call.
const FIRST_START_DIR = 'e2e/first-start';
const FIXTURES_TEST = 'e2e/fixtures/test';
const SEED_PATH = '/api/test/seed';
// Each word that may bring a module into a file: an import, a re-export, a require.
const LOADING = /\b(?:import|export|require)\b/gu;
// The quote that ends what comes before the module of a statement.
const QUOTE = /['"]/u;
// The end of the clause of a static import or re-export, and the start of an `import type`.
const STATIC_CLAUSE_END = /\sfrom$/u;
const TYPE_CLAUSE_START = /^import\s+type\s/u;
// The clause of an import for its side effects alone.
const BARE_CLAUSE = 'import';
// A path of the test controls, as far as it is written in one piece.
const CONTROL_PATH = /\/api\/test\/[\w/-]*/gu;
const SCENARIOS = /\bscenarios\b/gu;
const NO_SCENARIO = /^scenarios\s*:\s*\[\s*\]\s*(?=[,}])/u;
// A name that may write, wherever it stands, and the one call that this guard lets it be: the
// opening parenthesis, then the seed path in a string whose quote closes.
const WRITING_CALL = /\b(?<method>post|put|patch|delete|fetch|sendBeacon|XMLHttpRequest)\b/gu;
const SEED_ARGUMENT = /^\s*\(\s*(?<quote>['"`])\/api\/test\/seed\k<quote>/u;
// The fixture that seeds rows of the test's own, which a spec names in the parameters of
// its test, renamed or not, so that the word is always there.
const INSTANCE_FIXTURE = /\binstance\b/gu;
const WRITES = 'uses the instance fixture, which writes';

/** Whether `file` may import `module`: the fixtures, a file of its folder, Playwright's types. */
function canImport(file: string, module: string, isTypeOnly: boolean): boolean {
  if (module.startsWith('.')) {
    const target = path.posix.join(path.posix.dirname(file), module);
    return target === FIXTURES_TEST || target.startsWith(`${FIRST_START_DIR}/`);
  }
  return isTypeOnly && module === '@playwright/test';
}

/**
 * The module of the static import or re-export, or of the import for its side effects, at
 * the start of `text`, and whether it imports types alone; undefined for any other form.
 */
function importedModule(text: string): { module: string; isTypeOnly: boolean } | undefined {
  const [statement = ''] = text.split(';', 1);
  const [head = '', module = ''] = statement.split(QUOTE);
  const clause = head.trimEnd();
  return clause === BARE_CLAUSE || STATIC_CLAUSE_END.test(clause)
    ? { module, isTypeOnly: TYPE_CLAUSE_START.test(clause) }
    : undefined;
}

/** What is wrong with the import, re-export or require at the start of `text`, if anything. */
function loadingProblem(file: string, text: string): string | undefined {
  const statement = importedModule(text);
  if (statement === undefined) {
    // An export without `from` declares; anything else loads in a form this guard refuses.
    return text.startsWith('export')
      ? undefined
      : 'loads a module in a form that the guard refuses';
  }
  return canImport(file, statement.module, statement.isTypeOnly)
    ? undefined
    : `imports ${statement.module}`;
}

/**
 * The problems of the file `file`, of e2e/first-start/, whose text is `source`, against the
 * rule that a first-start journey only reads: it imports only the fixtures of
 * e2e/fixtures/test, the files of its folder and Playwright's types; it names no test
 * control but the seed; it seeds no scenario; it names `post`, `put`, `patch`,
 * `delete`, `fetch`, `sendBeacon` and `XMLHttpRequest` only to call the seed; and it never
 * names the word `instance`, since the `instance` fixture writes. What the guard does not
 * recognize as allowed is a problem. Each problem is "<file>:<line>: <what>", in the order
 * of the lines.
 */
function readOnlyProblems(file: string, source: string): readonly string[] {
  const found = [
    ...Array.from(source.matchAll(LOADING), (match) => ({
      index: match.index,
      problem: loadingProblem(file, source.slice(match.index)),
    })),
    ...Array.from(source.matchAll(CONTROL_PATH), (match) => ({
      index: match.index,
      problem: match[0] === SEED_PATH ? undefined : `names ${match[0]}`,
    })),
    ...Array.from(source.matchAll(SCENARIOS), (match) => ({
      index: match.index,
      problem: NO_SCENARIO.test(source.slice(match.index))
        ? undefined
        : 'gives scenarios something other than []',
    })),
    ...Array.from(source.matchAll(WRITING_CALL), (match) => ({
      index: match.index,
      problem: SEED_ARGUMENT.test(source.slice(match.index + match[0].length))
        ? undefined
        : `calls ${match.groups?.['method'] ?? ''} with a first argument other than '${SEED_PATH}'`,
    })),
    ...Array.from(source.matchAll(INSTANCE_FIXTURE), ({ index }) => ({ index, problem: WRITES })),
  ];
  return found
    .filter((entry) => entry.problem !== undefined)
    .toSorted((one, other) => one.index - other.index)
    .map(({ index, problem = '' }) => {
      const line = source.slice(0, index).split('\n').length;
      return `${file}:${String(line)}: ${problem}`;
    });
}

/** Every file under e2e/first-start/ of `root`, its subfolders included, relative to `root`. */
function firstStartFiles(root: string): readonly string[] {
  return readdirSync(path.join(root, FIRST_START_DIR), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    );
}

// The browser and the device of a desktop project, in the light theme, and of a phone project,
// in the dark one, as the projects table reads them.
const ON_A_DESKTOP = {
  browser: 'chromium',
  isMobile: false,
  hasTouch: false,
  colorScheme: 'light',
};
const ON_A_PHONE = { browser: 'chromium', isMobile: true, hasTouch: true, colorScheme: 'dark' };
// What most projects leave to Playwright's defaults, as the projects table reads it.
const BY_DEFAULT = {
  testMatch: undefined,
  workers: undefined,
  testIgnore: undefined,
  dependencies: undefined,
  signedIn: undefined,
};
// A port of its own for each server, under the variable that its projects read.
const PORTS = {
  EGOSCOPE_E2E_LOT1_PORT: '43123',
  EGOSCOPE_E2E_ACCOUNT_PORT: '43124',
  EGOSCOPE_E2E_LOT2_PORT: '43125',
  EGOSCOPE_E2E_FIRST_START_PORT: '43126',
  EGOSCOPE_E2E_SWEEPS_PORT: '43127',
  EGOSCOPE_E2E_LOT1_JOURNEY_PORT: '43128',
  EGOSCOPE_E2E_LOT2_INSTALLATION_PORT: '43129',
  EGOSCOPE_E2E_LOT2_SWEEPS_PORT: '43130',
};
// The folders whose specs another server than the Lot 1 one runs.
const OWN_SERVER_FOLDERS = [
  'lot2/**',
  'account/**',
  'first-start/**',
  'sweeps/**',
  'lot1-journey/**',
  'lot2-installation/**',
  'lot2-sweeps/**',
];
// The specs and the server of each project, or of the two, a desktop and a phone, of a folder.
const LOT_1_RUN = { testIgnore: OWN_SERVER_FOLDERS, baseURL: 'http://127.0.0.1:43123' };
const LOT_1_PHONE_RUN = {
  ...LOT_1_RUN,
  testIgnore: [...OWN_SERVER_FOLDERS, 'hermetic-guard.spec.ts'],
};
const ACCOUNT_RUN = {
  testMatch: 'account/*.spec.ts',
  workers: 1,
  signedIn: false,
  baseURL: 'http://127.0.0.1:43124',
};
const FIRST_START_RUN = {
  testMatch: 'first-start/**/*.spec.ts',
  baseURL: 'http://127.0.0.1:43126',
};
const LOT_2_RUN = { testMatch: 'lot2/**/*.spec.ts', baseURL: 'http://127.0.0.1:43125' };
const SWEEPS_RUN = { testMatch: 'sweeps/**/*.spec.ts', baseURL: 'http://127.0.0.1:43127' };
const LOT_1_JOURNEY_RUN = {
  testMatch: 'lot1-journey/**/*.spec.ts',
  baseURL: 'http://127.0.0.1:43128',
};
const LOT_2_INSTALLATION_RUN = {
  testMatch: 'lot2-installation/*.spec.ts',
  workers: 1,
  baseURL: 'http://127.0.0.1:43129',
};
const LOT_2_SWEEPS_RUN = {
  testMatch: 'lot2-sweeps/**/*.spec.ts',
  baseURL: 'http://127.0.0.1:43130',
};

/** The configuration, as Playwright loads it in a process whose environment is stubbed. */
async function loadConfig(): Promise<PlaywrightTestConfig<SessionOptions>> {
  vi.resetModules();
  const { default: config } = await import('./playwright.config');
  return config;
}

/** Sets the variable of each server's port, to its port of `PORTS` when `isListening`, else empty. */
function stubPorts(isListening: boolean): void {
  for (const [variable, port] of Object.entries(PORTS)) {
    vi.stubEnv(variable, isListening ? port : '');
  }
}

describe('playwright.config.ts', () => {
  beforeEach(() => {
    vi.stubEnv('CI', '');
    stubPorts(false);
    vi.stubEnv('EGOSCOPE_E2E_GROUP', '');
  });

  it('[TRV-64] builds and starts the hermetic server of Lot 1, with EGOSCOPE_LOT=1 set explicitly and no credential, then starts that build again for the account journeys, the first-start journeys, the sweeps and the Lot 1 journey, whose server holds a dummy CRON_SECRET, then builds and starts the one of Lot 2, with EGOSCOPE_LOT=2, into a folder of its own, then starts that build again for the installation journeys, whose server holds the same CRON_SECRET and alone of all a dummy TELEGRAM_WEBHOOK_SECRET and an APP_BASE_URL, and for the sweeps of Lot 2, whose server holds nothing', async () => {
    const { webServer } = await loadConfig();
    const servers = Array.isArray(webServer) ? webServer : [];

    expect(
      servers.map(({ name, command, env, stdout, timeout }) => ({
        name,
        command,
        env,
        stdout,
        timeout,
      })),
    ).toStrictEqual([
      { ...BUILD_AND_START, name: 'lot 1', env: HERMETIC_ENV },
      { ...SECOND_START, name: 'account journeys', env: HERMETIC_ENV },
      { ...SECOND_START, name: 'first start', env: HERMETIC_ENV },
      { ...SECOND_START, name: 'sweeps', env: HERMETIC_ENV },
      { ...SECOND_START, name: 'lot 1 journey', env: LOT_1_JOURNEY_ENV },
      { ...BUILD_AND_START, name: 'lot 2', env: LOT_2_ENV },
      { ...SECOND_START, name: 'lot 2 installation', env: LOT_2_INSTALLATION_ENV },
      { ...SECOND_START, name: 'lot 2 sweeps', env: LOT_2_ENV },
    ]);
  });

  it('[TRV-64] pins every variable of the schema, so that no value of the shell or of .env.local reaches a hermetic server', async () => {
    const { webServer } = await loadConfig();
    const servers = Array.isArray(webServer) ? webServer : [];
    const pinned = servers.map(({ env = {} }) =>
      Object.keys(env).filter((name) => !BESIDE_THE_SCHEMA.has(name)),
    );

    expect(pinned).toStrictEqual(Array.from({ length: 8 }, () => schemaVariables()));
  });

  it('reads the port that the system picked for each server from what Next.js prints, into the variable that the projects read', async () => {
    const { webServer } = await loadConfig();
    const servers = Array.isArray(webServer) ? webServer : [];

    // Playwright stores each named group in the variable of its name in capitals.
    expect(
      servers.map(({ wait }) => Object.entries(wait?.stdout?.exec(LISTENING)?.groups ?? {})),
    ).toStrictEqual([
      [['egoscope_e2e_lot1_port', '43123']],
      [['egoscope_e2e_account_port', '43123']],
      [['egoscope_e2e_first_start_port', '43123']],
      [['egoscope_e2e_sweeps_port', '43123']],
      [['egoscope_e2e_lot1_journey_port', '43123']],
      [['egoscope_e2e_lot2_port', '43123']],
      [['egoscope_e2e_lot2_installation_port', '43123']],
      [['egoscope_e2e_lot2_sweeps_port', '43123']],
    ]);
  });

  it('runs every spec but those of Lot 2, of the account journeys, of the first start, of the sweeps, of the Lot 1 journey, of the Lot 2 installation and of the sweeps of Lot 2 on a desktop and on a phone, in Chromium, against the Lot 1 server, signed in, those of the first start and those of the sweeps alone on both against their server, signed in, those of Lot 2 alone on both against the Lot 2 server, those of the Lot 1 journey alone on a phone against its server, signed in, those of the Lot 2 installation alone on a phone against its server, one file at a time, and the sweeps of Lot 2 alone on both against their server', async () => {
    stubPorts(true);
    const { projects = [] } = await loadConfig();

    expect(
      projects.map(({ name, testMatch, workers, testIgnore, dependencies, use = {} }) => ({
        name,
        testMatch,
        workers,
        testIgnore,
        dependencies,
        signedIn: use.signedIn,
        baseURL: use.baseURL,
        browser: use.defaultBrowserType,
        isMobile: use.isMobile,
        hasTouch: use.hasTouch,
        colorScheme: use.colorScheme,
      })),
    ).toStrictEqual([
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...LOT_1_RUN, name: 'desktop' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...LOT_1_PHONE_RUN, name: 'phone' },
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...ACCOUNT_RUN, name: 'account' },
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...FIRST_START_RUN, name: 'desktop-first-start' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...FIRST_START_RUN, name: 'phone-first-start' },
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...LOT_2_RUN, name: 'desktop-lot2' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...LOT_2_RUN, name: 'phone-lot2' },
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...SWEEPS_RUN, name: 'desktop-sweeps' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...SWEEPS_RUN, name: 'phone-sweeps' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...LOT_1_JOURNEY_RUN, name: 'phone-lot1-journey' },
      {
        ...BY_DEFAULT,
        ...ON_A_PHONE,
        ...LOT_2_INSTALLATION_RUN,
        name: 'phone-lot2-installation',
      },
      { ...BY_DEFAULT, ...ON_A_DESKTOP, ...LOT_2_SWEEPS_RUN, name: 'desktop-lot2-sweeps' },
      { ...BY_DEFAULT, ...ON_A_PHONE, ...LOT_2_SWEEPS_RUN, name: 'phone-lot2-sweeps' },
    ]);
    // No other key: a dependency, a teardown, a grep or a timeout would couple the journeys.
    // `workers` serves the account and Lot 2 installation projects alone, as the table shows.
    expect(
      [...new Set(projects.flatMap((project) => Object.keys(project)))].toSorted((left, right) =>
        left.localeCompare(right, 'en'),
      ),
    ).toStrictEqual(['name', 'testIgnore', 'testMatch', 'use', 'workers']);
  });

  it('gives the seven phone projects a phone-sized viewport', async () => {
    const { projects = [] } = await loadConfig();
    const phones = projects.filter(({ name }) => name?.startsWith('phone') === true);

    expect(phones.map(({ name, use }) => [name, use?.viewport])).toStrictEqual([
      ['phone', { width: 412, height: 839 }],
      ['phone-first-start', { width: 412, height: 839 }],
      ['phone-lot2', { width: 412, height: 839 }],
      ['phone-sweeps', { width: 412, height: 839 }],
      ['phone-lot1-journey', { width: 412, height: 839 }],
      ['phone-lot2-installation', { width: 412, height: 839 }],
      ['phone-lot2-sweeps', { width: 412, height: 839 }],
    ]);
  });

  it('runs the production build of the specs of e2e/ only, never a focused test, and retries none', async () => {
    const config = await loadConfig();

    expect(config).toMatchObject({
      testDir: 'e2e',
      testMatch: '**/*.spec.ts',
      forbidOnly: true,
      retries: 0,
    });
  });

  it('writes the report and the results of the failed tests under reports/, which no tool reads, and lists each test, in CI after the annotations', async () => {
    const html = ['html', { open: 'never', outputFolder: 'reports/e2e/report' }];
    const { outputDir, reporter } = await loadConfig();
    vi.stubEnv('CI', 'true');
    const ci = await loadConfig();

    expect([outputDir, reporter]).toStrictEqual(['reports/e2e/results', [['list'], html]]);
    expect(ci.reporter).toStrictEqual([['github'], ['list'], html]);
  });
});

// The first-start journeys share one server and run in any order and in parallel, which
// holds only while they read: a guard of what their text shows. It refuses by default, and a
// word counts wherever it stands, in a string or in a comment as well (a title that says
// "does not delete" is reworded), because stripping comments and strings takes a tokenizer,
// the weakest part of any such guard. What it cannot see, reviewers read the specs of
// e2e/first-start/ for:
// - a write through the app's own pages: a form filled and submitted, a confirmation, a click
//   on a button that deletes;
// - a name or a path built at run time: `request['po' + 'st']`, a method read from a variable,
//   `eval`;
// - another way to reach the network from `page.evaluate` than the three it refuses (`fetch`,
//   `sendBeacon`, `XMLHttpRequest`), a WebSocket or an image's `src`, for instance;
// - a read that the app answers by writing: a `GET` of a route that changes data;
// - a write that follows the seed's own path, as in `put('/api/test/seed')`: the seed call
//   passes whatever its method is, as it always has.
describe('the first-start journeys only read', () => {
  const SAMPLE = 'e2e/first-start/sample.spec.ts';
  const SEED_NOTHING = "await request.post('/api/test/seed', { data: { scenarios: [] } });";

  it('lets a spec import the fixtures, a file of its folder and the types of Playwright, and seed the reference data alone', () => {
    const allowed = [
      "import { expect, test } from '../fixtures/test';",
      "import { firstStep } from './steps/first-step';",
      "import type { Page } from '@playwright/test';",
      "export const STEP = 'reading';",
      SEED_NOTHING,
      "await request.get('/types');",
    ].join('\n');

    expect(readOnlyProblems(SAMPLE, allowed)).toStrictEqual([]);
  });

  it('refuses a scenario, a control other than the seed, a call that may write and any other import, naming the file and the line', () => {
    const refused = [
      "await request.post('/api/test/seed', { data: { scenarios: ['profiled-player'] } });",
      "await request.post('/api/test/seed', { data: { scenarios: names } });",
      "await request.get('/api/test/clock');",
      "await request.post('/api/test/fakes', { data: {} });",
      "await request.put('/types/media-storm');",
      "await request.patch('/settings', { data: {} });",
      "await page.evaluate(() => fetch('/types'));",
      "await request.delete(base + '/api/test/seed');",
      "import { serverUrl } from '../fixtures/hermetic-server';",
      "import { CANDIDATE_TYPE_COUNT } from '../types.spec';",
      "import { test } from '@playwright/test';",
      "export { test } from '../fixtures/accessibility';",
      "import '../fixtures/server-start';",
      "const helpers = await import('./helpers');",
      "const fixtures = require('../fixtures/test');",
    ].join('\n');

    expect(readOnlyProblems(SAMPLE, refused)).toStrictEqual([
      `${SAMPLE}:1: gives scenarios something other than []`,
      `${SAMPLE}:2: gives scenarios something other than []`,
      `${SAMPLE}:3: names /api/test/clock`,
      `${SAMPLE}:4: calls post with a first argument other than '/api/test/seed'`,
      `${SAMPLE}:4: names /api/test/fakes`,
      `${SAMPLE}:5: calls put with a first argument other than '/api/test/seed'`,
      `${SAMPLE}:6: calls patch with a first argument other than '/api/test/seed'`,
      `${SAMPLE}:7: calls fetch with a first argument other than '/api/test/seed'`,
      `${SAMPLE}:8: calls delete with a first argument other than '/api/test/seed'`,
      `${SAMPLE}:9: imports ../fixtures/hermetic-server`,
      `${SAMPLE}:10: imports ../types.spec`,
      `${SAMPLE}:11: imports @playwright/test`,
      `${SAMPLE}:12: imports ../fixtures/accessibility`,
      `${SAMPLE}:13: imports ../fixtures/server-start`,
      `${SAMPLE}:14: loads a module in a form that the guard refuses`,
      `${SAMPLE}:15: loads a module in a form that the guard refuses`,
    ]);
  });

  it('refuses the instance fixture, which writes, wherever a spec names it', () => {
    const fixture = `test('reads', async ({ page, instance }) => {
const { instance: rows } = fixtures;`;

    expect(readOnlyProblems(SAMPLE, fixture)).toStrictEqual([
      `${SAMPLE}:1: uses the instance fixture, which writes`,
      `${SAMPLE}:2: uses the instance fixture, which writes`,
    ]);
  });

  it('finds no problem in the specs of e2e/first-start/, its first-start journey of the Types screen included', () => {
    const files = firstStartFiles(import.meta.dirname);

    expect(files).toContain(`${FIRST_START_DIR}/types.spec.ts`);
    expect(
      files.flatMap((file) =>
        readOnlyProblems(file, readFileSync(path.join(import.meta.dirname, file), 'utf8')),
      ),
    ).toStrictEqual([]);
  });

  it('refuses the spellings that hide a call that may write', () => {
    const hidden = [
      "await request['post']('/types');",
      "await request.post.call(request, '/types');",
      'const { put } = request;',
      "await request.post('/api/test/seed', { data: { scenarios: [].concat(NAMES) } });",
      "await page.evaluate(() => navigator.sendBeacon('/types'));",
      'await page.evaluate(() => new XMLHttpRequest());',
      "test('[CL-TAX-20] does not delete anything', async () => {});",
      '// no fetch, no put: this spec only reads',
    ].join('\n');
    const NOT_SEED = `with a first argument other than '${SEED_PATH}'`;

    expect(readOnlyProblems(SAMPLE, hidden)).toStrictEqual([
      `${SAMPLE}:1: calls post ${NOT_SEED}`,
      `${SAMPLE}:2: calls post ${NOT_SEED}`,
      `${SAMPLE}:3: calls put ${NOT_SEED}`,
      `${SAMPLE}:4: gives scenarios something other than []`,
      `${SAMPLE}:5: calls sendBeacon ${NOT_SEED}`,
      `${SAMPLE}:6: calls XMLHttpRequest ${NOT_SEED}`,
      `${SAMPLE}:7: calls delete ${NOT_SEED}`,
      `${SAMPLE}:8: calls fetch ${NOT_SEED}`,
      `${SAMPLE}:8: calls put ${NOT_SEED}`,
    ]);
  });

  it('lets honest read-only code through the stricter patterns', () => {
    const honest = [
      '// puts, patches, deletes and fetches nothing: postal input stays',
      'await request.post(',
      "  '/api/test/seed',",
      '  { data: { scenarios: [], } },',
      ');',
      'const body = {',
      '  scenarios: [],',
      '};',
      "await request.post ('/api/test/seed');",
      'await request.post("/api/test/seed");',
      'await request.post(`/api/test/seed`);',
      'const spaced = { scenarios : [ ] , };',
      'const noscenarios = names; const scenariosList = [1];',
      'importer(); exporter(); required(); reimport(); unexport(); prerequire();',
      'import { a } from "../fixtures/test";',
      "import   type   { A }   from  '@playwright/test';",
      "export const a = { from: 'x' };",
    ].join('\n');

    expect(readOnlyProblems(SAMPLE, honest)).toStrictEqual([]);
    expect(
      readOnlyProblems(
        `${FIRST_START_DIR}/steps/x.ts`,
        "import { test } from '../../fixtures/test';",
      ),
    ).toStrictEqual([]);
  });

  it('refuses an import or a seed call that leaves the rule by one character', () => {
    const refused = [
      "import { seed } from '../first-start-helpers/seed';",
      "import { page } from '../fixtures/test-extra';",
      "import type { ZodType } from 'zod';",
      "await request.post('/api/test/seed?scenario=profiled-player');",
      "export /* import type */ { a } from '@playwright/test';",
      "import type { Reporter } from '@playwright/test/reporter';",
      "import typeof Page from '@playwright/test';",
      "import{a}from'../fixtures/test';",
      "export const a = 1; export { b } from 'zod';",
      'const a = { scenarios: names }; const b = { scenarios: [] };',
      "await request.get('/api/test/e2e-clock');",
      "await request.get('/api/test/seed/extra');",
    ].join('\n');
    const NOT_SEED = `with a first argument other than '${SEED_PATH}'`;

    expect(readOnlyProblems(SAMPLE, refused)).toStrictEqual([
      `${SAMPLE}:1: imports ../first-start-helpers/seed`,
      `${SAMPLE}:2: imports ../fixtures/test-extra`,
      `${SAMPLE}:3: imports zod`,
      `${SAMPLE}:4: calls post ${NOT_SEED}`,
      `${SAMPLE}:5: imports @playwright/test`,
      `${SAMPLE}:6: imports @playwright/test/reporter`,
      `${SAMPLE}:7: imports @playwright/test`,
      `${SAMPLE}:8: loads a module in a form that the guard refuses`,
      `${SAMPLE}:9: imports zod`,
      `${SAMPLE}:10: gives scenarios something other than []`,
      `${SAMPLE}:11: names /api/test/e2e-clock`,
      `${SAMPLE}:12: names /api/test/seed/extra`,
    ]);
  });

  it('lists the files of e2e/first-start/ at every depth, relative to the root, and no folder', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'first-start-'));
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true });
    });
    mkdirSync(path.join(root, FIRST_START_DIR, 'steps/deep'), { recursive: true });
    mkdirSync(path.join(root, FIRST_START_DIR, 'empty'));
    writeFileSync(path.join(root, FIRST_START_DIR, 'a.spec.ts'), '');
    writeFileSync(path.join(root, FIRST_START_DIR, 'steps/deep/b.ts'), '');

    expect(
      firstStartFiles(root).toSorted((left, right) => left.localeCompare(right, 'en')),
    ).toStrictEqual(['e2e/first-start/a.spec.ts', 'e2e/first-start/steps/deep/b.ts']);
  });
});
