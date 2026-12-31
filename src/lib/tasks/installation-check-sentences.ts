// What the owner reads of each failure that the services give to the installation check: its
// probable cause and what to do (TRV-47). Each switch is exhaustive, so that a new failure
// does not compile without its sentence.
import { redact } from '@/lib/env';
import { formatInstant } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { StorageCheckFailure } from '@/lib/backups';
import type { PingError } from '@/lib/db';
import type { HostCheckError } from '@/lib/env';
import type {
  LanguageModelAccessError,
  LanguageModelError,
  ProviderName,
} from '@/lib/language-model';
import type { PollingCause, WebhookUnavailable } from '@/lib/notifications';
import type { StatsSourceError } from '@/lib/stats-source';
import type { TelegramError } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

/** How the owner reads a provider of the model chain: its name, and the variables that hold its key. */
const PROVIDERS: Readonly<Record<ProviderName, Readonly<{ name: string; variables: string }>>> = {
  workersAi: {
    name: sentence('crossCutting.quotaServiceWorkersAi'),
    variables: 'CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_API_TOKEN',
  },
  groq: { name: sentence('crossCutting.quotaServiceGroq'), variables: 'GROQ_API_KEY' },
};
const TELEGRAM = sentence('crossCutting.quotaServiceTelegram');

type MessageError = Extract<
  TelegramError,
  Readonly<{ kind: 'blocked' | 'chat_not_found' | 'too_long' | 'delete_refused' }>
>;
const MESSAGE_ERRORS: ReadonlySet<TelegramError['kind']> = new Set<MessageError['kind']>([
  'blocked',
  'chat_not_found',
  'too_long',
  'delete_refused',
]);

/** The sentence of a database that does not answer (TRV-47). */
export function databaseSentence(error: PingError): string {
  switch (error.kind) {
    case 'database-not-configured': {
      return sentence('crossCutting.installationCheckDatabaseNotConfigured');
    }
    case 'database-unreachable': {
      return sentence('crossCutting.installationCheckDatabaseUnreachable');
    }
  }
}

/** The sentence of a host or a configuration that lacks variables, by their names and never a value (TRV-47, TRV-64). */
export function hostSentence(error: HostCheckError): string {
  const variables = error.variables.join(', ');
  switch (error.kind) {
    case 'missing-host-variables': {
      return sentence('crossCutting.installationCheckHostVariables', { variables });
    }
    case 'invalid-server-env': {
      return sentence('crossCutting.installationCheckConfiguration', { variables });
    }
  }
}

/** The sentence of a stats source that fails: a quota reached is never an outage (TRV-47). */
export function statsSourceSentence(error: StatsSourceError): string {
  switch (error.kind) {
    case 'unavailable':
    case 'aborted': {
      return sentence('crossCutting.installationCheckStatsSourceSilent');
    }
    case 'rate_limited': {
      return sentence('crossCutting.installationCheckStatsSourceQuota');
    }
    case 'not_published':
    case 'not_found':
    case 'schema_changed':
    case 'unauthorized': {
      return sentence('crossCutting.installationCheckStatsSourceUnreadable');
    }
  }
}

/** The sentence of the step of the backup storage's round trip that failed (TRV-47, CL-TRV-04). */
export function storageSentence({ cause, step }: StorageCheckFailure): string {
  switch (cause) {
    case 'missing_key': {
      return sentence('crossCutting.installationCheckBackupKey');
    }
    case 'missing_token': {
      return sentence('crossCutting.installationCheckBackupToken');
    }
    case 'storage_unreachable': {
      return sentence('crossCutting.installationCheckStorageUnreachable');
    }
    case 'storage_not_private': {
      return sentence('crossCutting.installationCheckStorageNotPrivate');
    }
    case 'upload_failed': {
      return sentence('crossCutting.installationCheckStorageUpload');
    }
    case 'verification_failed': {
      return step === 'gone'
        ? sentence('crossCutting.installationCheckStorageNotDeleted')
        : sentence('crossCutting.installationCheckStorageNotReadBack');
    }
  }
}

/** The sentence of a quota of `service` reached, until `availableAt` in the owner's zone when it is known (TRV-47). */
function quotaSentence(service: string, availableAt: EpochMs | null, timeZone: string): string {
  return availableAt === null
    ? sentence('crossCutting.installationCheckQuotaReached', { service })
    : sentence('crossCutting.installationCheckQuotaReachedUntil', {
        service,
        date: formatInstant(availableAt, timeZone, 'short'),
      });
}

