import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { reopen, seedCandidateTypes } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { todoCount, todoList } from './todo-list';
import { typeProposalItems } from './type-proposals';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const HOUR = 3_600_000;
const hourOf = (n: number): Date => new Date(START + n * HOUR);
const instantOf = (n: number): EpochMs => toEpochMs(START + n * HOUR);
const SEEDED_TYPES = 9;

describe('the proposed types of the to-do list', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    // One active player and no indicative minimum: the players section stays empty.
    await insertPlayer(db);
    await setOwnerParam(db, 'players.indicativeMin', 0);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-20] holds every proposed type, oldest first, each referring to its type sheet', async () => {
    await insertEventType(db, {
      id: 'tattoo-reveal',
      name: 'Tattoo reveal',
      status: 'proposed',
      origin: 'exploration',
      createdAt: hourOf(3),
    });
    await insertEventType(db, {
      id: 'trade-rumor',
      name: 'Trade rumor',
      status: 'proposed',
      origin: 'scoping',
      createdAt: hourOf(1),
    });
    await insertEventType(db, {
      id: 'coach-hired',
      name: 'Coach hired',
      status: 'proposed',
      origin: 'detection',
      createdAt: hourOf(2),
    });

    expect(await typeProposalItems(db)).toStrictEqual([
      {
        ref: { kind: 'type_sheet', id: 'trade-rumor' },
        name: 'Trade rumor',
        origin: 'scoping',
        proposedAt: instantOf(1),
      },
      {
        ref: { kind: 'type_sheet', id: 'coach-hired' },
        name: 'Coach hired',
        origin: 'detection',
        proposedAt: instantOf(2),
      },
      {
        ref: { kind: 'type_sheet', id: 'tattoo-reveal' },
        name: 'Tattoo reveal',
        origin: 'exploration',
        proposedAt: instantOf(3),
      },
    ]);
  });

  it('[IHM-20] never holds a validated, rejected or withdrawn type', async () => {
    await insertEventType(db, { id: 'media-storm', createdAt: hourOf(0) });
    await insertEventType(db, {
      id: 'tattoo-reveal',
      name: 'Tattoo reveal',
      status: 'rejected',
      rejectionReason: 'not_datable',
      createdAt: hourOf(1),
    });
    await insertEventType(db, {
      id: 'coaching-change',
      name: 'Coaching change',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
      createdAt: hourOf(2),
    });
    await insertEventType(db, {
      id: 'trade-rumor',
      name: 'Trade rumor',
      status: 'proposed',
      createdAt: hourOf(3),
    });

    const items = await typeProposalItems(db);

    expect(items.map((item) => item.ref.id)).toStrictEqual(['trade-rumor']);
  });

  it('[IHM-20] [TAX-14] dates a reopened type from its reopening, which puts it after the proposals made meanwhile', async () => {
    await insertEventType(db, {
      id: 'tattoo-reveal',
      name: 'Tattoo reveal',
      status: 'rejected',
      rejectionReason: 'not_datable',
      createdAt: hourOf(1),
    });
    await insertEventType(db, {
      id: 'trade-rumor',
      name: 'Trade rumor',
      status: 'proposed',
      createdAt: hourOf(2),
    });
    const restoreClock = installFakeClock(fixedClock(instantOf(5)));
    onTestFinished(restoreClock);

    await db.transaction(async (tx) => reopen(tx, 'tattoo-reveal', { expectedVersion: 1 }));

    const items = await typeProposalItems(db);
    expect(items.map(({ ref, proposedAt }) => [ref.id, proposedAt])).toStrictEqual([
      ['trade-rumor', instantOf(2)],
      ['tattoo-reveal', instantOf(5)],
    ]);
  });

  it('[IHM-20] keeps the order of the list of types for two types in their state since the same instant', async () => {
    for (const [hour, id] of [
      [1, 'zebra-trade'],
      [2, 'apple-trade'],
    ] as const) {
      await insertEventType(db, {
        id,
        name: id,
        status: 'rejected',
        rejectionReason: 'out_of_scope',
        createdAt: hourOf(hour),
      });
    }
    const restoreClock = installFakeClock(fixedClock(instantOf(5)));
    onTestFinished(restoreClock);

    await db.transaction(async (tx) => {
      await reopen(tx, 'apple-trade', { expectedVersion: 1 });
      await reopen(tx, 'zebra-trade', { expectedVersion: 1 });
    });

    const items = await typeProposalItems(db);
    expect(items.map(({ ref, proposedAt }) => [ref.id, proposedAt])).toStrictEqual([
      ['zebra-trade', instantOf(5)],
      ['apple-trade', instantOf(5)],
    ]);
  });

  it('[IHM-20] holds nothing when no type is proposed', async () => {
    await insertEventType(db);

    expect(await typeProposalItems(db)).toStrictEqual([]);
  });

  it('[IHM-20] [TAX-15] lists the nine seeded types on a first start, in the section of the proposed types', async () => {
    await seedCandidateTypes(db, START);

    const list = await todoList(db, 1);

    expect(list.sections.map(({ section, items }) => [section, items.length])).toStrictEqual([
      ['proposed_types', SEEDED_TYPES],
    ]);
    expect(list.count).toBe(SEEDED_TYPES);
    expect(await todoCount(db, 1)).toBe(SEEDED_TYPES);
  });
});
