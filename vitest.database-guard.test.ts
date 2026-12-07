// Proves that the database guard, which vitest.config.ts loads in both projects after the
// network guard, fails a file that leaves the process database open, passes one that
// leaves none, judges only the process's own registry once the stubs of a test are undone,
// and watches the key under which `@/lib/db` really keeps its databases.
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { getDb } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import config from './vitest.config';
import {
  checkProcessDatabase,
  openDatabaseRefusal,
  OPENED_DATABASES,
} from './vitest.database-guard';

const LEFT_OPEN =
  'This test file left the process database open (vitest.database-guard.ts): a test takes its database from createTestDatabase() of @/lib/db, or mocks the dependency that would open one.';

/** A database as the registry of `@/lib/db` holds it: a promise of what can close it. */
type Opened = Promise<Readonly<{ close: () => Promise<void> }>>;

/** A registry that holds one database, which needs no closing. */
const holdingOne = (): Map<string, Opened> =>
  new Map([['pglite', Promise.resolve({ close: vi.fn<() => Promise<void>>() })]]);

/** Sets the process's own registry, as `@/lib/db` does, for this test only. */
function setProcessRegistry(registry: Map<string, Opened>): void {
  Reflect.set(globalThis, OPENED_DATABASES, registry);
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, OPENED_DATABASES);
  });
}

describe('the database guard of the tests', () => {
  it('loads in both projects, right after the network guard', () => {
    const setupFiles = config.test?.projects?.map((project) =>
      typeof project === 'object' && 'test' in project ? project.test.setupFiles : undefined,
    );

    expect(
      setupFiles?.map((files) => (Array.isArray(files) ? files.slice(1, 3) : files)),
    ).toStrictEqual([
      ['./vitest.network-guard.ts', './vitest.database-guard.ts'],
      ['./vitest.network-guard.ts', './vitest.database-guard.ts'],
    ]);
  });

  it('passes a file after which the process has no registry', () => {
    vi.stubGlobal(OPENED_DATABASES, undefined);

    expect(openDatabaseRefusal()).toBeUndefined();
  });

  it('passes a file after which the registry is empty', () => {
    vi.stubGlobal(OPENED_DATABASES, new Map());

    expect(openDatabaseRefusal()).toBeUndefined();
  });

  it('fails a file after which the registry holds a database, and says how to keep off it', () => {
    vi.stubGlobal(OPENED_DATABASES, holdingOne());

    expect(openDatabaseRefusal()?.message).toBe(LEFT_OPEN);
  });

  it('fails a file that left a database in the process registry itself', () => {
    setProcessRegistry(holdingOne());

    expect(() => {
      checkProcessDatabase();
    }).toThrow(new Error(LEFT_OPEN));
  });

  it('passes a file that left an empty process registry', () => {
    setProcessRegistry(new Map());

    expect(() => {
      checkProcessDatabase();
    }).not.toThrow();
  });

  it('does not judge a registry that a test stubbed, once the stubs are undone', () => {
    vi.stubGlobal(OPENED_DATABASES, holdingOne());

    checkProcessDatabase();

    expect(Reflect.get(globalThis, OPENED_DATABASES)).toBeUndefined();
  });

  it(
    'watches the key under which getDb() keeps the process database',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const registry = new Map<string, Opened>();
      vi.stubGlobal(OPENED_DATABASES, registry);
      onTestFinished(async () => {
        const opened = await registry.get('pglite');
        await opened?.close();
      });

      const result = await getDb();

      expect({ ok: result.ok, size: registry.size, pglite: registry.has('pglite') }).toStrictEqual({
        ok: true,
        size: 1,
        pglite: true,
      });
      expect(openDatabaseRefusal()?.message).toBe(LEFT_OPEN);
    },
  );
});
