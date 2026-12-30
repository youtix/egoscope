import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  serveTestDatabase,
  telegramLinks,
} from '@/lib/db';
import { fakeLanguageModel } from '@/lib/language-model';
import { fakePressFeeds } from '@/lib/press-feeds';
import { processFakeRuntimeCache } from '@/lib/runtime-cache';
import { fakeStatsSource } from '@/lib/stats-source';
import { fakeTelegram } from '@/lib/telegram';
import {
  DATABASE_TEST_TIMEOUT_MS,
  everyQuotaLimitEntered,
  insertLinkCode,
  insertPressSource,
  insertTelegramLink,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ServiceCheck } from './installation-check';
import type { Database } from '@/lib/db';
import type { LanguageModelError } from '@/lib/language-model';
import type { TelegramError } from '@/lib/telegram';

type Service = ServiceCheck['service'];
type Failure = readonly [service: Service, ...problems: readonly string[]];

const PROCESS_FAKES = [
  'egoscope.runtime-cache.process-fake',
  'egoscope.stats-source.fake',
  'egoscope.backup-storage.fake',
  'egoscope.language-model.fake',
  'egoscope.press-feeds.fake',
  'egoscope.telegram.fake',
].map((name) => Symbol.for(name));
// Wednesday 25 November 2026, 09:30 UTC: 10:30 in Paris, 04:30 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const TTL_SECONDS = 3600;
const BASE = 'https://egoscope.example.test';
const ADDRESS = `${BASE}/api/telegram/webhook`;
const key = (byte: number, encoding: 'base64' | 'base64url') =>
  Buffer.alloc(32, byte).toString(encoding);
const SECRETS = {
  CRON_SECRET: key(1, 'base64url'),
  FINGERPRINT_KEY: key(2, 'base64url'),
  TELEGRAM_WEBHOOK_SECRET: key(3, 'base64url'),
  BACKUP_ENCRYPTION_KEY: key(5, 'base64'),
};
const FAKES = 'stats-source,backup-storage,runtime-cache,language-model,press-feeds,telegram';
const CONFIGURATION = {
  ...SECRETS,
  LOG_LEVEL: 'debug',
  APP_BASE_URL: BASE,
  EGOSCOPE_FAKES: FAKES,
};
const LOT_1_SERVICES = [
  'database',
  'runtime_cache',
  'hosting',
  'stats_source',
  'backup_storage',
  'trigger_service',
] as const;
const LOT_2_SERVICES = ['language_model', 'news_feeds', 'notifications'] as const;

const ACCOUNT = 'invented-account';
const TOKEN = 'made-up-check-workers-ai-token';
const CLOUDFLARE = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_AI_API_TOKEN: TOKEN };
const GROQ = { GROQ_API_KEY: 'invented-check-groq-key' };
const NO_FAKES = { EGOSCOPE_FAKES: '' };
const OWNER = { id: 700_000_101, type: 'private' } as const;
const CODE = 'p'.repeat(43);

const STOPPED =
  'The check of this service stopped on an error: run it again, then read the server log if it stops again.';
const MODEL_NOT_CONFIGURED =
  'The language model is not configured: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN in the Vercel project settings, then deploy again.';
const WORKERS_AI_SILENT =
  'Workers AI gave no usable answer: it may be out of service, so run the check again later, or it may refuse the key, so check CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_API_TOKEN in the Vercel project settings.';
const GROQ_SILENT =
  'Groq gave no usable answer: it may be out of service, so run the check again later, or it may refuse the key, so check GROQ_API_KEY in the Vercel project settings.';
const FEED_SILENT = 'The feed did not answer: open the press sources and check its address.';
const TELEGRAM_NOT_CONFIGURED =
  'Telegram is not configured: set TELEGRAM_BOT_TOKEN to the token that BotFather gives, in the Vercel project settings, then deploy again.';
const TELEGRAM_TOKEN =
  "Telegram refuses the bot's token: create a new one with BotFather, set it as TELEGRAM_BOT_TOKEN in the Vercel project settings, then deploy again.";
