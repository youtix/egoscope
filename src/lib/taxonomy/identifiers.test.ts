import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, eventTypes } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';

import { allocateIdentifier } from './identifiers';

import type { Database } from '@/lib/db';

const NAME = 'Contract dispute';
const SLUG = 'contract-dispute';

/** The rows of the result of a raw query. */
const rowsOf = (result: unknown): readonly unknown[] =>
  z.object({ rows: z.array(z.unknown()) }).parse(result).rows;

describe('allocateIdentifier', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The identifier that one transaction of its own allocates for `name`. */
  const allocate = async (name: string, given?: readonly string[]) =>
    db.transaction(async (tx) => allocateIdentifier(tx, name, given));

  it('[TAX-02] [CL-TAX-02] gives the slug of a name that no type holds', async () => {
    expect(await allocate('  Coach   Fired: the Sequel!  ')).toBe('coach-fired-the-sequel');
  });

  it('[CL-TAX-02] removes the diacritics and cuts a long name at a hyphen to 40 characters', async () => {
    expect(await allocate('Réunion très émouvante avec son ancien entraîneur préféré')).toBe(
      'reunion-tres-emouvante-avec-son-ancien',
    );
  });

  it('[TAX-02] [CL-TAX-02] appends the smallest suffix that no type holds', async () => {
    await insertEventType(db, { id: SLUG, name: NAME });
    await insertEventType(db, { id: `${SLUG}-3`, name: NAME });

    expect(await allocate(NAME)).toBe(`${SLUG}-2`);

    await insertEventType(db, { id: `${SLUG}-2`, name: NAME });

    expect(await allocate(NAME)).toBe(`${SLUG}-4`);
  });

  it('[CL-TAX-02] counts the fixed route segments merge and explore as taken', async () => {
    expect(await allocate('Merge')).toBe('merge-2');
    expect(await allocate('Explore!')).toBe('explore-2');
  });

  it('[TAX-02] [CA-TAX-05] never gives again the identifier that a rejected type holds', async () => {
    await insertEventType(db, {
      id: SLUG,
      name: NAME,
      status: 'rejected',
      rejectionReason: 'out_of_scope',
    });

    expect(await allocate(NAME)).toBe(`${SLUG}-2`);
  });

  it('[CL-TAX-02] gives none for a name with no letter or digit', async () => {
    expect(await allocate('— !? —')).toBeNull();
  });

  it('[TAX-29] [CL-TAX-02] counts the identifiers that the same act gave as taken', async () => {
    expect(await allocate(NAME, [SLUG, `${SLUG}-2`, 'trade-rumor'])).toBe(`${SLUG}-3`);
  });

  it('[TAX-02] [CL-TAX-02] holds the lock of the allocation until its transaction ends, and takes none for a name without an identifier', async () => {
    const advisoryLocks = sql`select count(*)::int as held from pg_locks where locktype = 'advisory'`;
    const held = await db.transaction(async (tx) => {
      await allocateIdentifier(tx, '?!');
      const withoutIdentifier = rowsOf(await tx.execute(advisoryLocks));
      await allocateIdentifier(tx, NAME);
      return [withoutIdentifier, rowsOf(await tx.execute(advisoryLocks))];
    });

    expect([...held, rowsOf(await db.execute(advisoryLocks))]).toStrictEqual([
      [{ held: 0 }],
      [{ held: 1 }],
      [{ held: 0 }],
    ]);
  });

  it('[TAX-02] [CL-TAX-02] gives two allocations of one name in one transaction two identifiers, the first one inserted in between', async () => {
    const [first, second] = await db.transaction(async (tx) => {
      const firstId = await allocateIdentifier(tx, NAME);
      await tx.insert(eventTypes).values({ id: firstId ?? '', name: NAME, origin: 'exploration' });
      return [firstId, await allocateIdentifier(tx, NAME)];
    });

    expect([first, second]).toStrictEqual([SLUG, `${SLUG}-2`]);
  });
});
