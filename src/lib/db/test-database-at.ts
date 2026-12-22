import 'server-only';

import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { migrationConfig } from './migrations';
import * as schema from './schema';

import type { Database } from './types';

/** A database of a test at an earlier structure, and the way to bring it up to date and to close it. */
export type TestDatabaseAt = Readonly<{
  db: Database;
  /** Applies every migration that it has not recorded yet, as the deploy step does (TRV-76). */
  migrate: () => Promise<void>;
  close: () => Promise<void>;
}>;

// The journal of drizzle-kit, which lists the migrations in the order they apply.
const JOURNAL_FILE = path.join('meta', '_journal.json');

const entrySchema = z.object({
  idx: z.number(),
  version: z.string(),
  when: z.number(),
  tag: z.string(),
  breakpoints: z.boolean(),
});
const journalSchema = z.object({
  version: z.string(),
  dialect: z.string(),
  entries: z.array(entrySchema),
});

/**
 * A folder of its own holding the first `count` migrations of the project, journal and SQL
 * files, as an earlier version shipped them; fewer migrations than `count` is a bug of the
 * test, which throws.
 */
async function firstMigrations(count: number): Promise<string> {
  const source = migrationConfig().migrationsFolder;
  const text = await readFile(path.join(source, JOURNAL_FILE), 'utf8');
  const journal = journalSchema.parse(JSON.parse(text));
  if (count > journal.entries.length) {
    throw new Error(
      `The journal holds ${String(journal.entries.length)} migrations, fewer than the ${String(count)} asked for.`,
    );
  }
  const entries = journal.entries.slice(0, count);
  const folder = await mkdtemp(path.join(tmpdir(), 'egoscope-migrations-'));
  await mkdir(path.join(folder, 'meta'));
  await writeFile(path.join(folder, JOURNAL_FILE), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) {
    await copyFile(path.join(source, `${tag}.sql`), path.join(folder, `${tag}.sql`));
  }
  return folder;
}

/**
 * A database of its own for a test, as a deployment of an earlier version left it (TRV-55,
 * TRV-76): a PGlite in memory, which the pool of `createTestDatabase()` never lends nor takes
 * back, where Drizzle's migrator applied the first `applied` migrations of the journal, and
 * none at all for a first installation, which has no `drizzle` schema yet. `migrate()` applies
 * the others as the deploy step does. It holds about 200 MB until `close()`: open one at a time.
 */
export async function createTestDatabaseAt(applied: number): Promise<TestDatabaseAt> {
  const folder = applied > 0 ? await firstMigrations(applied) : null;
  const [engine, driver, migrator] = await Promise.all([
    import('@electric-sql/pglite'),
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
  ]);
  const pglite = new engine.PGlite();
  const db = driver.drizzle({ client: pglite, schema });
  if (folder !== null) {
    try {
      await migrator.migrate(db, { migrationsFolder: folder });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  return {
    db,
    migrate: async () => migrator.migrate(db, migrationConfig()),
    close: async () => pglite.close(),
  };
}