/** The sentence of a language model without its configuration, or whose model the app does not know (TRV-47, TRV-64). */
export function modelAccessSentence(error: LanguageModelAccessError): string {
  switch (error.kind) {
    case 'not_configured': {
      return sentence('crossCutting.installationCheckModelNotConfigured');
    }
    case 'unknown_model': {
      const model = redact(error.model);
      return error.provider === 'workersAi'
        ? sentence('crossCutting.installationCheckPrimaryModelUnknown', { model })
        : sentence('crossCutting.installationCheckFallbackModelUnknown', { model });
    }
  }
}

/** The sentence of a request to `provider` that the quota guard deferred (TRV-47, TRV-04). */
export function providerQuotaSentence(
  provider: ProviderName,
  availableAt: EpochMs | null,
  timeZone: string,
): string {
  return quotaSentence(PROVIDERS[provider].name, availableAt, timeZone);
}

/**
 * The sentence of a provider of the model chain that failed, or null for an unusable answer,
 * which proves that it accepted the key. The port gives a refused key and an outage as the same
 * error, so the sentence gives both causes and states neither (TRV-47, CA-TRV-15).
 */
export function providerSentence(provider: ProviderName, error: LanguageModelError): string | null {
  const { name, variables } = PROVIDERS[provider];
  switch (error.kind) {
    case 'schema_not_met':
    case 'malformed': {
      return null;
    }
    case 'quota_refused':
    case 'rate_limited': {
      return sentence('crossCutting.installationCheckQuotaReached', { service: name });
    }
    case 'unavailable':
    case 'timeout': {
      return sentence('crossCutting.installationCheckProviderSilent', {
        provider: name,
        variables,
      });
    }
  }
}

/** The sentence of a news feed that failed: its outlet, then what `problem` says of it (TRV-47, TRV-64). */
export function feedSentence(outletName: string, problem: string): string {
  return sentence('crossCutting.installationCheckFeedFailed', {
    outlet: redact(outletName),
    problem,
  });
}

/** Whether `error` is about a message or its chat, which no call of the check sends. */
const isMessageError = (error: TelegramError): error is MessageError =>
  MESSAGE_ERRORS.has(error.kind);

/** The sentence of a call to Telegram that failed: a refused token apart from the rest (TRV-47). */
function telegramErrorSentence(error: TelegramError): string {
  if (isMessageError(error)) {
    return sentence('crossCutting.installationCheckTelegramSilent');
  }
  switch (error.kind) {
    case 'unauthorized':
    case 'bot_deactivated': {
      return sentence('crossCutting.installationCheckTelegramToken');
    }
    case 'rate_limited': {
      return sentence('crossCutting.installationCheckQuotaReached', { service: TELEGRAM });
    }
    case 'unreachable':
    case 'timeout':
    case 'aborted':
    case 'webhook_conflict': {
      return sentence('crossCutting.installationCheckTelegramSilent');
    }
  }
}

/** The sentence of a Telegram that could not be asked: no bot, its quota, or a failed call (TRV-47). */
export function telegramSentence(error: WebhookUnavailable, timeZone: string): string {
  switch (error.kind) {
    case 'not_configured': {
      return sentence('crossCutting.installationCheckTelegramNotConfigured');
    }
    case 'deferred': {
      return quotaSentence(TELEGRAM, error.availableAt, timeZone);
    }
    case 'failed': {
      return telegramErrorSentence(error.error);
    }
  }
}

/**
 * The sentence of a webhook that cannot be used: messages still arrive by polling, why, and
 * what to correct, without any secret that Telegram's text may hold (TRV-47, TEL-31, TRV-64).
 */
export function pollingSentence(cause: PollingCause, timeZone: string): string {
  switch (cause.kind) {
    case 'variable_missing': {
      return sentence('crossCutting.installationCheckPollingVariable', {
        variable: cause.variable,
      });
    }
    case 'webhook_refused': {
      return sentence('crossCutting.installationCheckPollingRefused', {
        description: redact(cause.description),
      });
    }
    case 'delivery_error': {
      return sentence('crossCutting.installationCheckPollingDelivery', {
        date: formatInstant(cause.at, timeZone, 'short'),
        message: redact(cause.message),
      });
    }
  }
}
