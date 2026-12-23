import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, eventTypes, typeIllustrationSources } from '@/lib/db';
import { getType } from '@/lib/taxonomy';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeToReject } from './own-type-to-reject';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeToReject } from './own-type-to-reject';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The publication of the second source: 15 October 2026, 18:30 UTC.
const TIMED_AT = toEpochMs(Date.UTC(2026, 9, 15, 18, 30));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';

describe('ownTypeToReject', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnTypeToReject>().toExtend<JsonValue>();
    expectTypeOf(ownTypeToReject.write).returns.resolves.toEqualTypeOf<OwnTypeToReject>();
  });

  it('[TAX-03] [CL-TAX-16] writes a research proposal named with the key and its two sources in order, one dated alone and one with its time', async () => {
    const written = await ownTypeToReject.write(db, A);

    expect(written).toStrictEqual({
      type: { id: 'sideline-dispute-3f0c2b9e71', name: 'Sideline dispute 3f0c2b9e71' },
      sources: [
        {
          url: 'https://news.example.org/sideline-3f0c2b9e71',
          outlet: 'Example Daily',
          title: 'An argument on the sideline',
        },
        {
          url: 'https://sports.example.net/timeout-3f0c2b9e71',
          outlet: 'Example Sports',
          title: 'A heated timeout',
        },
      ],
    });
    await expect(
      db
        .select({
          status: eventTypes.status,
          origin: eventTypes.origin,
          difficulty: eventTypes.documentationDifficulty,
          version: eventTypes.currentVersionNumber,
        })
        .from(eventTypes)
        .where(eq(eventTypes.id, written.type.id)),
    ).resolves.toStrictEqual([
      { status: 'proposed', origin: 'exploration', difficulty: 'hard', version: null },
    ]);
    await expect(
      db
        .select({
          url: typeIllustrationSources.url,
          on: typeIllustrationSources.publicationDateOn,
          at: typeIllustrationSources.publicationAt,
          offset: typeIllustrationSources.publicationOffsetMinutes,
        })
        .from(typeIllustrationSources)
        .where(eq(typeIllustrationSources.eventTypeId, written.type.id))
        .orderBy(asc(typeIllustrationSources.position)),
    ).resolves.toStrictEqual([
      { url: written.sources[0].url, on: '2026-10-14', at: null, offset: null },
      {
        url: written.sources[1].url,
        on: '2026-10-15',
        at: new Date(TIMED_AT),
        offset: -240,
      },
    ]);
    await expect(getType(db, written.type.id)).resolves.toMatchObject({ status: 'proposed' });
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeToReject.exists(db, A)).resolves.toBe(false);

    await ownTypeToReject.write(db, A);

    await expect(ownTypeToReject.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeToReject.exists(db, B)).resolves.toBe(false);
  });
});
