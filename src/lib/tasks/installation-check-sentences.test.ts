import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import {
  databaseSentence,
  feedSentence,
  hostSentence,
  modelAccessSentence,
  pollingSentence,
  providerQuotaSentence,
  providerSentence,
  statsSourceSentence,
  storageSentence,
  telegramSentence,
} from './installation-check-sentences';

import type { BackupFailureCause, StorageCheckStep } from '@/lib/backups';
import type { LanguageModelError } from '@/lib/language-model';
import type { PollingCause, WebhookUnavailable } from '@/lib/notifications';
import type { StatsSourceError } from '@/lib/stats-source';

const SOURCE_SILENT = 'The stats source did not answer: run the check again later.';
const SOURCE_UNREADABLE =
  'The stats source could not be read: its address may have changed, so check it in the statistics-source sheet.';
const NOT_READ_BACK =
  'The test file did not come back as it was written: run the check again, then look at the backup repository if it fails again.';
const PARIS = 'Europe/Paris';
// Wednesday 25 November 2026, 10:30 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const GROQ_SILENT =
  'Groq gave no usable answer: it may be out of service, so run the check again later, or it may refuse the key, so check GROQ_API_KEY in the Vercel project settings.';
const GROQ_QUOTA = 'The quota of Groq is reached: run the check again after its reset.';
const TELEGRAM_TOKEN =
  "Telegram refuses the bot's token: create a new one with BotFather, set it as TELEGRAM_BOT_TOKEN in the Vercel project settings, then deploy again.";
const TELEGRAM_SILENT = 'Telegram gave no usable answer: run the check again later.';
const TELEGRAM_QUOTA = 'The quota of Telegram is reached: run the check again after its reset.';
const POLLING =
  'Messages to the bot still arrive, but more slowly, by a periodic check (polling): ';

