/**
 * What the deploy step (scripts/migrate.ts) says in the build log of the backup before the
 * migrations and of the migrations themselves (TRV-55, TRV-76, CL-TRV-04, CL-TRV-19): closed
 * causes, error codes, tables and columns, never a key, a token or a connection (TRV-64).
 */
import type {
  BackupFailureCause,
  BeforeMigrationDone,
  BeforeMigrationFailure,
  IncidentWrite,
  Registration,
} from '@/lib/backups';
import type { MigrationError } from '@/lib/db';

/** A line of the build log, and the stream it goes to. */
type BuildLogLine = Readonly<{ stream: 'info' | 'error'; text: string }>;

// What the build log says after a failure that leaves the structure as it was.
const UNCHANGED = 'The structure is unchanged, and the previous version keeps serving.';

/**
 * A cause of a failed backup in words, with what to do about it (CL-TRV-04): every update
 * that changes the structure stops at a missing key or token until the variables are set.
 */
function causeInWords(cause: BackupFailureCause): string {
  switch (cause) {
    case 'missing_key': {
      return 'the backup key is missing: set BACKUP_ENCRYPTION_KEY, then deploy again. Every update that changes the structure stops here until it is set.';
    }
    case 'missing_token': {
      return 'the backup storage is not configured or refused its token: set BACKUP_GITHUB_REPOSITORY and BACKUP_GITHUB_TOKEN, then deploy again. Every update that changes the structure stops here until they are set.';
    }
    case 'storage_unreachable': {
      return 'the backup storage could not be reached: deploy again once it answers.';
    }
    case 'storage_not_private': {
      return 'the backup repository is not private: make it private, then deploy again.';
    }
    case 'upload_failed': {
      return 'the backup could not be uploaded: deploy again.';
    }
    case 'verification_failed': {
      return 'the stored backup could not be verified: deploy again.';
    }
  }
}

/** What to do about a failed migration, said in the build log. */
export function explain(error: MigrationError): string {
  switch (error.kind) {
    case 'database-not-configured': {
      // A production deployment without both strings stops at the validation of the
      // environment first ("the server environment is invalid"), so this is a bug.
      return 'the database layer found no connection string although the environment was valid, which is a bug: report it.';
    }
    case 'migration-failed': {
      return `the migrations could not be applied, and the structure is unchanged: ${error.reason}`;
    }
  }
}

/** What became of the incident of a failed backup, said in the build log. */
function incidentOf(incident: IncidentWrite): string {
  switch (incident.state) {
    case 'opened': {
      return 'The incident "backup failed" is open.';
    }
    case 'already_open': {
      return 'The incident "backup failed" was already open.';
    }
    case 'not_written': {
      return `The incident "backup failed" could not be written: ${incident.reason}.`;
    }
  }
}

/** A failure of the step before the migrations, said in the build log, with what to do. */
export function failureOf(failure: BeforeMigrationFailure): string {
  switch (failure.kind) {
    case 'database_unreadable': {
      return `the database could not be read for the backup before the migrations: ${failure.reason}. ${UNCHANGED}`;
    }
    case 'unclassified_table': {
      return `the database holds the table ${failure.table}, which the schema does not declare: add its name to src/lib/backups/former-tables.ts, as archived or outside the archive. ${UNCHANGED}`;
    }
    case 'unmapped_column': {
      return `the column ${failure.table}.${failure.column} has a type that the backup cannot write: give the archive a builder for it. ${UNCHANGED}`;
    }
    case 'backup_failed': {
      return `the backup before the migrations failed, so nothing was migrated: ${causeInWords(failure.cause)} ${UNCHANGED} ${incidentOf(failure.incident)}`;
    }
    case 'migration_failed': {
      const backup = failure.backup === null ? '' : ` The backup ${failure.backup} stays stored.`;
      return `${explain(failure.error)}${backup}`;
    }
  }
}

/** What became of the backup once the structure is up to date, said in the build log. */
function registrationOf(name: string, registration: Registration): string {
  if (!registration.written) {
    return `✖ db:migrate: the backup ${name} is stored, but its ${registration.step} could not be written: ${registration.reason}. The next rotation registers it.`;
  }
  const doubt = registration.inDoubt ? ', and the register is in doubt' : '';
  return `✔ db:migrate: the backup ${name} is in the register and rotated${doubt}.`;
}

/**
 * The lines of the build log that say how the structure was brought up to date, each with
 * the stream it goes to: a registration that could not be written goes to the errors, and
 * changes nothing else, since the migration has succeeded.
 */
export function doneLines(done: BeforeMigrationDone): readonly BuildLogLine[] {
  if (done.backup === 'stored') {
    return [
      {
        stream: 'info',
        text: `✔ db:migrate: the database was backed up as ${done.name} before the migrations.`,
      },
      {
        stream: done.registration.written ? 'info' : 'error',
        text: registrationOf(done.name, done.registration),
      },
    ];
  }
  const why =
    done.why === 'up_to_date'
      ? 'no migration was pending'
      : 'a first installation holds no data to back up';
  return [{ stream: 'info', text: `db:migrate: no backup before the migrations, since ${why}.` }];
}