const TELEGRAM_SILENT = 'Telegram gave no usable answer: run the check again later.';
const POLLING =
  'Messages to the bot still arrive, but more slowly, by a periodic check (polling): ';
const refusedWith = (description: string) =>
  `${POLLING}Telegram refused the webhook and said "${description}". Correct APP_BASE_URL or TELEGRAM_WEBHOOK_SECRET in the Vercel project settings, deploy again, then run the check again.`;

/** The check, and its Lot 2 half, as a deployment with `variables` beside the test's configuration loads them. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  const configuration = { ...CONFIGURATION, ...variables };
  for (const [name, value] of Object.entries(configuration)) {
    vi.stubEnv(name, value);
  }
  // No test environment passes the host's check with a database.
  vi.doMock(import('@/lib/env'), async (importOriginal) => ({
    ...(await importOriginal()),
    hostCheck: () => ({ ok: true }) as const,
  }));
  return {
    ...(await import('./installation-check')),
    lot2: await import('./installation-check-lot2'),
  };
}

/** The rows of `services`, each a success but those of `failures`. */
const rows = (
  services: readonly Service[],
  ...failures: readonly Failure[]
): readonly ServiceCheck[] =>
  services.map((service) => {
    const [, ...problems] = failures.find(([failed]) => failed === service) ?? [service];
    return { service, result: problems.length === 0 ? 'success' : 'failure', problems };
  });

/** The context of a check that starts at `AT`. */
const context = () => ({
  deadline: toEpochMs(AT + 20_000),
  signal: new AbortController().signal,
});

const watchLog = () => {
  const watched = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  return () => watched.flatMap((spy) => spy.mock.calls.map(([line]) => String(line)));
};

/** Registers the webhook and has Telegram fail to deliver to it, saying `message`. */
const failDelivery = async (message: string) => {
  const secretToken = SECRETS.TELEGRAM_WEBHOOK_SECRET;
  await fakeTelegram().setWebhook(context(), { url: ADDRESS, secretToken });
  fakeTelegram().failWebhookDelivery(message, fakeTelegram().deliver(OWNER, 'Undelivered'));
};

/** The global `fetch` stubbed to keep the address of each request, which it never answers. */
function recordRequests(): readonly string[] {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<never> => {
    requests.push(new Request(input, init).url);
    await Promise.resolve();
    throw new Error('The test answers no request.');
  });
  return requests;
}

