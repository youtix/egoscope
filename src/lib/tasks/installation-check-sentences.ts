// What the owner reads of each failure that the services give to the installation check: its
// probable cause and what to do (TRV-47). Each switch is exhaustive, so that a new failure
// does not compile without its sentence.
import { sentence } from '@/lib/wording';

import type { StorageCheckFailure } from '@/lib/backups';
import type { PingError } from '@/lib/db';
import type { HostCheckError } from '@/lib/env';
import type { StatsSourceError } from '@/lib/stats-source';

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
