/**
 * The hermetic servers of the end-to-end tests, one per lot, and more starts of each
 * build, each with a database of its own. Four are of the Lot 1 build: the one of the
 * journeys that change the account, the one of the journeys of a first start, the one of
 * the sweeps of the interface, and the one of the Lot 1 journey. Two are of the Lot 2
 * build: the one of the journeys that change or depend on the whole installation, and the
 * one of the sweeps. Only the servers of the Lot 1 journey and of the Lot 2 installation
 * hold a secret of the scheduler's tick. Each is the production build, started on a port that the system
 * picks, with every outside service a fake and no real credential.
 * playwright.config.ts declares them.
 */
import type { PlaywrightTestConfig } from '@playwright/test';

/** A lot of the application: 1, or 2 for the specs under e2e/lot2/. */
export type Lot = 1 | 2;

type WebServer = Exclude<NonNullable<PlaywrightTestConfig['webServer']>, readonly unknown[]>;

// Five minutes: a cold production build on a busy machine, then the start.
const BUILD_AND_START_MS = 300_000;
// One minute: the start of a build that is already there.
const START_MS = 60_000;
// Where Next.js says it listens, the port in the group named after its variable.
const listening = (variable: string): RegExp =>
  new RegExp(String.raw`- Local:\s+http://127\.0\.0\.1:(?<${variable.toLowerCase()}>\d+)`, 'u');

/**
 * The initial password of the account of every hermetic server, a dummy that no
 * deployment holds: the session control and the account journeys log in with it.
 */
export const TEST_ACCOUNT_INITIAL = 'hermetic-initial-of-the-test-account';

// A dummy of a generated key: 32 equal bytes in base64url, which no deployment holds,
// computed so that no key is written as a literal.
const KEY_BYTES = 32;
const dummyKey = (byte: number): string => Buffer.alloc(KEY_BYTES, byte).toString('base64url');
const FINGERPRINT_KEY_BYTE = 1;
const CRON_SECRET_BYTE = 2;
const TELEGRAM_WEBHOOK_SECRET_BYTE = 3;

// The key of the withdrawal ledger, which every deployment holds.
const DUMMY_FINGERPRINT_KEY = dummyKey(FINGERPRINT_KEY_BYTE);

/**
 * The secret of the scheduler's tick on the servers of the Lot 1 journey and of the Lot 2
 * installation, a dummy that no deployment holds: e2e/fixtures/ticks.ts posts the ticks of
 * their journeys with it (TRV-65).
 */
export const TEST_CRON_SECRET = dummyKey(CRON_SECRET_BYTE);

/**
 * The secret of Telegram's webhook on the server of the Lot 2 installation, a dummy that no
 * deployment holds: the app registers its webhook with it, on the fake bot.
 */
export const TEST_TELEGRAM_WEBHOOK_SECRET = dummyKey(TELEGRAM_WEBHOOK_SECRET_BYTE);

// The address of the app on the server of the Lot 2 installation, which its messages, its links
// and its webhook need: under a reserved name, which no network resolves.
const DUMMY_APP_BASE_URL = 'https://egoscope.example.invalid';

// Every variable of the schema of src/lib/env/server-env.ts, in its order, which an e2e
// helper cannot import: the schema is server-only. playwright.config.test.ts fails when
// the schema declares a variable that this list lacks.
const SCHEMA_VARIABLES = [
  'LOG_LEVEL',
  'NODE_ENV',
  'VERCEL_ENV',
  'VERCEL_DEPLOYMENT_ID',
  'APP_BASE_URL',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'PREVIOUS_DATABASE_URL_UNPOOLED',
  'CRON_SECRET',
  'INITIAL_PASSWORD',
  'FINGERPRINT_KEY',
  'BACKUP_GITHUB_REPOSITORY',
  'BACKUP_GITHUB_TOKEN',
  'BACKUP_ENCRYPTION_KEY',
  'STATS_SOURCE_BASE_URL',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_AI_API_TOKEN',
  'GROQ_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'EGOSCOPE_LOT',
  'EGOSCOPE_FAKES',
];