describe('the Lot 2 installation checks', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let deployed: Awaited<ReturnType<typeof load>>;

  beforeAll(async () => {
    deployed = await load({ EGOSCOPE_LOT: '2' });
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    for (const fake of PROCESS_FAKES) {
      vi.stubGlobal(fake, undefined);
    }
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    onTestFinished(installFakeClock(fixedClock(AT)));
    const ticks = { lastAcceptedAt: AT, callers: { 'external-trigger': AT } };
    await processFakeRuntimeCache().set('tick:last', ticks, TTL_SECONDS);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The problems of `service` in a whole check. */
  const problemsOf = async (service: Service) => {
    const { services } = await deployed.checkInstallation();
    return services.find((row) => row.service === service)?.problems;
  };
  const source = async (outletName: string, host: string) => {
    // A host that the fake's own invented feeds never use.
    const feedUrl = `https://check-${host}.example.test/feed.xml`;
    await insertPressSource(db, { overrides: { outletName, feedUrl, feedUrlKey: feedUrl } });
    return feedUrl;
  };
  const inboundModes = async () =>
    db.select({ mode: telegramLinks.inboundMode }).from(telegramLinks);
  const inPollingMode = async () =>
    insertTelegramLink(db, { overrides: { inboundMode: 'polling' } });

  describe('with every quota limit entered', () => {
    beforeEach(async () => {
      await everyQuotaLimitEntered(db);
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[TRV-47] gives one success per service, those of Lot 2 last, and registers the webhook', async () => {
      fakePressFeeds().publish(await source('Baseline Wire', 'baseline'), { items: [] });

      const { services } = await deployed.checkInstallation();

      expect(services).toStrictEqual(rows([...LOT_1_SERVICES, ...LOT_2_SERVICES]));
      expect(await fakeTelegram().getWebhookInfo(context())).toMatchObject({
        value: { url: ADDRESS },
      });
      expect(await inboundModes()).toStrictEqual([{ mode: 'webhook' }]);
    });

    it('[TRV-47] [CA-TRV-15] gives every failure on the row of its own service, in the same check', async () => {
      await source('Courtside Daily', 'courtside');
      fakeLanguageModel().primary.failNext({ kind: 'unavailable' });
      fakeTelegram().failNext('getWebhookInfo', [
        { kind: 'unauthorized' },
        { kind: 'unauthorized' },
      ]);
      fakeStatsSource().inject({ kind: 'outage', times: 1 });

      const { services } = await deployed.checkInstallation();

      expect(services).toStrictEqual(
        rows(
          [...LOT_1_SERVICES, ...LOT_2_SERVICES],
          ['stats_source', 'The stats source did not answer: run the check again later.'],
          ['language_model', WORKERS_AI_SILENT],
          ['news_feeds', `Courtside Daily: ${FEED_SILENT}`],
          ['notifications', TELEGRAM_TOKEN],
        ),
      );
      // The check answers the owner at once: its failed calls are not journaled (CL-TRV-31).
      expect(await db.$count(journalTechnicalDetails)).toBe(0);
    });

    it.each<readonly [Service, (refuse: () => never) => void]>([
      [
        'language_model',
        (refuse) => vi.spyOn(fakeLanguageModel().primary, 'complete').mockImplementation(refuse),
      ],
      ['news_feeds', (refuse) => vi.spyOn(fakePressFeeds(), 'readFeed').mockImplementation(refuse)],
      [
        'notifications',
        (refuse) => vi.spyOn(fakeTelegram(), 'getWebhookInfo').mockImplementation(refuse),
      ],
    ])(
      '[TRV-47] [TRV-64] fails %s alone when its check throws, and shows none of the secrets thrown',
      async (service, breakWith) => {
        const log = watchLog();
        fakePressFeeds().publish(await source('Baseline Wire', 'baseline'), { items: [] });
        const secrets = Object.values(SECRETS);
        breakWith(() => {
          throw new Error(`refused with ${secrets.join(' and ')}`);
        });

        const check = await deployed.checkInstallation();

        expect(check.services).toStrictEqual(
          rows([...LOT_1_SERVICES, ...LOT_2_SERVICES], [service, STOPPED]),
        );
        const text = JSON.stringify([check, log(), await db.select().from(journalEntries)]);
        expect(secrets.filter((secret) => text.includes(secret))).toStrictEqual([]);
      },
    );

    it("[TRV-64] shows no secret that Telegram's texts or an outlet's name hold, in the answer, the journal or the log", async () => {
      const log = watchLog();
      const secret = SECRETS.TELEGRAM_WEBHOOK_SECRET;
      await source(`Courtside ${SECRETS.CRON_SECRET}`, 'courtside');
      fakeTelegram().refuseWebhooks(`Bad Request: ${secret}`);
      const refused = await deployed.checkInstallation();
      fakeTelegram().refuseWebhooks(null);
      await failDelivery(`Wrong response for ${secret}`);
      const undelivered = await deployed.checkInstallation();

      expect(refused.services.slice(-2).map(({ problems }) => problems)).toStrictEqual([
        [`Courtside [secret]: ${FEED_SILENT}`],
        [refusedWith('Bad Request: [secret]')],
      ]);
      expect(undelivered.services.at(-1)?.problems).toStrictEqual([
        expect.stringContaining('said "Wrong response for [secret]"'),
      ]);
      const text = JSON.stringify([
        refused,
        undelivered,
        await db.select().from(journalEntries),
        await db.select().from(journalTechnicalDetails),
        log(),
      ]);
      expect(Object.values(SECRETS).filter((value) => text.includes(value))).toStrictEqual([]);
    });

    it('[TRV-47] [CA-TRV-15] sends one made-up request to each provider of the chain, even when the first answers', async () => {
      const { primary, fallback, setFallback } = fakeLanguageModel();
      setFallback(true);
      const calls = vi.spyOn(primary, 'complete');

      expect(await problemsOf('language_model')).toStrictEqual([]);

      const request = {
        staticPart: {
          instructions: 'Answer with the JSON object {"read": true} and nothing else.',
          typeSheets: '',
          doNotRepropose: '',
        },
        articles: [{ id: 'installation-check', text: 'A made-up article.' }],
        schema: {
          name: 'installation_check',
          schema: {
            type: 'object',
            properties: { read: { type: 'boolean' } },
            required: ['read'],
            additionalProperties: false,
          },
        },
      };
      expect(primary.received()).toStrictEqual([request]);
      expect(fallback.received()).toStrictEqual([request]);
      expect(calls.mock.calls[0]?.[0].deadline).toBe(AT + 20_000);
    });

    it.each<readonly [LanguageModelError, readonly string[]]>([
      [{ kind: 'schema_not_met' }, []],
      [{ kind: 'malformed' }, []],
      [{ kind: 'timeout' }, [GROQ_SILENT]],
      [
        { kind: 'quota_refused', retryAfterMs: null },
        ['The quota of Groq is reached: run the check again after its reset.'],
      ],
    ])('[TRV-47] [CA-TRV-15] judges Groq by its own answer, %o', async (error, problems) => {
      fakeLanguageModel().setFallback(true);
      fakeLanguageModel().fallback.failNext(error);

      expect(await problemsOf('language_model')).toStrictEqual(problems);
    });

    it('[TRV-47] [CA-TRV-15] names both providers, in the order of the chain, when neither answers', async () => {
      fakeLanguageModel().setFallback(true);
      fakeLanguageModel().primary.failNext({ kind: 'timeout' });
      fakeLanguageModel().fallback.failNext({ kind: 'unavailable' });

      expect(await problemsOf('language_model')).toStrictEqual([WORKERS_AI_SILENT, GROQ_SILENT]);
    });

    it("[TRV-47] asks each provider within its own quota, and says until when a rolling minute holds it back, in the owner's zone", async () => {
      await setOwnerParam(db, 'quotas.workersAi.requestsPerMinute', 1);
      await setOwnerParam(db, 'display.timeZone', 'America/New_York');
      fakeLanguageModel().setFallback(true);

      expect(await problemsOf('language_model')).toStrictEqual([]);
      expect(await problemsOf('language_model')).toStrictEqual([
        'The quota of Workers AI is reached until Wed 25 Nov 2026, 04:32: run the check again after that.',
      ]);
      expect(fakeLanguageModel().primary.received()).toHaveLength(1);
      expect(fakeLanguageModel().fallback.received()).toHaveLength(2);
    });

    it('[TRV-47] names the outlet of each source that failed, and writes the same text once', async () => {
      fakePressFeeds().publish(await source('Baseline Wire', 'baseline'), { items: [] });
      await source('Courtside Daily', 'courtside');
      await source('Courtside Daily', 'courtside-second');
      fakePressFeeds().failNext(await source('Dunk Report', 'dunk'), [
        { kind: 'http_error', status: 503 },
      ]);

      expect(await problemsOf('news_feeds')).toStrictEqual([
        `Courtside Daily: ${FEED_SILENT}`,
        'Dunk Report: The feed answered with error 503: open the press sources and check its address.',
      ]);
    });

    it('[TRV-47] succeeds without any active press source', async () => {
      expect(await problemsOf('news_feeds')).toStrictEqual([]);
    });

    it('[TRV-47] [CA-TRV-15] in polling mode, reads a tap on Start that waits before it registers the webhook, which would drop it', async () => {
      await insertTelegramLink(db, {
        overrides: {
          status: 'awaiting_confirmation',
          chatId: null,
          linkedAt: null,
          inboundMode: 'polling',
        },
      });
      await insertLinkCode(db, { code: CODE });
      fakeTelegram().deliver(OWNER, `/start ${CODE}`);

      // The confirmation of the link uses the one message a second that Telegram's limit allows.
      expect(await problemsOf('notifications')).toStrictEqual([
        'The quota of Telegram is reached until Wed 25 Nov 2026, 10:30: run the check again after that.',
      ]);
      const link = { status: 'linked', chatId: OWNER.id };
      expect(await db.select().from(telegramLinks)).toMatchObject([link]);
      const aSecondLater = fixedClock(toEpochMs(AT + 1000));
      onTestFinished(installFakeClock(aSecondLater));
      expect(await problemsOf('notifications')).toStrictEqual([]);
      expect(await db.select().from(telegramLinks)).toMatchObject([
        { ...link, inboundMode: 'webhook' },
      ]);
    });

    it('[TRV-47] registers the webhook even when the read of the waiting updates fails', async () => {
      await inPollingMode();
      fakeTelegram().failNext('getUpdates', [{ kind: 'unreachable' }]);

      expect(await problemsOf('notifications')).toStrictEqual([]);
      expect(await inboundModes()).toStrictEqual([{ mode: 'webhook' }]);
    });

    it('[TRV-47] reads no update in webhook mode, and shows nothing of a delivery error that is over', async () => {
      const reads = vi.spyOn(fakeTelegram(), 'getUpdates');
      fakeTelegram().failWebhookDelivery('Connection refused');

      expect(await problemsOf('notifications')).toStrictEqual([]);
      expect(reads).toHaveBeenCalledTimes(0);
    });

    it("[TRV-47] [CA-TRV-15] fails on a fallback to polling with Telegram's refusal, and rewrites the wake plan after it", async () => {
      const deletion = vi.spyOn(fakeTelegram(), 'deleteWebhook');
      const written = vi.spyOn(processFakeRuntimeCache(), 'set');
      fakeTelegram().refuseWebhooks('Bad Request: bad webhook: Failed to resolve host');

      expect(await problemsOf('notifications')).toStrictEqual([
        refusedWith('Bad Request: bad webhook: Failed to resolve host'),
      ]);
      expect(await inboundModes()).toStrictEqual([{ mode: 'polling' }]);
      const plans = written.mock.invocationCallOrder.filter(
        (_order, nth) => written.mock.calls[nth]?.[0] === 'wake:plan',
      );
      expect(plans).toHaveLength(1);
      expect(plans[0]).toBeGreaterThan(Number(deletion.mock.invocationCallOrder[0]));
    });

    it("[TRV-47] [CA-TRV-15] fails on a fallback to polling with the delivery error and its instant in the owner's zone", async () => {
      await setOwnerParam(db, 'display.timeZone', 'America/New_York');
      await failDelivery('Connection refused');

      expect(await problemsOf('notifications')).toStrictEqual([
        `${POLLING}Telegram could not deliver to the webhook on Wed 25 Nov 2026, 04:30 and said "Connection refused". Check that APP_BASE_URL is the public address of the app, then run the check again.`,
      ]);
    });

    it.each<readonly [TelegramError, string]>([
      [{ kind: 'unauthorized' }, TELEGRAM_TOKEN],
      [{ kind: 'unreachable' }, TELEGRAM_SILENT],
    ])('[TRV-47] says what to do when the registration fails with %o', async (error, problem) => {
      fakeTelegram().failNext('setWebhook', [error]);

      expect(await problemsOf('notifications')).toStrictEqual([problem]);
    });

    it("[TRV-47] says until when Telegram's quota is reached", async () => {
      fakeTelegram().failNext('getWebhookInfo', [{ kind: 'rate_limited', retryAfterMs: 90_000 }]);

      expect(await problemsOf('notifications')).toStrictEqual([
        'The quota of Telegram is reached until Wed 25 Nov 2026, 10:31: run the check again after that.',
      ]);
    });

    it('[TRV-47] calls no Lot 2 service while the lot is 1', async () => {
      await source('Courtside Daily', 'courtside');
      await inPollingMode();
      const { checkInstallation } = await load();
      const calls = [
        vi.spyOn(fakeLanguageModel(), 'providers'),
        vi.spyOn(fakePressFeeds(), 'readFeed'),
        vi.spyOn(fakeTelegram(), 'getWebhookInfo'),
        vi.spyOn(fakeTelegram(), 'getUpdates'),
        vi.spyOn(fakeTelegram(), 'setWebhook'),
      ];

      const { services } = await checkInstallation();

      expect(services).toStrictEqual(rows(LOT_1_SERVICES));
      expect(calls.map((spy) => spy.mock.calls.length)).toStrictEqual([0, 0, 0, 0, 0]);
    });
  });

  describe('without the fakes', () => {
    it.each([
      ['the account', { CLOUDFLARE_AI_API_TOKEN: TOKEN }],
      ['the token', { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }],
    ])(
      '[TRV-47] [CA-TRV-15] names the variables of a language model that lacks %s, and calls nothing',
      async (_missing, variables) => {
        const requests = recordRequests();
        const { lot2 } = await load({ ...NO_FAKES, ...variables, ...GROQ });

        expect(await lot2.checkLanguageModel(db, context())).toStrictEqual([MODEL_NOT_CONFIGURED]);
        expect(requests).toStrictEqual([]);
      },
    );

    it('[TRV-47] [TRV-64] quotes a primary model that the app does not know, without a secret it holds, and names its parameter', async () => {
      const requests = recordRequests();
      await setOwnerParam(db, 'languageModel.primaryModel', `@cf/${TOKEN}/unknown`);
      const { lot2 } = await load({ ...NO_FAKES, ...CLOUDFLARE });

      expect(await lot2.checkLanguageModel(db, context())).toStrictEqual([
        'The app does not know the model "@cf/[secret]/unknown": correct "Primary language model" in the parameters.',
      ]);
      expect(requests).toStrictEqual([]);
    });

    it('[TRV-47] asks Workers AI for the primary model and Groq for the fallback one, each by its own address', async () => {
      const requests = recordRequests();
      const { lot2 } = await load({ ...NO_FAKES, ...CLOUDFLARE, ...GROQ });

      expect(await lot2.checkLanguageModel(db, context())).toStrictEqual([
        WORKERS_AI_SILENT,
        GROQ_SILENT,
      ]);
      expect(new Set(requests)).toStrictEqual(
        new Set([
          `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/zai-org/glm-4.7-flash`,
          'https://api.groq.com/openai/v1/chat/completions',
        ]),
      );
    });

    it('[TRV-47] says that the news feeds cannot be read and that Telegram lacks its token while the configuration is refused', async () => {
      const { lot2 } = await load({ ...NO_FAKES, LOG_LEVEL: 'INFO' });

      expect([
        await lot2.checkNewsFeeds(db),
        await lot2.checkNotifications(db, context()),
      ]).toStrictEqual([
        [
          'Feeds cannot be read on this installation: correct its configuration, then run the check again.',
        ],
        [TELEGRAM_NOT_CONFIGURED],
      ]);
    });
  });

  describe("Groq's quota limits", () => {
    const WORKERS_AI_LIMITS = [
      'Quota limits per service — Workers AI, neurons a day',
      'Quota limits per service — Workers AI, requests a minute',
    ];
    const GROQ_LIMITS = [
      'Quota limits per service — Groq, requests a minute',
      'Quota limits per service — Groq, requests a day',
      'Quota limits per service — Groq, tokens a minute',
      'Quota limits per service — Groq, tokens a day',
    ];

    it.each([
      ['asks for them while the chain holds Groq', true, [...WORKERS_AI_LIMITS, ...GROQ_LIMITS]],
      ['leaves them out while it does not', false, WORKERS_AI_LIMITS],
    ])('[TRV-47] [CL-TRV-12] %s', async (_behavior, hasGroq, labels) => {
      fakeLanguageModel().setFallback(hasGroq);

      expect(await problemsOf('language_model')).toStrictEqual([
        `These limits have no value yet: ${labels.join('; ')}. Enter them in the parameters, with the values that the detection-model sheet gives.`,
      ]);
    });
  });
});
