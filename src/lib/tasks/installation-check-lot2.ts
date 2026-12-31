// The Lot 2 checks of the installation check (TRV-47; module map §1.10): the language model,
// the news feeds and the Telegram webhook, each giving the sentences of its problems, none on
// success; and which of Groq's quota limits the check asks for (CL-TRV-12). None of their calls
// journals a failure, since the check answers the owner at once (CL-TRV-31).
import 'server-only';

import { checkFeeds } from '@/lib/collection';
import { languageModel, providerNames } from '@/lib/language-model';
import { checkLinkNow, registerWebhook, webhookStatus } from '@/lib/notifications';
import { getParam, getParams } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { telegram } from '@/lib/telegram';

import {
  feedSentence,
  modelAccessSentence,
  pollingSentence,
  providerQuotaSentence,
  providerSentence,
  telegramSentence,
} from './installation-check-sentences';

import type { Database } from '@/lib/db';
import type {
  CallContext,
  ClassificationRequest,
  LanguageModelProvider,
  ModelChoice,
} from '@/lib/language-model';
import type { ParamReader, RegistryRow } from '@/lib/params';

type Problems = readonly string[];

const GROQ_LIMITS_PREFIX = 'quotas.groq.';

// The one request that the check sends to each provider: made up, the same every time, and
// holding nothing of the owner, of a player, of a type sheet or of a real article (TRV-16).
const PROBE_REQUEST: ClassificationRequest = {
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

/** The models of the chain that the parameters in force name. */
const modelsOf = (params: ParamReader): ModelChoice => ({
  primaryModel: params.get('languageModel.primaryModel'),
  fallbackModel: params.get('languageModel.fallbackModel'),
});

/** What the made-up request to `provider`, sent within its quota, says is wrong, or null. */
async function probeProvider(
  db: Database,
  provider: LanguageModelProvider,
  { context, timeZone }: Readonly<{ context: CallContext; timeZone: string }>,
): Promise<string | null> {
  const { name } = provider;
  const guarded = await withQuota(
    db,
    { service: name, estimate: { requests: 1 }, priority: true },
    async () => provider.complete(context, PROBE_REQUEST),
  );
  if (!guarded.ok) {
    return providerQuotaSentence(name, guarded.error.availableAt, timeZone);
  }
  return guarded.value.ok ? null : providerSentence(name, guarded.value.error);
}

/**
 * The language model in the installation check (TRV-47, CA-TRV-15, DET-08): a missing
 * configuration or a primary model that the app does not know; otherwise one made-up request to
 * each provider of the chain, at the same time and within its quota, since only a call proves a
 * key. Any answer, even an unusable one, proves that the provider accepted it.
 */
export async function checkLanguageModel(db: Database, context: CallContext): Promise<Problems> {
  const params = await getParams(db);
  const access = languageModel(modelsOf(params));
  if (!access.ok) {
    return [modelAccessSentence(access.error)];
  }
  const timeZone = params.get('display.timeZone');
  const found = await Promise.all(
    access.model.providers.map(async (provider) =>
      probeProvider(db, provider, { context, timeZone }),
    ),
  );
  return found.filter((problem) => problem !== null);
}

/**
 * The news feeds in the installation check (TRV-47): each active press source read once by
 * `checkFeeds`, with one problem per source that failed, by its outlet, the same text written
 * once. No active source is no problem.
 */
export async function checkNewsFeeds(db: Database): Promise<Problems> {
  const { overall, sources } = await checkFeeds(db);
  if (overall.status === 'not_configured') {
    return [overall.sentence];
  }
  const failed = sources.filter(({ outcome }) => !outcome.ok);
  return [...new Set(failed.map((line) => feedSentence(line.outletName, line.sentence)))];
}

/**
 * The Telegram webhook in the installation check (TRV-47, TEL-31, CL-TEL-35), which it registers.
 * In polling mode it first reads the updates that wait, once, since a registration drops them and
 * a tap on Start with them. A registration that falls back to polling is a problem that says why.
 */
export async function checkNotifications(db: Database, context: CallContext): Promise<Problems> {
  const timeZone = await getParam(db, 'display.timeZone');
  const access = telegram();
  if (!access.ok) {
    return [telegramSentence(access.error, timeZone)];
  }
  const { mode } = await webhookStatus(db, access, context);
  if (mode === 'polling') {
    await checkLinkNow(db, { bot: access.bot, ctx: context });
  }
  const registered = await registerWebhook(db, access, context);
  if (!registered.ok) {
    return [telegramSentence(registered.error, timeZone)];
  }
  return registered.value.mode === 'webhook'
    ? []
    : [pollingSentence(registered.value.cause, timeZone)];
}

/**
 * The limits of `unset` that the installation check asks for (CL-TRV-12, DET-08): all of them,
 * but Groq's only while the model chain holds Groq, since an installation without its key never
 * calls it. Reads nothing when `unset` holds none of Groq's, as in Lot 1, and calls no provider.
 */
export async function limitsInUse(
  db: Database,
  unset: readonly RegistryRow[],
): Promise<readonly RegistryRow[]> {
  const others = unset.filter(({ key }) => !key.startsWith(GROQ_LIMITS_PREFIX));
  if (others.length === unset.length) {
    return unset;
  }
  const names = providerNames(modelsOf(await getParams(db)));
  return names.ok && names.value.includes('groq') ? unset : others;
}
