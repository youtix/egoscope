import { asc, sql } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { fakeBackupStorage } from '@/lib/backup-storage';
import {
  createTestDatabase,
  incidents,
  journalEntries,
  journalTechnicalDetails,
  serveTestDatabase,
} from '@/lib/db';
import { hostCheck } from '@/lib/env';
import { processFakeRuntimeCache } from '@/lib/runtime-cache';
import { fakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, everyQuotaLimitEntered, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { InstallationCheck, ServiceCheck } from './installation-check';
import type { Database } from '@/lib/db';
import type { HostCheck } from '@/lib/env';
import type { CacheRead } from '@/lib/runtime-cache';

type Service = ServiceCheck['service'];
type Failure = readonly [service: Service, ...problems: readonly string[]];

const PROCESS_FAKES = [
  'egoscope.runtime-cache.process-fake',
  'egoscope.stats-source.fake',
  'egoscope.backup-storage.fake',
].map((name) => Symbol.for(name));
const MINUTE = 60_000;
// Wednesday 25 November 2026, 09:30 UTC: 10:30 in Paris, 04:30 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const ago = (minutes: number) => toEpochMs(AT - minutes * MINUTE);
const TICKS = 'tick:last';
const PLAN = 'wake:plan';
const TTL_SECONDS = 3600;
const CHECK_KEY = 'installation-check:';
const CACHE_DOWN = { ok: false, error: { kind: 'unavailable' } } as const;
const key = (byte: number, encoding: 'base64' | 'base64url') =>
  Buffer.alloc(32, byte).toString(encoding);
// Every secret that a configuration may hold beside the fakes, each computed here.
const SECRETS = {
  CRON_SECRET: key(1, 'base64url'),
  FINGERPRINT_KEY: key(2, 'base64url'),
  TELEGRAM_WEBHOOK_SECRET: key(3, 'base64url'),
  INITIAL_PASSWORD: key(4, 'base64url'),
  BACKUP_ENCRYPTION_KEY: key(5, 'base64'),
};
const CONFIGURATION = {
  ...SECRETS,
  LOG_LEVEL: 'debug',
  EGOSCOPE_FAKES: 'stats-source,backup-storage,runtime-cache',
};
const LOT_1_SERVICES = [
  'database',
  'runtime_cache',
  'hosting',
  'stats_source',
  'backup_storage',
  'trigger_service',
] as const;

const NEEDS_DATABASE =
  'This service was not checked, since the database does not answer: correct the database first.';
const TOO_LONG = 'The check of this service took too long: run it again later.';
const STOPPED =
  'The check of this service stopped on an error: run it again, then read the server log if it stops again.';
const CACHE_FAILS =
  'The runtime cache does not keep what the app writes: run the check again later.';
const TOKEN_REFUSED =
  'The token of the backup storage is missing, refused or expired: create a new one in GitHub for the backup repository alone, with read and write access to its contents, set it as BACKUP_GITHUB_TOKEN, check BACKUP_GITHUB_REPOSITORY, then deploy again.';
const SOURCE_SILENT = 'The stats source did not answer: run the check again later.';
const SOURCE_QUOTA =
  'The quota of the stats source is reached: run the check again after its reset.';

// The host's check, which no test environment passes with a database: it passes unless a
// test says otherwise, and the rest of the environment stays the real one.
const host = { check: (): HostCheck => ({ ok: true }) };

/** The check as a deployment with `variables` beside the test's configuration loads it. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  const configuration = { ...CONFIGURATION, ...variables };
  for (const [name, value] of Object.entries(configuration)) {
    vi.stubEnv(name, value);
  }
  vi.doMock(import('@/lib/env'), async (importOriginal) => ({
    ...(await importOriginal()),
    hostCheck: () => host.check(),
  }));
  return import('./installation-check');
}

/** Lot 1's rows, each a success but those of `failures`. */
const rows = (...failures: readonly Failure[]): readonly ServiceCheck[] =>
  LOT_1_SERVICES.map((service) => {
    const [, ...problems] = failures.find(([failed]) => failed === service) ?? [service];
    return { service, result: problems.length === 0 ? 'success' : 'failure', problems };
  });

/** The rows of a check whose database gives `problem`: what needs it is not checked. */
const withoutDatabase = (problem: string, ...others: readonly Failure[]) =>
  rows(
    ['database', problem],
    ['stats_source', NEEDS_DATABASE],
    ['backup_storage', NEEDS_DATABASE],
    ['trigger_service', NEEDS_DATABASE],
    ...others,
  );

/** The sentence of the limits of `service` without a value, their measures listed in `measures`. */
const limits = (sheet: string, service: string, measures: string): string => {
  const labels = measures.split(', ').map((of) => `Quota limits per service — ${service}, ${of}`);
  return `These limits have no value yet: ${labels.join('; ')}. Enter them in the parameters, with the values that the ${sheet} gives.`;
};

// Lot 1's limits, by the row that each fails while none is entered.
const NONE_ENTERED = rows(
  [
    'database',
    limits(
      'database sheet',
      'the database',
      'capacity in megabytes, compute-hours a month, transfer megabytes a month',
    ),
  ],
  [
    'hosting',
    limits(
      'hosting sheet',
      'the host',
      'invocations a month, active CPU hours a month, memory GB-hours a month, runtime cache reads a month, runtime cache writes a month',
    ),
    limits('scheduler sheet', 'the host', 'scheduled runs a month'),
  ],
  [
    'stats_source',
    limits('statistics-source sheet', 'the stats source', 'requests a day, megabytes a day'),
  ],
  [
    'backup_storage',
    limits('backup storage sheet', 'the backup storage', 'megabytes a file, requests an hour'),
  ],
);

/** Records the last call of each caller, the latest being the last accepted one. */
const called = async (callers: Readonly<Record<string, number>>) => {
  const lastAcceptedAt = Math.max(...Object.values(callers));
  await processFakeRuntimeCache().set(TICKS, { lastAcceptedAt, callers }, TTL_SECONDS);
};

const plan = async () => processFakeRuntimeCache().get(PLAN);

/** Watches the console, and gives what the log writes to it. */
const watchLog = () => {
  const watched = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  return () => watched.flatMap((spy) => spy.mock.calls.map(([line]) => String(line)));
};

/** Has the runtime cache answer `operation` on the check's own key with `answer`, and the rest as it does. */
const onOwnKey = (operation: 'get' | 'set' | 'delete', answer: () => Promise<CacheRead>) => {
  const cache = processFakeRuntimeCache();
  const { get, set, delete: remove } = cache;
  const isOwn = (name: string, by: string) => by === operation && name.startsWith(CHECK_KEY);
  vi.spyOn(cache, 'get').mockImplementation(async (name) =>
    isOwn(name, 'get') ? answer() : get(name),
  );
  vi.spyOn(cache, 'set').mockImplementation(async (name, value, ttl) =>
    isOwn(name, 'set') ? answer() : set(name, value, ttl),
  );
  vi.spyOn(cache, 'delete').mockImplementation(async (name) =>
    isOwn(name, 'delete') ? answer() : remove(name),
  );
};

/**
 * A failing Lot 2 check, which notes its call in `steps`: a spy that fails would print the
 * whole database that the check is given.
 */
const lot2Check = (steps: string[]) => {
  const check = async () => {
    steps.push('lot 2');
    await Promise.resolve();
    return ['The webhook is missing.'];
  };
  return [{ service: 'notifications', needsDatabase: true, check }] as const;
};

/** A function that answers `value` a turn later, as a service does. */
const answering =
  <T>(value: T) =>
  async (): Promise<T> => {
    await Promise.resolve();
    return value;
  };

describe('checkInstallation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let deployed: Awaited<ReturnType<typeof load>>;

  // The modules read their environment once, so every test of one configuration shares them.
  beforeAll(async () => {
    deployed = await load();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    host.check = () => ({ ok: true });
    for (const fake of PROCESS_FAKES) {
      vi.stubGlobal(fake, undefined);
    }
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    onTestFinished(installFakeClock(fixedClock(AT)));
    await called({ 'external-trigger': ago(5) });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The rows that the check gives. */
  const found = async () => {
    const { services } = await deployed.checkInstallation();
    return services;
  };
  const written = async () =>
    db
      .select({ message: journalEntries.messageKey, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(sql`${journalEntries.messageKey} LIKE 'installation_check%'`)
      .orderBy(asc(journalEntries.id));
  /** Everything that the check leaves for a person to read: its answer, the journal and the log. */
  const readable = async (check: InstallationCheck, log: readonly string[]) =>
    JSON.stringify([
      check,
      await db.select().from(journalEntries),
      await db.select().from(journalTechnicalDetails),
      log,
    ]);

  describe('with every quota limit entered', () => {
    beforeEach(async () => {
      await everyQuotaLimitEntered(db);
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[TRV-47] gives one success per service, rewrites the wake plan and journals that the check passed', async () => {
      const set = vi.spyOn(processFakeRuntimeCache(), 'set');
      const remove = vi.spyOn(processFakeRuntimeCache(), 'delete');

      const check = await deployed.checkInstallation();

      expect(check).toStrictEqual({ checkedAt: AT, services: rows() });
      expect(await plan()).toMatchObject({ value: { computedAt: AT } });
      expect(await written()).toStrictEqual([{ message: 'installation_check_passed', params: {} }]);
      expect([await db.$count(journalTechnicalDetails), await db.$count(incidents)]).toStrictEqual([
        0, 0,
      ]);
      const own = set.mock.calls.map(([name]) => name).filter((name) => name.startsWith(CHECK_KEY));
      expect([own.length, remove.mock.calls.map(([name]) => name)]).toStrictEqual([1, own]);
    });

    it('[CA-TRV-15] [TRV-47] fails the backup storage alone when it refuses the token, and says how to renew it', async () => {
      fakeBackupStorage().setAccess('token_expired');
      const reads = vi.spyOn(fakeStatsSource(), 'checkHealth');

      const check = await deployed.checkInstallation();

      expect(check.services).toStrictEqual(rows(['backup_storage', TOKEN_REFUSED]));
      expect(reads).toHaveBeenCalledOnce();
      expect(reads.mock.calls[0]?.[0].deadline).toBe(AT + 20_000);
      expect(await written()).toStrictEqual([
        { message: 'installation_check_failed', params: { failedCount: 1 } },
      ]);
      expect(await db.$count(journalTechnicalDetails)).toBe(0);
    });

    it('[TRV-47] says that the quota of the stats source is reached when the quota guard defers its call', async () => {
      await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', 1);
      await deployed.checkInstallation();
      const reads = vi.spyOn(fakeStatsSource(), 'checkHealth');

      const check = await deployed.checkInstallation();

      expect(check.services).toStrictEqual(rows(['stats_source', SOURCE_QUOTA]));
      expect(reads).not.toHaveBeenCalled();
    });

    it('[TRV-47] fails the trigger alone when it never called', async () => {
      processFakeRuntimeCache().evict(TICKS);

      expect(await found()).toStrictEqual(
        rows([
          'trigger_service',
          'The trigger service has never called: check that the Cloudflare Worker runs and holds the same CRON_SECRET as the deployment.',
        ]),
      );
    });

    it('[TRV-47] fails the stats source alone when it does not answer', async () => {
      fakeStatsSource().inject({ kind: 'outage', times: 1 });

      expect(await found()).toStrictEqual(rows(['stats_source', SOURCE_SILENT]));
    });

    it.each<readonly [string, 'get' | 'set' | 'delete', CacheRead]>([
      ['its write fails', 'set', CACHE_DOWN],
      ['its read fails', 'get', CACHE_DOWN],
      ['its deletion fails', 'delete', CACHE_DOWN],
      ['it gives another value back', 'get', { ok: true, value: 'another value' }],
    ])('[TRV-47] fails the runtime cache alone when %s', async (_name, operation, answer) => {
      onOwnKey(operation, answering(answer));

      expect(await found()).toStrictEqual(rows(['runtime_cache', CACHE_FAILS]));
    });

    it('[TRV-47] says that the calls of the trigger are unknown while the runtime cache fails', async () => {
      watchLog();
      processFakeRuntimeCache().setAvailable(false);

      expect(await found()).toStrictEqual(
        rows(
          ['runtime_cache', CACHE_FAILS],
          [
            'trigger_service',
            'The calls of the trigger service cannot be read while the runtime cache fails: correct the runtime cache first.',
          ],
        ),
      );
    });

    it("[TRV-47] [TRV-64] fails the trigger alone when it went silent, with each caller's last call in the owner's zone and no secret that a caller gave as its name", async () => {
      await setOwnerParam(db, 'display.timeZone', 'America/New_York');
      await called({ 'external-trigger': ago(180), [SECRETS.CRON_SECRET]: ago(600) });

      expect(await found()).toStrictEqual(
        rows([
          'trigger_service',
          'The trigger service last called on Wed 25 Nov 2026, 01:30: check that the Cloudflare Worker runs and holds the same CRON_SECRET as the deployment. Last calls: external-trigger (Wed 25 Nov 2026, 01:30), [secret] (Tue 24 Nov 2026, 18:30).',
        ]),
      );
    });

    it('[TRV-47] fails the runtime cache alone when it answers one second past the limit', async () => {
      const log = watchLog();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        // The spies first: restored later, they would put the fake timers back.
        vi.restoreAllMocks();
        vi.useRealTimers();
      });
      const late = vi.fn(
        async () =>
          new Promise<CacheRead>((resolve) => {
            setTimeout(resolve, 26_000, { ok: true, value: null });
          }),
      );
      onOwnKey('delete', late);
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const cleared = vi.spyOn(globalThis, 'clearTimeout');
      // The limits still running: PGlite sets timers too, so only those of 25 s count.
      const running = () => {
        const ended = new Set<unknown>(cleared.mock.calls.map(([timer]) => timer));
        return timers.mock.calls.filter(
          ([, delay], nth) => delay === 25_000 && !ended.has(timers.mock.results[nth]?.value),
        );
      };

      const onlyCacheRuns = () => {
        expect(late).toHaveBeenCalledOnce();
        expect(running()).toHaveLength(1);
      };

      const checking = deployed.checkInstallation();
      await vi.waitFor(onlyCacheRuns, { timeout: 10_000 });
      await vi.advanceTimersByTimeAsync(26_000);
      const check = await checking;

      expect(check.services).toStrictEqual(rows(['runtime_cache', TOO_LONG]));
      expect(log()).toStrictEqual([expect.stringContaining('"step":"runtime_cache"')]);
    });

    it.each<readonly [Service, (refuse: () => never) => void]>([
      ['database', (refuse) => vi.spyOn(db, 'execute').mockImplementation(refuse)],
      [
        'runtime_cache',
        (refuse) => {
          onOwnKey('set', refuse);
        },
      ],
      [
        'hosting',
        (refuse) => {
          host.check = refuse;
        },
      ],
      [
        'stats_source',
        (refuse) => vi.spyOn(fakeStatsSource(), 'checkHealth').mockImplementation(refuse),
      ],
      [
        'backup_storage',
        (refuse) => vi.spyOn(fakeBackupStorage(), 'ensureContainer').mockImplementation(refuse),
      ],
      [
        'trigger_service',
        (refuse) => {
          const cache = processFakeRuntimeCache();
          const { get } = cache;
          vi.spyOn(cache, 'get').mockImplementation(async (name) =>
            name === TICKS ? refuse() : get(name),
          );
        },
      ],
    ])(
      '[TRV-64] [TRV-47] keeps every secret out of the answer, the journal and the log when the check of %s throws them, and fails no other',
      async (service, breakWith) => {
        const log = watchLog();
        const secrets = Object.values(SECRETS);
        breakWith(() => {
          throw new Error(`refused with ${secrets.join(' and ')}`);
        });

        const check = await deployed.checkInstallation();

        expect(check.services).toStrictEqual(
          service === 'database' ? withoutDatabase(STOPPED) : rows([service, STOPPED]),
        );
        const text = await readable(check, log());
        expect(secrets.filter((secret) => text.includes(secret))).toStrictEqual([]);
        expect(log()).toStrictEqual([
          expect.stringMatching(
            new RegExp(String.raw`"step":"${service}".*refused with \[secret\]`, 'u'),
          ),
        ]);
      },
    );

    it('[TRV-47] answers in full, and logs why, when neither the wake plan nor the journal entry can be written', async () => {
      const log = watchLog();
      const cache = processFakeRuntimeCache();
      const { set } = cache;
      vi.spyOn(cache, 'set').mockImplementation(async (name, value, ttl) =>
        name === PLAN ? CACHE_DOWN : set(name, value, ttl),
      );
      await db.execute(
        sql`ALTER TABLE journal_entries ADD CONSTRAINT refused CHECK (message_key NOT LIKE 'installation_check%')`,
      );

      expect(await found()).toStrictEqual(rows());
      expect(log()).toStrictEqual([
        expect.stringContaining('could not write the wake plan'),
        expect.stringContaining('"step":"journal"'),
      ]);
    });

    it('[TRV-47] fails the database too when it answers but its parameters cannot be read', async () => {
      watchLog();
      await db.execute(sql`ALTER TABLE parameter_overrides RENAME TO parameter_overrides_away`);

      expect(await found()).toStrictEqual(
        rows(
          ['database', STOPPED],
          ['stats_source', STOPPED],
          ['backup_storage', STOPPED],
          ['trigger_service', STOPPED],
        ),
      );
      expect(await written()).toStrictEqual([
        { message: 'installation_check_failed', params: { failedCount: 4 } },
      ]);
    });
  });

  it('[TRV-47] still checks the runtime cache and the host while the database is down, and writes nothing', async () => {
    vi.spyOn(db, 'execute').mockRejectedValue(new Error('connection refused'));
    onOwnKey('get', answering(CACHE_DOWN));

    expect(await found()).toStrictEqual(
      withoutDatabase(
        'The database did not answer: run the check again in a minute, then look at the Neon console if it fails again.',
        ['runtime_cache', CACHE_FAILS],
      ),
    );
    expect(await written()).toStrictEqual([]);
    expect(await plan()).toStrictEqual({ ok: true, value: null });
  });

  it('[TRV-47] says that the database address is missing or refused on a deployment without one', async () => {
    const { checkInstallation } = await load({ VERCEL_ENV: 'preview', EGOSCOPE_FAKES: 'all' });

    const check = await checkInstallation();

    expect(check.services).toStrictEqual(
      withoutDatabase(
        'The database address is missing or refused: correct the deployment variables, then deploy again.',
      ),
    );
  });

  it('[TRV-47] fails the hosting outside Vercel, where the host gives neither of its variables', async () => {
    await everyQuotaLimitEntered(db);
    host.check = hostCheck;

    expect(await found()).toStrictEqual(
      rows([
        'hosting',
        'The host does not give VERCEL_ENV, VERCEL_DEPLOYMENT_ID: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.',
      ]),
    );
  });

  it('[TRV-64] [CA-TRV-15] shows nowhere the token that the backup storage refused', async () => {
    const log = watchLog();
    const token = key(6, 'base64url');
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(new Request(input, init).headers.get('Authorization') ?? '');
      await Promise.resolve();
      return Response.json({ message: `Bad credentials ${token}` }, { status: 401 });
    });
    const { checkInstallation } = await load({
      EGOSCOPE_FAKES: '',
      BACKUP_GITHUB_TOKEN: token,
      BACKUP_GITHUB_REPOSITORY: 'example-owner/example-backups',
    });

    const check = await checkInstallation();

    const storage = check.services.find(({ service }) => service === 'backup_storage');
    expect(storage?.problems[0]).toBe(TOKEN_REFUSED);
    expect(sent.filter((header) => header.includes(token))).toHaveLength(1);
    expect(await readable(check, log())).not.toContain(token);
  });

  describe('the quota limits', () => {
    it('[TRV-47] [CL-TRV-12] fails the row of each service whose limits are not entered, by their labels and the sheet that gives them, and names none of Lot 2', async () => {
      expect(await found()).toStrictEqual(NONE_ENTERED);
      expect(await written()).toStrictEqual([
        { message: 'installation_check_failed', params: { failedCount: 4 } },
      ]);
    });

    it("[TRV-47] [CL-TRV-12] names the one limit left, after the service's own failure", async () => {
      await setOwnerParam(db, 'quotas.statsSource.requestsPerDay', 200);
      await setOwnerParam(db, 'quotas.backupStorage.requestsPerHour', 5000);
      await setOwnerParam(db, 'quotas.backupStorage.maxFileMegabytes', 2048);
      fakeStatsSource().inject({ kind: 'outage', times: 1 });

      const { services } = await deployed.checkInstallation();

      expect(services[3]?.problems).toStrictEqual([
        SOURCE_SILENT,
        limits('statistics-source sheet', 'the stats source', 'megabytes a day'),
      ]);
      expect(services[4]).toStrictEqual(rows()[4]);
    });
  });

  describe('the checks of Lot 2', () => {
    it('[TRV-47] never calls them while the lot is 1', async () => {
      const steps: string[] = [];

      const { services } = await deployed.checkServices(lot2Check(steps));

      expect(steps).toStrictEqual([]);
      expect(services.map(({ service }) => service)).toStrictEqual(LOT_1_SERVICES);
    });

    it('[TRV-47] runs them after those of Lot 1 at lot 2, their rows last, and has none of its own yet', async () => {
      await everyQuotaLimitEntered(db);
      const { checkInstallation, checkServices } = await load({ EGOSCOPE_LOT: '2' });
      const steps: string[] = [];
      onOwnKey('delete', async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
        steps.push('lot 1');
        return { ok: true, value: null };
      });

      const given = await checkServices(lot2Check(steps));
      const own = await checkInstallation();

      expect(steps.slice(0, 2)).toStrictEqual(['lot 1', 'lot 2']);
      expect(given.services).toStrictEqual([
        ...rows(),
        { service: 'notifications', result: 'failure', problems: ['The webhook is missing.'] },
      ]);
      expect(own.services).toStrictEqual(rows());
    });
  });
});
