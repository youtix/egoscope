import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { withQuota } from './guard';
import { periodUse } from './period-use';

import type { OutcomeOf } from './readers';
import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// Tuesday 24 November 2026, 23:00 UTC, an hour before the next UTC day.
const START = toEpochMs(Date.UTC(2026, 10, 24, 23));
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 25));
// What one file read of the source received: 2.5 MB, 1 MB being 1,000,000 bytes (CL-TRV-28).
const FILE_BYTES = 2_500_000;

/** A file read of the statistics source that received `FILE_BYTES`. */
const fileRead: OutcomeOf['statsSource'] = {
  ok: true,
  value: null,
  call: { httpRequests: 1, bytesReceived: FILE_BYTES, fileRequests: 1 },
};

describe('periodUse', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    clock = fixedClock(START);
    onTestFinished(installFakeClock(clock));
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const read = async () =>
    withQuota(
      db,
      { service: 'statsSource', estimate: { requests: 1 }, priority: false },
      async () => {
        await Promise.resolve();
        return fileRead;
      },
    );

  it('[TRV-03] [CL-TRV-12] gives the use counted in the current UTC day of each limit, in the unit of its value, and none of the day before', async () => {
    await expect(periodUse(db, 'statsSource')).resolves.toStrictEqual([
      { key: 'quotas.statsSource.requestsPerDay', used: 0 },
      { key: 'quotas.statsSource.megabytesPerDay', used: 0 },
    ]);
    await read();
    await read();
    await read();

    await expect(periodUse(db, 'statsSource')).resolves.toStrictEqual([
      { key: 'quotas.statsSource.requestsPerDay', used: 3 },
      { key: 'quotas.statsSource.megabytesPerDay', used: 7.5 },
    ]);
    clock.advance(NEXT_UTC_DAY - START);
    await read();
    await expect(periodUse(db, 'statsSource')).resolves.toStrictEqual([
      { key: 'quotas.statsSource.requestsPerDay', used: 1 },
      { key: 'quotas.statsSource.megabytesPerDay', used: 2.5 },
    ]);
  });
});
