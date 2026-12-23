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

import { doneLines, explain, failureOf } from './migrate-report';
import { seedReferenceData } from './seed-reference-data';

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
  for (const { stream, text } of doneLines(outcome.value)) {
    console[stream](text);
  }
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
