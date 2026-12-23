import 'server-only';

import { OPENED_DATABASES } from './database';

import type { OpenedDatabases } from './database';
import type { TestDatabase } from './test-database';

// The registries that this file wrote, which tells a served one from one of the process.
const served = new WeakSet<OpenedDatabases>();

const isOpenedDatabases = (value: unknown): value is OpenedDatabases => value instanceof Map;

// `createTestDatabase()` applied every migration: nothing is left to apply.
const migrate = async (): Promise<void> => {
  await Promise.resolve();
};

/** The registry as it stands, and the way to put it back exactly so. */
function keptRegistry(): Readonly<{ current: unknown; putBack: () => void }> {
  const hasRegistry = Reflect.has(globalThis, OPENED_DATABASES);
  const current: unknown = Reflect.get(globalThis, OPENED_DATABASES);
  return {
    current,
    putBack: () => {
      if (hasRegistry) {
        Reflect.set(globalThis, OPENED_DATABASES, current);
      } else {
        Reflect.deleteProperty(globalThis, OPENED_DATABASES);
      }
    },
  };
}

/**
 * Serves `database` as the process database for the life of a test (TRV-14): `getDb()`,
 * `getDirectDb()`, `transaction()` and `migrateDatabase()` all read it, so that a Server
 * Action, composed or not (module map, sections 1.5 and 1.7), runs in a real transaction of
 * the test's own database. It serves the entry of PGlite, which the unit suite reads since it
 * sets no database URL. It returns the function that puts the registry back as it was, which
 * the test hands to `onTestFinished`, right after `onTestFinished(database.close)`:
 * `onTestFinished(serveTestDatabase(database))`. It closes nothing. A second call while one
 * database is served throws.
 */
export function serveTestDatabase(database: TestDatabase): () => void {
  const { current, putBack } = keptRegistry();
  if (isOpenedDatabases(current) && served.has(current)) {
    throw new Error('A test serves one database: restore the first before serving another.');
  }
  const registry: OpenedDatabases = new Map([
    ['pglite', Promise.resolve({ db: database.db, migrate })],
  ]);
  served.add(registry);
  Reflect.set(globalThis, OPENED_DATABASES, registry);

  let isRestored = false;
  return () => {
    if (isRestored) {
      return;
    }
    isRestored = true;
    putBack();
  };
}
