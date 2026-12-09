import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';
import groqCompletion from '@data/fixtures/language-model/groq/completion.json';
import workersAiAnswer from '@data/fixtures/language-model/workers-ai/answer.json';
import workersAiFailures from '@data/fixtures/language-model/workers-ai/failures.json';

import { messagesOf } from './types';

import type { LanguageModelAccess } from './port';
import type { Budget, ClassificationRequest, ProviderName } from './types';

// Made-up values, which no rule of the secret scan takes for real ones (.gitleaks.toml).
const ACCOUNT = 'invented-account';
const TOKEN = 'made-up-port-workers-ai-token';
const GROQ_KEY = 'invented-port-groq-key';
const PRIMARY_MODEL = '@cf/zai-org/glm-4.7-flash';
const FALLBACK_MODEL = 'openai/gpt-oss-120b';
const UNKNOWN_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const MODELS = { primaryModel: PRIMARY_MODEL, fallbackModel: FALLBACK_MODEL };
const WORKERS_AI_ENDPOINT = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/${PRIMARY_MODEL}`;
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const CLOUDFLARE = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_AI_API_TOKEN: TOKEN };
const EVERY_VALUE = { ...CLOUDFLARE, GROQ_API_KEY: GROQ_KEY };
const DEADLINE_MS = 10_000;
const NOT_CONFIGURED = { ok: false, error: { kind: 'not_configured' } };
// Where the process keeps its one fake.
const SHARED_FAKE = Symbol.for('egoscope.language-model.fake');

const REQUEST: ClassificationRequest = {
  staticPart: {
    instructions: 'Report the facts that each article tells of each recognized player.',
    typeSheets: 'Type public_dispute: a public argument with a coach or a teammate.',
    doNotRepropose: 'Do not repropose: none.',
  },
  articles: [{ id: 'article-1', text: 'Tobias Quillfeather argues with his coach on the bench.' }],
  schema: {
    name: 'classification',
    schema: { type: 'object', required: ['articles'], additionalProperties: false },
  },
};

/** A recorded answer: its status, its headers and its JSON body. */
type Recorded = Readonly<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: unknown;
}>;

/** A request that left the application, as the provider received it. */
type Sent = Readonly<{
  url: string;
  headers: Readonly<Record<string, string>>;
  body: Readonly<Record<string, unknown>>;
}>;

/** The fields of a request's JSON body, in the order it writes them. */
function fieldsOf(text: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('The request body is not a JSON object.');
  }
  return Object.fromEntries<unknown>(Object.entries(parsed));
}

/** The global `fetch` played from `answers` in turn, which records each request it receives. */
function stubFetch(...answers: readonly Recorded[]): Sent[] {
  const sent: Sent[] = [];
  const pending = [...answers];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { url, headers } = request;
    sent.push({
      url,
      headers: Object.fromEntries(headers),
      body: fieldsOf(await request.text()),
    });
    const answer = pending.shift();
    if (answer === undefined) {
      throw new Error('The test answers no further request.');
    }
    return Response.json(answer.body, { status: answer.status, headers: answer.headers });
  });
  return sent;
}

/** The port of a server whose configuration holds `variables` alone: its modules load afresh. */
async function portWith(variables: Readonly<Record<string, string>>) {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return import('./port');
}

const chainOf = (access: LanguageModelAccess): readonly (readonly [string, string])[] =>
  access.ok ? access.model.providers.map(({ name, model }) => [name, model] as const) : [];

const passThrough: Budget = async (_provider, call) => ok(await call());

/** The provider whose answer a classification of `REQUEST` takes, every answer usable; null without one. */
async function answeringProvider(access: LanguageModelAccess): Promise<ProviderName | null> {
  if (!access.ok) {
    return null;
  }
  const result = await access.model.classify(
    { deadline: toEpochMs(now() + DEADLINE_MS), signal: new AbortController().signal },
    REQUEST,
    { budget: passThrough, validate: ({ raw }) => ok(raw), attempts: 2 },
  );
  return result.ok ? result.answer.provider : null;
}

describe('languageModel', () => {
  beforeEach(() => {
    // Each test is a fresh process, which holds no fake yet.
    vi.stubGlobal(SHARED_FAKE, undefined);
  });

  it.each([
    ['CLOUDFLARE_ACCOUNT_ID', { CLOUDFLARE_AI_API_TOKEN: TOKEN, GROQ_API_KEY: GROQ_KEY }],
    ['CLOUDFLARE_AI_API_TOKEN', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, GROQ_API_KEY: GROQ_KEY }],
  ])(
    '[DET-08] answers "not configured" without %s, even with a Groq key or a primary model that Workers AI does not know, and calls nothing',
    async (_missing, variables) => {
      const sent = stubFetch();
      const { languageModel } = await portWith(variables);

      expect([
        languageModel(MODELS),
        languageModel({ ...MODELS, primaryModel: UNKNOWN_MODEL }),
      ]).toStrictEqual([NOT_CONFIGURED, NOT_CONFIGURED]);
      expect(sent).toStrictEqual([]);
    },
  );

  it('answers "not configured" while the configuration is invalid, every value included, even for a primary model that Workers AI does not know', async () => {
    const sent = stubFetch();
    const { languageModel } = await portWith({ ...EVERY_VALUE, LOG_LEVEL: 'INFO' });

    expect([
      languageModel(MODELS),
      languageModel({ ...MODELS, primaryModel: UNKNOWN_MODEL }),
    ]).toStrictEqual([NOT_CONFIGURED, NOT_CONFIGURED]);
    expect(sent).toStrictEqual([]);
  });

  it('[TRV-16] [DET-08] serves Workers AI alone without a Groq key, which posts the request to its one address with the token alone', async () => {
    const sent = stubFetch(workersAiAnswer);
    const { languageModel } = await portWith(CLOUDFLARE);
    const access = languageModel(MODELS);
    const answering = await answeringProvider(access);

    expect(chainOf(access)).toStrictEqual([['workersAi', PRIMARY_MODEL]]);
    expect(answering).toBe('workersAi');
    expect(sent.map(({ url, headers }) => [url, headers])).toStrictEqual([
      [
        WORKERS_AI_ENDPOINT,
        { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      ],
    ]);
  });

  it('[DET-08] follows Workers AI with Groq when GROQ_API_KEY is set, which takes the same request once the primary is refused for quota', async () => {
    const sent = stubFetch(workersAiFailures.neurons_used_up, groqCompletion);
    const { languageModel } = await portWith(EVERY_VALUE);
    const access = languageModel(MODELS);
    const answering = await answeringProvider(access);

    expect(chainOf(access)).toStrictEqual([
      ['workersAi', PRIMARY_MODEL],
      ['groq', FALLBACK_MODEL],
    ]);
    expect(answering).toBe('groq');
    expect(sent.map(({ url, headers }) => [url, headers])).toStrictEqual([
      [
        WORKERS_AI_ENDPOINT,
        { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      ],
      [GROQ_ENDPOINT, { authorization: `Bearer ${GROQ_KEY}`, 'content-type': 'application/json' }],
    ]);
    expect(sent.map(({ body }) => [Object.keys(body), body['messages']])).toStrictEqual([
      [['messages', 'max_completion_tokens', 'response_format'], messagesOf(REQUEST)],
      [
        ['model', 'messages', 'response_format', 'reasoning_effort', 'max_completion_tokens'],
        messagesOf(REQUEST),
      ],
    ]);
  });

  it('[DET-08] calls each provider with the model that the caller passes', async () => {
    const { languageModel } = await portWith(EVERY_VALUE);
    const access = languageModel({
      primaryModel: PRIMARY_MODEL,
      fallbackModel: 'openai/gpt-oss-20b',
    });

    expect(chainOf(access)).toStrictEqual([
      ['workersAi', PRIMARY_MODEL],
      ['groq', 'openai/gpt-oss-20b'],
    ]);
  });

  it.each([
    ['without a Groq key', CLOUDFLARE],
    ['even with a Groq key', EVERY_VALUE],
  ])(
    '[DET-08] answers unknown_model for a primary model that Workers AI does not know, %s, and calls nothing',
    async (_case, variables) => {
      const sent = stubFetch();
      const { languageModel } = await portWith(variables);

      expect(languageModel({ ...MODELS, primaryModel: UNKNOWN_MODEL })).toStrictEqual({
        ok: false,
        error: { kind: 'unknown_model', provider: 'workersAi', model: UNKNOWN_MODEL },
      });
      expect(sent).toStrictEqual([]);
    },
  );

  it('[TRV-64] puts neither the token, the Groq key nor the account ID into any access value', async () => {
    const configurations = [
      { ...CLOUDFLARE, GROQ_API_KEY: GROQ_KEY, LOG_LEVEL: 'INFO' },
      { CLOUDFLARE_AI_API_TOKEN: TOKEN, GROQ_API_KEY: GROQ_KEY },
      { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, GROQ_API_KEY: GROQ_KEY },
      CLOUDFLARE,
      EVERY_VALUE,
    ];
    const accesses: LanguageModelAccess[] = [];
    for (const variables of configurations) {
      const { languageModel } = await portWith(variables);
      accesses.push(
        languageModel(MODELS),
        languageModel({ ...MODELS, primaryModel: UNKNOWN_MODEL }),
      );
    }
    const written = JSON.stringify(accesses);

    expect(accesses.map(({ ok: served }) => served)).toContain(true);
    expect([TOKEN, GROQ_KEY, ACCOUNT].filter((secret) => written.includes(secret))).toStrictEqual(
      [],
    );
  });

  it("[DET-08] serves the chain of the process's fakes when EGOSCOPE_FAKES names the port, the fallback once configured", async () => {
    const { fakeLanguageModel, languageModel } = await portWith({
      EGOSCOPE_FAKES: 'language-model',
    });
    const alone = languageModel(MODELS);
    fakeLanguageModel().setFallback(true);
    const chained = languageModel(MODELS);

    expect(alone.ok && alone.model.providers.map(({ name }) => name)).toStrictEqual(['workersAi']);
    expect(chained.ok && chained.model.providers).toStrictEqual([
      fakeLanguageModel().primary,
      fakeLanguageModel().fallback,
    ]);
  });

  it('serves the fakes under their own model names, whatever the caller passes', async () => {
    const { fakeLanguageModel, languageModel } = await portWith({ EGOSCOPE_FAKES: 'all' });
    fakeLanguageModel().setFallback(true);

    expect(
      chainOf(languageModel({ primaryModel: UNKNOWN_MODEL, fallbackModel: 'invented-model' })),
    ).toStrictEqual([
      ['workersAi', 'fake-workers-ai'],
      ['groq', 'fake-groq'],
    ]);
  });

  it.each([['.'], ['..']])(
    '[DET-08] [TRV-64] answers "not configured" for the account ID "%s", which an address would read as a step of the path, every other value set, and calls nothing',
    async (account) => {
      const sent = stubFetch();
      const { languageModel, providerNames } = await portWith({
        ...EVERY_VALUE,
        CLOUDFLARE_ACCOUNT_ID: account,
      });

      expect([
        languageModel(MODELS),
        providerNames(MODELS),
        providerNames({ ...MODELS, primaryModel: UNKNOWN_MODEL }),
      ]).toStrictEqual([NOT_CONFIGURED, NOT_CONFIGURED, NOT_CONFIGURED]);
      expect(sent).toStrictEqual([]);
    },
  );

  it('gives one fake to every copy of the module', async () => {
    const first = await portWith({ EGOSCOPE_FAKES: 'all' });
    const second = await portWith({ EGOSCOPE_FAKES: 'all' });

    expect(second).not.toBe(first);
    expect(second.fakeLanguageModel()).toBe(first.fakeLanguageModel());
  });
});

describe('providerNames', () => {
  const OTHER_FALLBACK = { ...MODELS, fallbackModel: 'openai/gpt-oss-20b' };
  const UNKNOWN_PRIMARY = { ...MODELS, primaryModel: UNKNOWN_MODEL };
  const UNKNOWN_MODEL_ERROR = {
    ok: false,
    error: { kind: 'unknown_model', provider: 'workersAi', model: UNKNOWN_MODEL },
  };
  const NAMES_ALONE = { ok: true, value: ['workersAi'] };
  const NAMES_CHAINED = { ok: true, value: ['workersAi', 'groq'] };
  // Every configuration of the brief that a real or a fake chain can start from.
  const CONFIGURATIONS: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    ['no variable', {}],
    ['the Groq key alone', { GROQ_API_KEY: GROQ_KEY }],
    ['no account ID', { CLOUDFLARE_AI_API_TOKEN: TOKEN, GROQ_API_KEY: GROQ_KEY }],
    ['no token', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, GROQ_API_KEY: GROQ_KEY }],
    ['an invalid configuration', { ...EVERY_VALUE, LOG_LEVEL: 'INFO' }],
    ['fakes beside a real credential', { CLOUDFLARE_AI_API_TOKEN: TOKEN, EGOSCOPE_FAKES: 'all' }],
    ['both Cloudflare values', CLOUDFLARE],
    ['every value', EVERY_VALUE],
    ['the fakes of the port', { EGOSCOPE_FAKES: 'language-model' }],
    ['every fake', { EGOSCOPE_FAKES: 'all' }],
  ];

  beforeEach(() => {
    // Each test is a fresh process, which holds no fake yet.
    vi.stubGlobal(SHARED_FAKE, undefined);
  });

  it.each([
    ['without the account ID', { CLOUDFLARE_AI_API_TOKEN: TOKEN, GROQ_API_KEY: GROQ_KEY }],
    ['without the token', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, GROQ_API_KEY: GROQ_KEY }],
    ['with the Groq key alone', { GROQ_API_KEY: GROQ_KEY }],
    ['with no variable at all', {}],
  ])('[DET-08] answers "not configured" %s', async (_case, variables) => {
    const { providerNames } = await portWith(variables);

    expect([providerNames(MODELS), providerNames(UNKNOWN_PRIMARY)]).toStrictEqual([
      NOT_CONFIGURED,
      NOT_CONFIGURED,
    ]);
  });

  it.each([
    ['an invalid configuration', { ...EVERY_VALUE, LOG_LEVEL: 'INFO' }],
    ['fakes beside a real credential', { ...CLOUDFLARE, EGOSCOPE_FAKES: 'all' }],
  ])('[DET-08] answers "not configured" on %s', async (_case, variables) => {
    const { providerNames } = await portWith(variables);

    expect([providerNames(MODELS), providerNames(UNKNOWN_PRIMARY)]).toStrictEqual([
      NOT_CONFIGURED,
      NOT_CONFIGURED,
    ]);
  });

  it('[DET-08] gives Workers AI alone with both Cloudflare values, and Groq after it once the Groq key is set, whatever the fallback model', async () => {
    const alone = await portWith(CLOUDFLARE);
    const aloneNames = alone.providerNames(MODELS);
    const chained = await portWith(EVERY_VALUE);

    expect([
      aloneNames,
      chained.providerNames(MODELS),
      chained.providerNames(OTHER_FALLBACK),
    ]).toStrictEqual([NAMES_ALONE, NAMES_CHAINED, NAMES_CHAINED]);
  });

  it.each([
    ['without a Groq key', CLOUDFLARE],
    ['with a Groq key', EVERY_VALUE],
  ])(
    '[DET-08] answers unknown_model, as the caller passed the model, for a primary model that Workers AI does not know, %s',
    async (_case, variables) => {
      const { providerNames } = await portWith(variables);

      expect(providerNames(UNKNOWN_PRIMARY)).toStrictEqual(UNKNOWN_MODEL_ERROR);
    },
  );

  it.each([['all'], ['language-model']])(
    '[DET-08] gives the names of the fake providers under EGOSCOPE_FAKES=%s, the fallback only while it is set, whatever the models',
    async (fakes) => {
      const { fakeLanguageModel, providerNames } = await portWith({ EGOSCOPE_FAKES: fakes });
      const first = providerNames(MODELS);
      fakeLanguageModel().setFallback(true);
      const chained = [providerNames(MODELS), providerNames(UNKNOWN_PRIMARY)];
      fakeLanguageModel().setFallback(false);
      const last = [providerNames(MODELS), providerNames(UNKNOWN_PRIMARY)];

      expect([first, chained, last]).toStrictEqual([
        NAMES_ALONE,
        [NAMES_CHAINED, NAMES_CHAINED],
        [NAMES_ALONE, NAMES_ALONE],
      ]);
    },
  );

  it('[DET-08] agrees with the chain that languageModel serves, for every configuration, both primary models, and the fake with its fallback off and on', async () => {
    const read: unknown[] = [];
    const served: unknown[] = [];
    for (const [, variables] of CONFIGURATIONS) {
      const { fakeLanguageModel, languageModel, providerNames } = await portWith(variables);
      for (const hasFallback of [false, true]) {
        fakeLanguageModel().setFallback(hasFallback);
        for (const models of [MODELS, UNKNOWN_PRIMARY]) {
          const access = languageModel(models);
          read.push(providerNames(models));
          served.push(
            access.ok
              ? { ok: true, value: access.model.providers.map(({ name }) => name) }
              : access,
          );
        }
      }
    }

    expect(read).toHaveLength(CONFIGURATIONS.length * 4);
    expect(read).toStrictEqual(served);
  });

  it('[DET-08] calls no provider for any configuration', async () => {
    const sent = stubFetch();
    for (const [, variables] of CONFIGURATIONS) {
      const { providerNames } = await portWith(variables);
      providerNames(MODELS);
      providerNames(UNKNOWN_PRIMARY);
    }

    expect(sent).toStrictEqual([]);
  });

  it('[TRV-64] puts neither the token, the Groq key nor the account ID into any result', async () => {
    const results: unknown[] = [];
    for (const [, variables] of CONFIGURATIONS) {
      const { providerNames } = await portWith(variables);
      results.push(providerNames(MODELS), providerNames(UNKNOWN_PRIMARY));
    }
    const written = JSON.stringify(results);

    expect(results).toContainEqual(NAMES_CHAINED);
    expect([TOKEN, GROQ_KEY, ACCOUNT].filter((secret) => written.includes(secret))).toStrictEqual(
      [],
    );
  });
});
