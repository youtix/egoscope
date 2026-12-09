import 'server-only';

import { adapterFor, readServerEnv } from '@/lib/env';
import { err, ok } from '@/lib/result';

import { createChain } from './chain';
import { createFakeLanguageModel } from './fake';
import { groqProviders } from './groq';
import { createWorkersAiProvider } from './workers-ai';

import type { FakeLanguageModel } from './fake';
import type { LanguageModel, ProviderName } from './types';
import type { Result } from '@/lib/result';

/**
 * The models that the chain calls, the values of the parameters `languageModel.primaryModel`
 * (Workers AI) and `languageModel.fallbackModel` (Groq), which the caller reads.
 */
export type ModelChoice = Readonly<{ primaryModel: string; fallbackModel: string }>;

/**
 * Why this deployment has no language model: its configuration lacks the primary
 * provider, or that provider does not know the model it was given, which the error quotes
 * as the owner entered it with the provider whose parameter names it.
 */
export type LanguageModelAccessError =
  | Readonly<{ kind: 'not_configured' }>
  | Readonly<{ kind: 'unknown_model'; provider: ProviderName; model: string }>;

/** The language model that this deployment uses, or why it has none. */
export type LanguageModelAccess =
  | Readonly<{ ok: true; model: LanguageModel }>
  | Readonly<{ ok: false; error: LanguageModelAccessError }>;

const NOT_CONFIGURED: LanguageModelAccess = { ok: false, error: { kind: 'not_configured' } };

// An address parser resolves these two account IDs as steps of the path, so that the token
// would go to another path of the same host; `encodeURIComponent` leaves dots alone.
const DOT_SEGMENTS: ReadonlySet<string> = new Set(['.', '..']);

// The fake of the whole process lives on globalThis under a registered symbol, so that
// every copy of this module (a bundle layer of the server, a reload of `next dev`)
// serves the same scripts.
const SHARED_FAKE = Symbol.for('egoscope.language-model.fake');

const isFake = (value: unknown): value is FakeLanguageModel =>
  typeof value === 'object' && value !== null && 'setFallback' in value;

/**
 * The fake chain that the whole process shares, created at its first use, which the
 * accessor serves under EGOSCOPE_FAKES and the hermetic end-to-end controls script
 * (module map §5, TRV-16).
 */
export function fakeLanguageModel(): FakeLanguageModel {
  const existing: unknown = Reflect.get(globalThis, SHARED_FAKE);
  if (isFake(existing)) {
    return existing;
  }
  const fake = createFakeLanguageModel();
  Reflect.set(globalThis, SHARED_FAKE, fake);
  return fake;
}

/**
 * The language model of this server, which `env.adapterFor` chooses (module map §5):
 * under EGOSCOPE_FAKES, the chain of the process's fake providers, which keep their own
 * model names, the fallback only while configured. Otherwise Workers AI with
 * `models.primaryModel`, followed by Groq with `models.fallbackModel` only when
 * GROQ_API_KEY is set (DET-08). Without CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_AI_API_TOKEN,
 * or on an invalid configuration, it is "not configured", and a primary model that the
 * adapter does not know is `unknown_model`, even with a Groq key: nothing is called
 * then. An account ID that is exactly `.` or `..` is "not configured" too, since an address
 * would read it as a step of the path and send the token elsewhere on the same host (TRV-64).
 * Each request carries only the public data of the classification request
 * (TRV-16), and no secret reaches the access value or a log line (TRV-64).
 */
export function languageModel(models: ModelChoice): LanguageModelAccess {
  if (adapterFor('language-model') === 'fake') {
    return { ok: true, model: createChain(fakeLanguageModel().providers()) };
  }
  const env = readServerEnv();
  if (!env.ok) {
    return NOT_CONFIGURED;
  }
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_AI_API_TOKEN: token } = env.env;
  if (accountId === undefined || token === undefined || DOT_SEGMENTS.has(accountId)) {
    return NOT_CONFIGURED;
  }
  const primary = createWorkersAiProvider({ accountId, token, model: models.primaryModel, fetch });
  if (!primary.ok) {
    const { model } = primary.error;
    return { ok: false, error: { kind: 'unknown_model', provider: 'workersAi', model } };
  }
  const fallback = groqProviders({
    apiKey: env.env.GROQ_API_KEY,
    model: models.fallbackModel,
    fetch,
  });
  return { ok: true, model: createChain([primary.value, ...fallback]) };
}

/**
 * The names of the providers of the chain that `languageModel(models)` serves, in the
 * chain's order, or the error that it gives: from the same configuration and by the same
 * code, so that the two never disagree, and without a call to any provider (DET-08). The
 * result holds names and errors only, never a model, an account, a token or a key (TRV-64).
 */
export function providerNames(
  models: ModelChoice,
): Result<readonly ProviderName[], LanguageModelAccessError> {
  const access = languageModel(models);
  return access.ok ? ok(access.model.providers.map(({ name }) => name)) : err(access.error);
}
