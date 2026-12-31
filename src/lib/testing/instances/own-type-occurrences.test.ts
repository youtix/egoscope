import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, eventTypes, followedPlayers, typeOccurrences } from '@/lib/db';
import { getType, occurrencesOf, possibleDuplicates } from '@/lib/taxonomy';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeOccurrences } from './own-type-occurrences';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeOccurrences } from './own-type-occurrences';
import type { Database } from '@/lib/db';
import type { TypeOccurrence } from '@/lib/taxonomy';

// 20 November 2026, 12:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';

/** What a read back of an occurrence shows: its flag, its player, its texts and its date. */
function shown({ isOriginatingFact, player, justification, article }: TypeOccurrence) {
  const { outlet, title, publishedAt, publicationPrecision } = article;
  return {
    isOriginatingFact,
    player,
    justification,
    outlet,
    title,
    publishedAt,
    publicationPrecision,
  };
}

/** The identifier and closeness of each possible duplicate of a proposal of `written`. */
async function duplicatesOf(db: Database, proposal: Readonly<{ id: string; name: string }>) {
  const type = await getType(db, proposal.id);
  const found = await possibleDuplicates(db, proposal.name, type?.sheet.definition ?? null);
  return found.map(({ type: { id }, closeness }) => ({ id, closeness }));
}

/** The identifiers of the player and of the two proposals of `written`. */
function idsOf({ player, first, second }: OwnTypeOccurrences): readonly string[] {
  return [player.id, first.id, second.id];
}

describe('ownTypeOccurrences', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnTypeOccurrences>().toExtend<JsonValue>();
    expectTypeOf(ownTypeOccurrences.write).returns.resolves.toEqualTypeOf<OwnTypeOccurrences>();
  });

  it('[TAX-18] writes two detection proposals of its own, and answers their names and the texts of their occurrences', async () => {
    const written = await ownTypeOccurrences.write(db, A);

    expect(written).toStrictEqual({
      player: {
        id: written.player.id,
        name: 'Caspian Lorrimer 3f0c2b9e71',
        status: 'paused',
      },
      first: {
        id: 'podcast-quarrel-3f0c2b9e71',
        name: 'Podcast quarrel 3f0c2b9e71',
        originating: {
          outlet: 'Harbor Courier 3f0c2b9e71',
          title: 'An audio show turns sour 3f0c2b9e71',
          justification: 'No validated type covers a dispute aired on a show, instance 3f0c2b9e71.',
        },
        ordinary: {
          outlet: 'Lakeside Gazette 3f0c2b9e71',
          title: 'The dispute goes on 3f0c2b9e71',
          justification: 'The same dispute is told again, instance 3f0c2b9e71.',
        },
      },
      second: {
        id: 'podcast-feud-3f0c2b9e71',
        name: 'Podcast feud 3f0c2b9e71',
        originating: {
          outlet: 'Ridge Herald 3f0c2b9e71',
          title: 'An old grudge returns 3f0c2b9e71',
          justification:
            'No validated type covers a grudge revived in an interview, instance 3f0c2b9e71.',
        },
      },
    });
    await expect(
      db.select({ status: followedPlayers.status }).from(followedPlayers),
    ).resolves.toStrictEqual([{ status: 'paused' }]);
  });

  it('[TAX-18] gives each proposal its originating occurrence, the first one ordinary one more, the paused player named by the three', async () => {
    const { player, first, second } = await ownTypeOccurrences.write(db, A);
    const named = { id: player.id, displayName: player.name };

    const ofFirst = await occurrencesOf(db, first.id);
    const ofSecond = await occurrencesOf(db, second.id);

    expect(ofFirst.map((occurrence) => shown(occurrence))).toStrictEqual([
      {
        isOriginatingFact: true,
        player: named,
        ...first.originating,
        publishedAt: Date.UTC(2026, 10, 20, 9),
        publicationPrecision: 'exact',
      },
      {
        isOriginatingFact: false,
        player: named,
        ...first.ordinary,
        publishedAt: Date.UTC(2026, 10, 20, 10),
        publicationPrecision: 'approximate',
      },
    ]);
    expect(ofSecond.map((occurrence) => shown(occurrence))).toStrictEqual([
      {
        isOriginatingFact: true,
        player: named,
        ...second.originating,
        publishedAt: Date.UTC(2026, 10, 20, 11),
        publicationPrecision: 'exact',
      },
    ]);
  });

  it('[TAX-18] leaves both proposals pending, of origin detection, with their reason and counts of 1 and 0', async () => {
    const { first, second } = await ownTypeOccurrences.write(db, A);

    await expect(getType(db, first.id)).resolves.toMatchObject({
      status: 'proposed',
      origin: 'detection',
      noFitReason: first.originating.justification,
      occurrenceCount: 1,
    });
    await expect(getType(db, second.id)).resolves.toMatchObject({
      status: 'proposed',
      origin: 'detection',
      noFitReason: second.originating.justification,
      occurrenceCount: 0,
    });
  });

  it('[CL-TAX-05] makes each proposal a possible duplicate of the other, by their names', async () => {
    const { first, second } = await ownTypeOccurrences.write(db, A);

    await expect(duplicatesOf(db, first)).resolves.toContainEqual({
      id: second.id,
      closeness: 'names',
    });
    await expect(duplicatesOf(db, second)).resolves.toContainEqual({
      id: first.id,
      closeness: 'names',
    });
  });

  it('writes no validated type', async () => {
    await ownTypeOccurrences.write(db, A);

    await expect(db.select({ status: eventTypes.status }).from(eventTypes)).resolves.toStrictEqual([
      { status: 'proposed' },
      { status: 'proposed' },
    ]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeOccurrences.exists(db, A)).resolves.toBe(false);

    await ownTypeOccurrences.write(db, A);

    await expect(ownTypeOccurrences.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeOccurrences.exists(db, B)).resolves.toBe(false);
  });

  it('shares no row between two keys', async () => {
    const one = await ownTypeOccurrences.write(db, A);
    const other = await ownTypeOccurrences.write(db, B);

    expect(new Set([...idsOf(one), ...idsOf(other)]).size).toBe(6);
    await expect(occurrencesOf(db, one.first.id)).resolves.toHaveLength(2);
    await expect(occurrencesOf(db, one.second.id)).resolves.toHaveLength(1);
    const links = await db.select({ url: typeOccurrences.articleUrl }).from(typeOccurrences);
    expect(new Set(links.map(({ url }) => url)).size).toBe(6);
  });
});
