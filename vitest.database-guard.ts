// Keeps every test off the process database: the one that `getDb()` and `getDirectDb()`
// of `@/lib/db` open without a URL, and keep on globalThis for the life of the process.
// Opening it costs seconds of a test's time, and a test that reaches a database it did
// not create depends on what the other tests of its process left there. When the tests
// of a file are done, this setup file fails the file if that registry holds a database.
// A test stubs the registry with `vi.stubGlobal`, and Vitest undoes the stubs of
// `unstubGlobals: true` before each test, not after it: the stub of the last test is
// undone first, so that only the process's own registry is judged. Every Vitest project
// loads it after the network guard (vitest.config.ts).
import { afterAll, vi } from 'vitest';

/** The key under which `@/lib/db` keeps the databases it opened, on globalThis. */
export const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');

/** The failure of a file whose tests left a database in the registry, or nothing. */
export function openDatabaseRefusal(): Error | undefined {
  const opened: unknown = Reflect.get(globalThis, OPENED_DATABASES);
  return opened instanceof Map && opened.size > 0
    ? new Error(
        'This test file left the process database open (vitest.database-guard.ts): a test takes its database from createTestDatabase() of @/lib/db, or mocks the dependency that would open one.',
      )
    : undefined;
}

/** Undoes the stubs of the last test, then fails the file if the process registry holds a database. */
export function checkProcessDatabase(): void {
  vi.unstubAllGlobals();
  const refused = openDatabaseRefusal();
  if (refused !== undefined) {
    throw refused;
  }
}

afterAll(checkProcessDatabase);
