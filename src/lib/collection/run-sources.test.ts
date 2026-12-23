import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, pressSources } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertDeactivation, insertPressSource } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { runSources } from './run-sources';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const DAY_MS = 86_400_000;
const RIDGEWAY = {
  outletName: 'Ridgeway Matin',
  feedUrl: 'https://ridgeway.example.test/feed.xml',
  language: 'fr' as const,
  outletTimeZone: 'America/New_York',
};
const BAYSIDE = {
  outletName: 'Bayside Hoops Wire',
  feedUrl: 'https://bayside.example.test/feed.xml',
  language: 'en' as const,
  outletTimeZone: null,
};

describe('the sources that a collection run reads', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[COL-13] gives the active sources in the order they were added, each with its outlet, address, language and zone', async () => {
    const oldUrl = 'https://ridgeway.example.test/old-feed.xml';
    const first = await insertPressSource(db, { overrides: { ...RIDGEWAY, feedUrl: oldUrl } });
    const second = await insertPressSource(db, { overrides: BAYSIDE });
    await insertPressSource(db, { overrides: { activationStatus: 'deactivated' } });
    const withdrawn = { activationStatus: 'withdrawn' as const, withdrawnAt: new Date(AT) };
    await insertPressSource(db, { overrides: withdrawn });
    // The owner changes the first one's address, which writes its row after the others'.
    const { feedUrl } = RIDGEWAY;
    await db.update(pressSources).set({ feedUrl }).where(eq(pressSources.id, first.id));
    expect(await runSources(db, AT)).toStrictEqual([
      { id: first.id, ...RIDGEWAY },
      { id: second.id, ...BAYSIDE },
    ]);
  });

  it('[COL-09] [COL-15] gives the sources active at the run’s start, one reactivated at that instant included, never one added or reactivated after it', async () => {
    const period = { deactivatedAt: new Date(AT - DAY_MS), reactivatedAt: new Date(AT) };
    const atStart = await insertPressSource(db);
    await insertDeactivation(db, { pressSourceId: atStart.id, overrides: period });
    const later = await insertPressSource(db);
    const afterStart = { ...period, reactivatedAt: new Date(AT + 1) };
    await insertDeactivation(db, { pressSourceId: later.id, overrides: afterStart });
    await insertPressSource(db, { overrides: { publicSportsPressAttestedAt: new Date(AT + 1) } });
    const sources = await runSources(db, AT);
    expect(sources.map(({ id }) => id)).toStrictEqual([atStart.id]);
  });
});