/** The variable that holds the port of the server of `lot`, once it listens. */
const portVariable = (lot: Lot): string => `EGOSCOPE_E2E_LOT${String(lot)}_PORT`;
// The variables that hold the ports of the second starts of both builds: Playwright's
// captures, which the app never reads.
const ACCOUNT_PORT = 'EGOSCOPE_E2E_ACCOUNT_PORT';
const FIRST_START_PORT = 'EGOSCOPE_E2E_FIRST_START_PORT';
const SWEEPS_PORT = 'EGOSCOPE_E2E_SWEEPS_PORT';
const LOT_1_JOURNEY_PORT = 'EGOSCOPE_E2E_LOT1_JOURNEY_PORT';
const LOT_2_INSTALLATION_PORT = 'EGOSCOPE_E2E_LOT2_INSTALLATION_PORT';
const LOT_2_SWEEPS_PORT = 'EGOSCOPE_E2E_LOT2_SWEEPS_PORT';

/**
 * The environment of the hermetic server of `lot`, whatever the shell exports
 * or an env file says: every variable of the schema is set, since Next.js loads
 * no env file over a variable that is set, and the server reads an empty value
 * as unset. So no credential, no address and no key of a developer's .env.local
 * reaches it, and the fakes switch stands beside no real credential (TRV-64).
 */
export function hermeticEnvironment(lot: Lot): Readonly<Record<string, string>> {
  return {
    // No real credential, no Vercel deployment, the default log level.
    ...Object.fromEntries(SCHEMA_VARIABLES.map((name) => [name, ''])),
    // Every outside service is a fake, and without a database URL the database
    // is PGlite in memory: each start of the server is a fresh database.
    EGOSCOPE_FAKES: 'all',
    // Set explicitly, so that a change of the default lot changes nothing here.
    EGOSCOPE_LOT: String(lot),
    // A build serves the screens of its own lot only: the Lot 2 one goes to a folder
    // of its own, which next.config.ts gives `next build` and `next start` alike, so
    // that both servers run side by side.
    EGOSCOPE_E2E_LOT2_BUILD: String(lot === 2),
    // The account starts from it, as a deployment's does from its own (TRV-57).
    INITIAL_PASSWORD: TEST_ACCOUNT_INITIAL,
    // The withdrawal ledger hashes under it, as a deployment's does under its own.
    FINGERPRINT_KEY: DUMMY_FINGERPRINT_KEY,
    NODE_ENV: 'production',
    // Next.js reports its use to an outside service too, unless told not to.
    NEXT_TELEMETRY_DISABLED: '1',
  };
}

/** The address of the server of `lot`, known once the server listens. */
export function serverUrl(lot: Lot): string {
  return `http://127.0.0.1:${process.env[portVariable(lot)] ?? '0'}`;
}

/**
 * The web server of `lot`: `next build`, through the guard of scripts/next-build.ts
 * that fails a build which traces the whole project, then `next start` on a port
 * that the system picks, so that runs in other worktrees never collide. Playwright reads
 * the port from the line where Next.js says where it listens, into the variable
 * that `serverUrl` reads in the workers it starts afterwards.
 */
export function hermeticServer(lot: Lot): WebServer {
  return {
    name: `lot ${String(lot)}`,
    command: 'bun scripts/next-build.ts && next start --hostname 127.0.0.1 --port 0',
    env: { ...hermeticEnvironment(lot) },
    wait: { stdout: listening(portVariable(lot)) },
    // What the build and the server print, so that a failure explains itself.
    stdout: 'pipe',
    timeout: BUILD_AND_START_MS,
  };
}

// The address of a second start of a build, whose port is in `variable`.
const secondStartUrl = (variable: string): string =>
  `http://127.0.0.1:${process.env[variable] ?? '0'}`;

// A second `next start` of the build of `lot`, which Playwright starts once the server that
// makes this build listens: no build, a port of its own read into `variable`, and, since no database URL
// is set, a database of its own, PGlite in memory, fresh at each start. `held` is what the
// server holds beside the environment of every hermetic server of its lot.
const secondStart = (
  { lot, name, variable }: Readonly<{ lot: Lot; name: string; variable: string }>,
  held: Readonly<Record<string, string>> = {},
): WebServer => ({
  name,
  command: 'next start --hostname 127.0.0.1 --port 0',
  env: { ...hermeticEnvironment(lot), ...held },
  wait: { stdout: listening(variable) },
  stdout: 'pipe',
  timeout: START_MS,
});

/** The address of the server of the account journeys, known once it listens. */
export function accountServerUrl(): string {
  return secondStartUrl(ACCOUNT_PORT);
}