describe('the sentences of the installation check', () => {
  it('[TRV-47] tells a database without an address from one that does not answer', () => {
    expect([
      databaseSentence({ kind: 'database-not-configured' }),
      databaseSentence({ kind: 'database-unreachable' }),
    ]).toStrictEqual([
      'The database address is missing or refused: correct the deployment variables, then deploy again.',
      'The database did not answer: run the check again in a minute, then look at the Neon console if it fails again.',
    ]);
  });

  it('[TRV-47] names the variables that the host does not give, and those that the configuration refuses', () => {
    expect([
      hostSentence({
        kind: 'missing-host-variables',
        variables: ['VERCEL_ENV', 'VERCEL_DEPLOYMENT_ID'],
      }),
      hostSentence({ kind: 'invalid-server-env', variables: ['APP_BASE_URL', 'CRON_SECRET'] }),
    ]).toStrictEqual([
      'The host does not give VERCEL_ENV, VERCEL_DEPLOYMENT_ID: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.',
      'These deployment variables are missing or refused: APP_BASE_URL, CRON_SECRET. Correct them in the Vercel project settings, then deploy again.',
    ]);
  });

  it.each<readonly [StatsSourceError, string]>([
    [{ kind: 'unavailable' }, SOURCE_SILENT],
    [{ kind: 'aborted' }, SOURCE_SILENT],
    [
      { kind: 'rate_limited', retryAfterMs: null },
      'The quota of the stats source is reached: run the check again after its reset.',
    ],
    [{ kind: 'not_published' }, SOURCE_UNREADABLE],
    [{ kind: 'not_found', players: [] }, SOURCE_UNREADABLE],
    [{ kind: 'schema_changed' }, SOURCE_UNREADABLE],
    [{ kind: 'unauthorized' }, SOURCE_UNREADABLE],
  ])('[TRV-47] says what to do when the stats source answers %o', (error, problem) => {
    expect(statsSourceSentence(error)).toBe(problem);
  });

  it.each<readonly [BackupFailureCause, StorageCheckStep, string]>([
    [
      'missing_key',
      'key',
      'The key of the backups is missing: set BACKUP_ENCRYPTION_KEY to the key of your existing backups, or to a new one if you have none, then deploy again.',
    ],
    [
      'missing_token',
      'container',
      'The token of the backup storage is missing, refused or expired: create a new one in GitHub for the backup repository alone, with read and write access to its contents, set it as BACKUP_GITHUB_TOKEN, check BACKUP_GITHUB_REPOSITORY, then deploy again.',
    ],
    [
      'storage_unreachable',
      'privacy',
      'The backup storage did not answer: run the check again later, then check that the backup repository still exists.',
    ],
    [
      'storage_not_private',
      'privacy',
      'The backup repository is not private, so no backup is written: make it private in GitHub.',
    ],
    [
      'upload_failed',
      'write',
      'The backup storage did not take the test file, or its quota is reached: run the check again later.',
    ],
    ['verification_failed', 'read', NOT_READ_BACK],
    ['verification_failed', 'decrypt', NOT_READ_BACK],
    [
      'verification_failed',
      'gone',
      'The test file is still there after its deletion: turn off immutable releases in the backup repository, then delete the file there.',
    ],
  ])(
    '[TRV-47] [CL-TRV-04] says what to do about the backup storage for %s at the step %s',
    (cause, step, problem) => {
      expect(storageSentence({ ok: false, cause, step })).toBe(problem);
    },
  );

  it('[TRV-47] names the variables or the parameter to correct for a language model that cannot be used', () => {
    const unknown = { kind: 'unknown_model', model: 'example/model-1' } as const;

    expect([
      modelAccessSentence({ kind: 'not_configured' }),
      modelAccessSentence({ ...unknown, provider: 'workersAi' }),
      modelAccessSentence({ ...unknown, provider: 'groq' }),
    ]).toStrictEqual([
      'The language model is not configured: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN in the Vercel project settings, then deploy again.',
      'The app does not know the model "example/model-1": correct "Primary language model" in the parameters.',
      'The app does not know the model "example/model-1": correct "Fallback language model" in the parameters.',
    ]);
  });

  it.each<readonly [LanguageModelError, string | null]>([
    [{ kind: 'schema_not_met' }, null],
    [{ kind: 'malformed' }, null],
    [{ kind: 'quota_refused', retryAfterMs: null }, GROQ_QUOTA],
    [{ kind: 'rate_limited', retryAfterMs: 1000 }, GROQ_QUOTA],
    [{ kind: 'unavailable' }, GROQ_SILENT],
    [{ kind: 'timeout' }, GROQ_SILENT],
  ])(
    '[TRV-47] [CA-TRV-15] gives both causes of a provider without an answer, and no problem for an unusable one: %o',
    (error, problem) => {
      expect(providerSentence('groq', error)).toBe(problem);
    },
  );

  it('[TRV-47] says until when the quota of a provider is reached, when it is known', () => {
    expect([
      providerQuotaSentence('workersAi', AT, PARIS),
      providerQuotaSentence('groq', null, PARIS),
    ]).toStrictEqual([
      'The quota of Workers AI is reached until Wed 25 Nov 2026, 10:30: run the check again after that.',
      GROQ_QUOTA,
    ]);
  });

  it('[TRV-47] puts the outlet of a news feed before its problem', () => {
    expect(feedSentence('Courtside Daily', 'The feed did not answer.')).toBe(
      'Courtside Daily: The feed did not answer.',
    );
  });

  it.each<readonly [WebhookUnavailable, string]>([
    [
      { kind: 'not_configured' },
      'Telegram is not configured: set TELEGRAM_BOT_TOKEN to the token that BotFather gives, in the Vercel project settings, then deploy again.',
    ],
    [
      { kind: 'deferred', availableAt: AT },
      'The quota of Telegram is reached until Wed 25 Nov 2026, 10:30: run the check again after that.',
    ],
    [{ kind: 'deferred', availableAt: null }, TELEGRAM_QUOTA],
    [{ kind: 'failed', error: { kind: 'rate_limited', retryAfterMs: 1000 } }, TELEGRAM_QUOTA],
    [{ kind: 'failed', error: { kind: 'unauthorized' } }, TELEGRAM_TOKEN],
    [{ kind: 'failed', error: { kind: 'bot_deactivated' } }, TELEGRAM_TOKEN],
    [{ kind: 'failed', error: { kind: 'unreachable' } }, TELEGRAM_SILENT],
    [{ kind: 'failed', error: { kind: 'timeout' } }, TELEGRAM_SILENT],
    [{ kind: 'failed', error: { kind: 'aborted' } }, TELEGRAM_SILENT],
    [{ kind: 'failed', error: { kind: 'webhook_conflict' } }, TELEGRAM_SILENT],
    [{ kind: 'failed', error: { kind: 'chat_not_found' } }, TELEGRAM_SILENT],
  ])('[TRV-47] says what to do when Telegram could not be asked: %o', (error, problem) => {
    expect(telegramSentence(error, PARIS)).toBe(problem);
  });

  it.each<readonly [PollingCause, string]>([
    [
      { kind: 'variable_missing', variable: 'APP_BASE_URL' },
      'the webhook needs APP_BASE_URL, which is missing. Set it in the Vercel project settings, deploy again, then run the check again.',
    ],
    [
      { kind: 'webhook_refused', description: 'Bad Request: bad webhook' },
      'Telegram refused the webhook and said "Bad Request: bad webhook". Correct APP_BASE_URL or TELEGRAM_WEBHOOK_SECRET in the Vercel project settings, deploy again, then run the check again.',
    ],
    [
      { kind: 'delivery_error', at: AT, message: 'Connection refused' },
      'Telegram could not deliver to the webhook on Wed 25 Nov 2026, 10:30 and said "Connection refused". Check that APP_BASE_URL is the public address of the app, then run the check again.',
    ],
  ])(
    '[TRV-47] [CA-TRV-15] says that messages still arrive by polling, why, and what to correct: %o',
    (cause, problem) => {
      expect(pollingSentence(cause, PARIS)).toBe(`${POLLING}${problem}`);
    },
  );
});
