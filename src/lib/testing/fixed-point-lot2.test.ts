import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase } from '@/lib/db';

import { readsAroundPasses } from './fixed-point';
import { LOT_2_WAITING } from './fixed-point-lot2';
import { LOT_1, NAMES, PASSES_TIMEOUT_MS, seed } from './fixed-point-test-support';

import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The passes run the tasks as the hermetic server does, with the fakes for every call that
// leaves the application.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});
vi.mock(import('@/lib/link-check'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, linkCheck: vi.fn(() => original.fakeLinkCheck()) };
});

/** A database of its own, closed with the test, which the backup of a pass reads through `getDirectDb()`. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

describe('the seeds of Lot 2 that wait', { timeout: PASSES_TIMEOUT_MS }, () => {
  it.each(LOT_2_WAITING)('%s waits: it maps a player whom a pass still changes', async (name) => {
    expect(NAMES).toContain(name);
    const db = await openDatabase();
    await seed(db, [name]);

    const { isMapped, before, after } = await readsAroundPasses(db, LOT_1);

    expect(isMapped).toBe(true);
    expect(after).not.toStrictEqual(before);
  });
});