/**
 * The web server of the journeys that change the account (a lockout, the choice of
 * the password, the sessions that end): a second `next start` of the Lot 1 build,
 * which Playwright starts once the Lot 1 server listens, with an account of its own
 * in a database of its own, so that these journeys never end the sessions of the
 * other specs nor lock them out.
 */
export function accountServer(): WebServer {
  return secondStart({ lot: 1, name: 'account journeys', variable: ACCOUNT_PORT });
}

/** The address of the server of the first-start journeys, known once it listens. */
export function firstStartServerUrl(): string {
  return secondStartUrl(FIRST_START_PORT);
}

/**
 * The web server of the journeys of a first start (e2e/first-start/): another
 * `next start` of the Lot 1 build, which Playwright starts once the Lot 1 server
 * listens, with a database of its own, to which its journeys add the reference data
 * alone, so that they see the state of a fresh installation whatever the other
 * journeys seed on the shared servers.
 */
export function firstStartServer(): WebServer {
  return secondStart({ lot: 1, name: 'first start', variable: FIRST_START_PORT });
}

/** The address of the server of the sweeps, known once it listens. */
export function sweepsServerUrl(): string {
  return secondStartUrl(SWEEPS_PORT);
}

/**
 * The web server of the sweeps of the interface (e2e/sweeps/): another `next start` of
 * the Lot 1 build, which Playwright starts once the Lot 1 server listens, with a
 * database of its own, so that the sweeps open every screen on a state of the whole
 * installation that they choose.
 */
export function sweepsServer(): WebServer {
  return secondStart({ lot: 1, name: 'sweeps', variable: SWEEPS_PORT });
}

/** The address of the server of the Lot 1 journey, known once it listens. */
export function lot1JourneyServerUrl(): string {
  return secondStartUrl(LOT_1_JOURNEY_PORT);
}

/**
 * The web server of the Lot 1 journey (e2e/lot1-journey/): another `next start` of the
 * Lot 1 build, which Playwright starts once the Lot 1 server listens, with a database of
 * its own, empty at its start. It holds a secret of the scheduler's tick, a dummy,
 * so that the journey makes the scheduled work run (TRV-65).
 */
export function lot1JourneyServer(): WebServer {
  return secondStart(
    { lot: 1, name: 'lot 1 journey', variable: LOT_1_JOURNEY_PORT },
    { CRON_SECRET: TEST_CRON_SECRET },
  );
}

/** The address of the server of the Lot 2 installation journeys, known once it listens. */
export function lot2InstallationServerUrl(): string {
  return secondStartUrl(LOT_2_INSTALLATION_PORT);
}

/**
 * The web server of the Lot 2 journeys that change or depend on the state of the whole
 * installation (e2e/lot2-installation/): another `next start` of the Lot 2 build, which
 * Playwright starts once the Lot 2 server listens, with a database of its own, empty at its
 * start. It alone of the Lot 2 servers holds a secret of the scheduler's tick, and it alone of
 * all holds one of Telegram's webhook and an address of the app: dummies, with no bot token,
 * since the bot is a fake (TRV-64, TRV-65).
 */
export function lot2InstallationServer(): WebServer {
  return secondStart(
    { lot: 2, name: 'lot 2 installation', variable: LOT_2_INSTALLATION_PORT },
    {
      APP_BASE_URL: DUMMY_APP_BASE_URL,
      CRON_SECRET: TEST_CRON_SECRET,
      TELEGRAM_WEBHOOK_SECRET: TEST_TELEGRAM_WEBHOOK_SECRET,
    },
  );
}

/** The address of the server of the Lot 2 sweeps, known once it listens. */
export function lot2SweepsServerUrl(): string {
  return secondStartUrl(LOT_2_SWEEPS_PORT);
}

/**
 * The web server of the sweeps of Lot 2 (e2e/lot2-sweeps/): another `next start` of the Lot 2
 * build, which Playwright starts once the Lot 2 server listens, with a database of its own, so
 * that the sweeps open every screen of Lot 2 on a state of the whole installation that they
 * choose. It holds no secret, so it refuses every tick and nothing scheduled changes that state.
 */
export function lot2SweepsServer(): WebServer {
  return secondStart({ lot: 2, name: 'lot 2 sweeps', variable: LOT_2_SWEEPS_PORT });
}
