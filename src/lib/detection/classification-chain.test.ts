import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordStop } from './queue-incident';

import type { Database } from '@/lib/db';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type { ProviderName } from '@/lib/language-model';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const hoursFromNow = (hours: number): EpochMs => toEpochMs(NOW + hours * HOUR_MS);
// Workers AI's day ends at 00:00 UTC (CL-TRV-12).
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 16));
const GROQ_DELAY_MS = 30 * 60_000;
const FIRST = leaguePlayerId('p01');

const ACCOUNT = 'invented-account';
const TOKEN = 'made-up-chain-workers-ai-token';
const GROQ_KEY = 'invented-chain-groq-key';
const CLOUDFLARE = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_AI_API_TOKEN: TOKEN };
const EVERY_VALUE = { ...CLOUDFLARE, GROQ_API_KEY: GROQ_KEY };
const PRIMARY_MODEL = '@cf/zai-org/glm-4.7-flash';
const UNKNOWN_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const OTHER_FALLBACK = 'openai/gpt-oss-20b';
const BOTH: readonly ProviderName[] = ['workersAi', 'groq'];

const LANGUAGE_MODEL_FAKE = Symbol.for('egoscope.language-model.fake');
const RUNTIME_CACHE_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
// The wake plan a pass left: only the purge is due, an hour later.
const PLAN = {
  computedAt: NOW,
  entries: [{ task: 'purge', dueAt: hoursFromNow(1) }],
  probes: [],
} as const;
// The same, with the purge due a day later, after every instant the wake may plan.
const LATE_PLAN = { ...PLAN, entries: [{ task: 'purge', dueAt: hoursFromNow(24) }] } as const;

