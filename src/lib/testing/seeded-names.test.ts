import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';

import { insertUnmappedPlayer } from './factories/players';
import { scenarios } from './scenarios';
import { applySeed, instanceScenarios } from './seed';
import { sharedNames } from './seeded-names';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { Database } from '@/lib/db';

// A key of this test's own: every per-caller scenario writes under it, in one database.
const KEY = '7c1e94b2a0';

/** A database of its own, closed with the test. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** Writes one followed player for each of `names`, in their order. */
async function follow(db: Database, names: readonly string[]): Promise<void> {
  for (const displayName of names) {
    await insertUnmappedPlayer(db, { displayName, status: 'paused' });
  }
}

describe('the names of the seeded players', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('gives the one name that two followed players bear, and not the name of a third', async () => {
    const db = await openDatabase();
    await follow(db, ['Odalys Penhallow', 'Bram Ostrander', 'Odalys Penhallow']);

    await expect(sharedNames(db)).resolves.toStrictEqual(['Odalys Penhallow']);
  });

  it('gives no name while every followed player bears one of his own', async () => {
    const db = await openDatabase();
    await follow(db, ['Odalys Penhallow', 'Bram Ostrander']);

    await expect(sharedNames(db)).resolves.toStrictEqual([]);
  });

  it('gives each shared name once, in alphabetical order, however many bear it', async () => {
    const db = await openDatabase();
    await follow(db, [
      'Odalys Penhallow',
      'Bram Ostrander',
      'Odalys Penhallow',
      'Bram Ostrander',
      'Odalys Penhallow',
    ]);

    await expect(sharedNames(db)).resolves.toStrictEqual(['Bram Ostrander', 'Odalys Penhallow']);
  });

  it('leaves no name shared after one seed of every name of both registries under one key', async () => {
    const db = await openDatabase();
    const names = [...scenarios.keys(), ...instanceScenarios.keys()];

    const seeded = await applySeed(db, { scenarios: names, instance: KEY });

    expect(seeded).toMatchObject({ ok: true, value: { applied: names } });
    await expect(sharedNames(db)).resolves.toStrictEqual([]);
  });
});
