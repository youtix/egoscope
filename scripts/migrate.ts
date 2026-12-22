/**
 * The deploy step (TRV-76), which the production build runs before `next build`
 * (the `vercel-build` script): it backs the database up as it stands before a
 * migration changes its structure (TRV-55, CL-TRV-19), then applies the pending
 * migrations of drizzle/ through the direct connection, DATABASE_URL_UNPOOLED, so
 * that nobody ever touches the database by hand. Only a production deployment
 * migrates: a preview carries no database variables and never touches the database.
 * A failure exits non-zero, which fails the build, so the previous deployment keeps
 * serving. Then it seeds the reference data (TAX-15), idempotently, through the same
 * connection. Run with `bun run db:migrate`.
 */
import { backupStorage } from '@/lib/backup-storage';
import { beforeMigration } from '@/lib/backups';
import { getDirectDb, migrateDatabase } from '@/lib/db';
import { readServerEnv } from '@/lib/env';

import { seedReferenceData } from './seed-reference-data';

import type {
  BackupFailureCause,
  BeforeMigrationDone,
  BeforeMigrationFailure,
  IncidentWrite,
  Registration,
} from '@/lib/backups';
import type { MigrationError } from '@/lib/db';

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
function explain(error: MigrationError): string {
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
function failureOf(failure: BeforeMigrationFailure): string {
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

/** Says in the build log how the structure was brought up to date. */
function report(done: BeforeMigrationDone): void {
  if (done.backup === 'stored') {
    console.info(`✔ db:migrate: the database was backed up as ${done.name} before the migrations.`);
    const line = registrationOf(done.name, done.registration);
    if (done.registration.written) {
      console.info(line);
    } else {
      console.error(line);
    }
    return;
  }
  const why =
    done.why === 'up_to_date'
      ? 'no migration was pending'
      : 'a first installation holds no data to back up';
  console.info(`db:migrate: no backup before the migrations, since ${why}.`);
}

/** The seeding of the reference data (TAX-15), after the migrations. */
async function seed(): Promise<number> {
  const seeded = await seedReferenceData();
  if (!seeded.ok) {
    console.error(`✖ db:migrate: the reference data could not be seeded: ${seeded.reason}.`);
    return 1;
  }
  console.info('✔ db:migrate: the reference data is in place.');
  return 0;
}

/** The backup before the migrations, the migrations, then the seeding, through the direct connection. */
async function migrated(): Promise<number> {
  const direct = await getDirectDb();
  if (!direct.ok) {
    console.error(`✖ db:migrate: ${explain(direct.error)}`);
    return 1;
  }
  const outcome = await beforeMigration(direct.db, {
    storage: backupStorage(),
    migrate: migrateDatabase,
  });
  if (!outcome.ok) {
    console.error(`✖ db:migrate: ${failureOf(outcome.error)}`);
    return 1;
  }
  report(outcome.value);
  console.info('✔ db:migrate: the database structure is up to date.');
  return seed();
}

async function main(): Promise<number> {
  // Read before the environment is validated: a preview's environment lacks the
  // database variables by design, and its build must pass all the same.
  if (process.env['VERCEL_ENV'] !== 'production') {
    console.info('db:migrate: not a production deployment, so the database is left untouched.');
    return 0;
  }
  const env = readServerEnv();
  if (!env.ok) {
    console.error(
      `✖ db:migrate: the server environment is invalid: ${env.error.variables.join(', ')}.`,
    );
    return 1;
  }
  return migrated();
}

process.exitCode = await main();