/** The read, the port and the wake plan of a server whose configuration holds `variables` alone. */
async function load(variables: Readonly<Record<string, string>>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return {
    chain: await import('./classification-chain'),
    languageModel: await import('@/lib/language-model'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

/** A server whose fakes are `fakes`, the runtime cache among them. */
const withFakes = async (fakes: string) =>
  load({ EGOSCOPE_FAKES: fakes, VERCEL_DEPLOYMENT_ID: 'dpl_classification_chain' });

/** The global `fetch` stubbed to record the address of each request, which it never answers. */
function recordRequests(): readonly string[] {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<never> => {
    requests.push(new Request(input, init).url);
    await Promise.resolve();
    throw new Error('The test answers no request.');
  });
  return requests;
}

/** An article retained an hour ago, with one pending part on the first player. */
async function queued(db: Database): Promise<void> {
  const { id: pressSourceId } = await insertPressSource(db);
  const { id } = await insertArticle(db, {
    pressSourceId,
    overrides: {
      retainedPublishedAt: new Date(hoursFromNow(-1)),
      firstCollectedAt: new Date(hoursFromNow(-1)),
      processingStatus: 'awaiting_classification',
    },
  });
  await insertArticlePart(db, {
    articleId: id,
    playerId: FIRST,
    overrides: { queueEntryKind: 'first_classification', queuedAt: new Date(hoursFromNow(-1)) },
  });
}

/** Saves the owner's value of a parameter over its version `expectedVersion`. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>): Promise<void> {
  const saved = await db.transaction(async (tx) => setParam(tx, change));
  if (!saved.ok) {
    throw new Error(`The parameter ${change.key} was not saved.`);
  }
}

/** A refusal for quota of the provider, with the delay it asks for or none. */
async function refuse(db: Database, service: ProviderName, retryAfterMs: number | null) {
  const resets = { requestsResetAt: null, tokensResetAt: null };
  const call = { httpRequests: 1, tokens: 0, neurons: 0, ...resets };
  const refused = { ok: false as const, error: { kind: 'quota_refused', retryAfterMs }, call };
  await withQuota(db, { service, estimate: {}, priority: false }, async () => {
    await Promise.resolve();
    return refused;
  });
}

/** Records that a run stopped for `cause`, in a transaction of its own. */
async function stop(db: Database, cause: QuotaIncidentCause): Promise<void> {
  await db.transaction(async (tx) => recordStop(tx, cause));
}

describe('classificationChain', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  // The requests that the test sent, which must stay none.
  let requests: readonly string[];

  beforeEach(async () => {
    // Each test is a fresh process, which holds no fake yet.
    vi.stubGlobal(LANGUAGE_MODEL_FAKE, undefined);
    requests = recordRequests();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  const CONFIGURATIONS: readonly Readonly<{
    configuration: string;
    variables: Readonly<Record<string, string>>;
    expected: readonly ProviderName[];
  }>[] = [
    { configuration: 'no variable', variables: {}, expected: [] },
    { configuration: 'the Groq key alone', variables: { GROQ_API_KEY: GROQ_KEY }, expected: [] },
    { configuration: 'both Cloudflare values', variables: CLOUDFLARE, expected: ['workersAi'] },
    {
      configuration: 'both Cloudflare values and the Groq key',
      variables: EVERY_VALUE,
      expected: BOTH,
    },
    {
      configuration: 'every value beside an invalid one',
      variables: { ...EVERY_VALUE, LOG_LEVEL: 'INFO' },
      expected: [],
    },
  ];

  it.each(CONFIGURATIONS)(
    "[DET-08] gives the providers of the chain in its order, none without Workers AI's configuration, with no request: $configuration",
    async ({ variables, expected }) => {
      const { chain } = await load(variables);
      const names = await chain.classificationChain(db);

      expect({ names, requests }).toStrictEqual({ names: expected, requests: [] });
    },
  );

  it('[DET-08] reads the models of the parameters in force, a primary model that Workers AI does not know giving no provider', async () => {
    const { chain } = await load(EVERY_VALUE);
    await save(db, { key: 'languageModel.primaryModel', value: UNKNOWN_MODEL, expectedVersion: 0 });
    const unknown = await chain.classificationChain(db);
    await save(db, { key: 'languageModel.primaryModel', value: PRIMARY_MODEL, expectedVersion: 1 });
    const known = await chain.classificationChain(db);
    await save(db, {
      key: 'languageModel.fallbackModel',
      value: OTHER_FALLBACK,
      expectedVersion: 0,
    });

    expect([unknown, known]).toStrictEqual([[], BOTH]);
    await expect(chain.classificationChain(db)).resolves.toStrictEqual(BOTH);
    expect(requests).toStrictEqual([]);
  });

  it("[DET-08] gives the fake's chain in the hermetic mode, Groq once its fallback is set, whatever the primary model", async () => {
    const { chain, languageModel } = await load({ EGOSCOPE_FAKES: 'language-model' });
    const alone = await chain.classificationChain(db);
    languageModel.fakeLanguageModel().setFallback(true);
    await save(db, { key: 'languageModel.primaryModel', value: UNKNOWN_MODEL, expectedVersion: 0 });

    expect(alone).toStrictEqual(['workersAi']);
    await expect(chain.classificationChain(db)).resolves.toStrictEqual(BOTH);
    expect(requests).toStrictEqual([]);
  });
});

describe('wakeQueue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;

  const entries = async () => {
    const reading = await loaded.wakePlan.readPlan(NOW);
    return reading.ok ? reading.plan.entries : reading.error;
  };

  /** Loads a server with `fakes` and writes the wake plan `plan` of its last pass. */
  async function start(fakes: string, plan: typeof PLAN | typeof LATE_PLAN): Promise<void> {
    loaded = await withFakes(fakes);
    await loaded.wakePlan.writePlan(plan);
  }

  beforeEach(async () => {
    vi.stubGlobal(RUNTIME_CACHE_FAKE, undefined);
    vi.stubGlobal(LANGUAGE_MODEL_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-10] wakes classification-resume when an item joins the queue outside a pass, and leaves the plan alone otherwise', async () => {
    await start('runtime-cache', PLAN);
    await loaded.chain.wakeQueue(db);
    const empty = await entries();
    await queued(db);
    await loaded.chain.wakeQueue(db);

    expect(empty).toStrictEqual(PLAN.entries);
    await expect(entries()).resolves.toStrictEqual([
      ...PLAN.entries,
      { task: 'classification-resume', dueAt: NOW },
    ]);
  });

  it('[DET-10] writes nothing inside a pass, which rewrites the plan at its end', async () => {
    await start('runtime-cache', PLAN);
    await queued(db);
    await loaded.wakePlan.duringPass(async () => loaded.chain.wakeQueue(db));

    await expect(entries()).resolves.toStrictEqual(PLAN.entries);
  });

  const CHAINS: readonly Readonly<{
    chain: string;
    fakes: string;
    fallback: boolean;
    dueAt: EpochMs;
  }>[] = [
    { chain: 'no language model', fakes: 'runtime-cache', fallback: false, dueAt: hoursFromNow(6) },
    {
      chain: 'Workers AI alone',
      fakes: 'runtime-cache,language-model',
      fallback: false,
      dueAt: NEXT_UTC_DAY,
    },
    {
      chain: 'Workers AI then Groq',
      fakes: 'runtime-cache,language-model',
      fallback: true,
      dueAt: hoursFromNow(0.5),
    },
  ];

  it.each(CHAINS)(
    "[DET-10] [CL-DET-04] wakes classification-resume at the earliest quota reset of the configured chain's providers, at the interval alone without a chain: $chain",
    async ({ fakes, fallback, dueAt }) => {
      await start(fakes, LATE_PLAN);
      loaded.languageModel.fakeLanguageModel().setFallback(fallback);
      await queued(db);
      await stop(db, 'refused_before_limit');
      await refuse(db, 'groq', GROQ_DELAY_MS);
      await refuse(db, 'workersAi', null);
      await insertCollectionRun(db, {
        overrides: { taskKey: 'detection', finishedAt: new Date(NOW), result: 'succeeded' },
      });
      await loaded.chain.wakeQueue(db);

      await expect(entries()).resolves.toStrictEqual([
        ...LATE_PLAN.entries,
        { task: 'classification-resume', dueAt },
      ]);
    },
  );
});
