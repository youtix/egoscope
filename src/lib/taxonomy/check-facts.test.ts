import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  typeSheetVersions,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCalendarType, insertEventType } from '@/lib/testing';

import { checkFacts } from './check-facts';
import { merge } from './merge';

import type { ModifiedSheet } from './modify';
import type { ChecklistPoint } from './validate';
import type { TaxonomyType } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

// Invented types: T1 survives every merge, T2 and T3 form a chain, T4 joins T1 between them.
const T1 = 'locker-room-dispute';
const T2 = 'public-dispute';
const T3 = 'teammate-dispute';
const T4 = 'coach-dispute';
const SPLIT = 'family-matter';
const FIRST_CHILD = 'family-bereavement';
const SECOND_CHILD = 'family-birth';
const GRANDCHILD = 'family-wedding';
// The instants of the merges, one day apart, in the order they happen.
const DAY_MS = 86_400_000;
const FIRST_MERGE = Date.UTC(2026, 0, 5, 9);
const SECOND_MERGE = FIRST_MERGE + DAY_MS;
const THIRD_MERGE = SECOND_MERGE + DAY_MS;
// The statements of one read: the types, the merge versions and the withdrawals.
const STATEMENTS = 3;
// A complete merged sheet, with every point of the checklist confirmed (TAX-12).
const MERGED_SHEET = {
  name: 'Locker room tension',
  definition: 'A dispute inside the team that the press reports.',
  inclusionCriteria: 'Two outlets or more report the dispute within two days.',
  exclusionCriteria: 'A dispute with a referee during a game.',
  datingRule: 'The day of the first article.',
  genericExample: 'Two teammates argue in public after a practice.',
  documentationDifficulty: 'hard',
  coverageThreshold: { outlets: 2, days: 2 },
} as const satisfies ModifiedSheet;
const CHECKLIST: readonly ChecklistPoint[] = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];

/** Notes in `statements` every statement that `db` sends from now on. */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

describe('the taxonomy facts of the checks', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    for (const id of [T1, T2, T3, T4]) {
      await insertEventType(db, { id, name: id });
    }
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Withdraws the type `typeId` at `at`, with its dated status change. */
  async function withdraw(
    typeId: string,
    at: number,
    columns: Partial<typeof eventTypes.$inferInsert>,
  ): Promise<void> {
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', ...columns })
      .where(eq(eventTypes.id, typeId));
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: typeId,
      changedAt: new Date(at),
      fromStatus: 'validated',
      toStatus: 'withdrawn',
    });
  }

  /** Merges `absorbed` into `survivor` at `at`, as `merge` writes it: the survivor's next version, `version`. */
  async function absorb(
    absorbed: string,
    survivor: string,
    { at, version, coversUnion }: { at: number; version: number; coversUnion: boolean },
  ): Promise<void> {
    await withdraw(absorbed, at, {
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: survivor,
    });
    await db.insert(typeSheetVersions).values({
      eventTypeId: survivor,
      versionNumber: version,
      createdAt: new Date(at),
      kind: 'merge',
      mergeCoversUnion: coversUnion,
      content: {},
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: version })
      .where(eq(eventTypes.id, survivor));
  }

  /** Splits SPLIT at `at` into the types `children`, each validated at the version given. */
  async function split(
    at: number,
    children: readonly (readonly [string, number])[],
  ): Promise<void> {
    await withdraw(SPLIT, at, { withdrawalReasonKind: 'split_into' });
    for (const [id, version] of children) {
      await insertEventType(db, {
        id,
        name: id,
        splitFromTypeId: SPLIT,
        currentVersionNumber: version,
      });
    }
  }

  async function factsOf(
    ...ids: readonly string[]
  ): Promise<readonly (TaxonomyType | undefined)[]> {
    const facts = await checkFacts(db);
    return ids.map((id) => facts.find((fact) => fact.id === id));
  }

  it.each([true, false])(
    '[CA-TAX-15] [CL-IMP-21] gives a merged type its survivor and the merge version, the union covered: %s',
    async (coversUnion) => {
      await absorb(T2, T1, { at: FIRST_MERGE, version: 2, coversUnion });

      expect(await factsOf(T2, T1)).toStrictEqual([
        {
          id: T2,
          standing: 'merged',
          survivorId: T1,
          mergeVersion: 2,
          mergeCoversUnion: coversUnion,
        },
        { id: T1, standing: 'research', status: 'validated' },
      ]);
    },
  );

  it.each([
    { first: true, second: true, chain: true },
    { first: true, second: false, chain: false },
    { first: false, second: true, chain: false },
  ])(
    '[CA-TAX-15] [CL-IMP-21] follows a chain of merges to its last survivor, the version of its last merge, the union covered at the first link $first and the second $second',
    async ({ first, second, chain }) => {
      await absorb(T3, T2, { at: FIRST_MERGE, version: 2, coversUnion: first });
      await absorb(T4, T1, { at: SECOND_MERGE, version: 2, coversUnion: true });
      await absorb(T2, T1, { at: THIRD_MERGE, version: 3, coversUnion: second });

      expect(await factsOf(T3, T2, T4)).toStrictEqual([
        { id: T3, standing: 'merged', survivorId: T1, mergeVersion: 3, mergeCoversUnion: chain },
        { id: T2, standing: 'merged', survivorId: T1, mergeVersion: 3, mergeCoversUnion: second },
        { id: T4, standing: 'merged', survivorId: T1, mergeVersion: 2, mergeCoversUnion: true },
      ]);
    },
  );

  it('[IMP-11] gives a split type the types it can still give its events to, each once with its version in force', async () => {
    await insertEventType(db, { id: SPLIT, name: SPLIT });
    await split(FIRST_MERGE, [
      [FIRST_CHILD, 1],
      [SECOND_CHILD, 3],
    ]);
    await absorb(SECOND_CHILD, FIRST_CHILD, { at: SECOND_MERGE, version: 2, coversUnion: true });
    await absorb(T2, SPLIT, { at: THIRD_MERGE, version: 2, coversUnion: true });

    expect(await factsOf(SPLIT, T2)).toStrictEqual([
      { id: SPLIT, standing: 'split', resultingTypes: [{ id: FIRST_CHILD, version: 2 }] },
      { id: T2, standing: 'split', resultingTypes: [{ id: FIRST_CHILD, version: 2 }] },
    ]);
  });

  it('[IMP-11] gives both resulting types of a split, in the order of the taxonomy', async () => {
    await insertEventType(db, { id: SPLIT, name: SPLIT });
    await split(FIRST_MERGE, [
      [FIRST_CHILD, 1],
      [SECOND_CHILD, 3],
    ]);

    expect(await factsOf(SPLIT)).toStrictEqual([
      {
        id: SPLIT,
        standing: 'split',
        resultingTypes: [
          { id: FIRST_CHILD, version: 1 },
          { id: SECOND_CHILD, version: 3 },
        ],
      },
    ]);
  });

  it('[IMP-11] [TAX-30] follows a resulting type split again to its own resulting types, and drops one withdrawn since', async () => {
    await insertEventType(db, { id: SPLIT, name: SPLIT });
    await split(FIRST_MERGE, [
      [FIRST_CHILD, 1],
      [SECOND_CHILD, 1],
    ]);
    await withdraw(FIRST_CHILD, SECOND_MERGE, {
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'No longer followed.',
    });
    await withdraw(SECOND_CHILD, THIRD_MERGE, { withdrawalReasonKind: 'split_into' });
    await insertEventType(db, {
      id: GRANDCHILD,
      name: GRANDCHILD,
      splitFromTypeId: SECOND_CHILD,
      currentVersionNumber: 2,
    });

    expect(await factsOf(SPLIT, FIRST_CHILD, SECOND_CHILD)).toStrictEqual([
      { id: SPLIT, standing: 'split', resultingTypes: [{ id: GRANDCHILD, version: 2 }] },
      { id: FIRST_CHILD, standing: 'research', status: 'withdrawn' },
      { id: SECOND_CHILD, standing: 'split', resultingTypes: [{ id: GRANDCHILD, version: 2 }] },
    ]);
  });

  it('[CA-TAX-16] [IMP-11] [CL-IMP-29] gives a type withdrawn outside any merge, a type merged into it, a proposal and a calendar-derived type their research status or standing', async () => {
    await withdraw(T1, SECOND_MERGE, {
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'No longer followed.',
    });
    await absorb(T2, T1, { at: FIRST_MERGE, version: 2, coversUnion: true });
    await insertEventType(db, { id: SPLIT, name: SPLIT, status: 'proposed' });
    const calendar = await insertCalendarType(db);

    expect(await factsOf(T1, T2, SPLIT, calendar.id)).toStrictEqual([
      { id: T1, standing: 'research', status: 'withdrawn' },
      { id: T2, standing: 'research', status: 'withdrawn' },
      { id: SPLIT, standing: 'research', status: 'proposed' },
      { id: calendar.id, standing: 'calendar_derived' },
    ]);
  });

  it('[IMP-11] reads the whole taxonomy in three statements, however many merges and splits', async () => {
    await absorb(T3, T2, { at: FIRST_MERGE, version: 2, coversUnion: true });
    await absorb(T2, T1, { at: SECOND_MERGE, version: 2, coversUnion: true });
    await insertEventType(db, { id: SPLIT, name: SPLIT });
    await split(THIRD_MERGE, [[FIRST_CHILD, 1]]);
    const statements: string[] = [];
    recordStatements(db, statements);

    await checkFacts(db);

    expect(statements).toHaveLength(STATEMENTS);
  });

  it('[IMP-11] takes the latest withdrawal of a type that came back and was merged later', async () => {
    await withdraw(T2, FIRST_MERGE, {
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Paused.',
    });
    await db
      .update(eventTypes)
      .set({ status: 'validated', withdrawalReasonKind: null, withdrawalReason: null })
      .where(eq(eventTypes.id, T2));
    await absorb(T2, T1, { at: THIRD_MERGE, version: 2, coversUnion: true });
    // A change of an earlier instant whose row comes last.
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: T2,
      changedAt: new Date(SECOND_MERGE),
      fromStatus: 'validated',
      toStatus: 'withdrawn',
    });

    expect(await factsOf(T2)).toStrictEqual([
      { id: T2, standing: 'merged', survivorId: T1, mergeVersion: 2, mergeCoversUnion: true },
    ]);
  });

  it('[CA-TAX-15] [CL-IMP-21] reads the version that a merge made by the taxonomy created, at the instant of its absorption', async () => {
    const versions = await db
      .select({ id: eventTypes.id, rowVersion: eventTypes.rowVersion })
      .from(eventTypes);
    const expectedVersion = (typeId: string): number =>
      versions.find(({ id }) => id === typeId)?.rowVersion ?? 0;

    const merged = await db.transaction(async (tx) =>
      merge(tx, {
        survivor: { typeId: T1, expectedVersion: expectedVersion(T1) },
        absorbed: [{ typeId: T2, expectedVersion: expectedVersion(T2) }],
        sheet: MERGED_SHEET,
        confirmed: CHECKLIST,
        coverage: { coversUnion: false, coversMore: false },
      }),
    );

    expect(merged).toMatchObject({ ok: true, value: { version: { versionNumber: 2 } } });
    expect(await factsOf(T2)).toStrictEqual([
      { id: T2, standing: 'merged', survivorId: T1, mergeVersion: 2, mergeCoversUnion: false },
    ]);
  });

  it('[IMP-11] throws on a merge without the version it created', async () => {
    await withdraw(T2, FIRST_MERGE, { withdrawalReasonKind: 'merged_into', mergedIntoTypeId: T1 });

    await expect(checkFacts(db)).rejects.toThrow(
      `The merge of ${T2} into ${T1} has no sheet version.`,
    );
  });

  it('[IMP-11] throws on merges that lead back to a type of their chain', async () => {
    await absorb(T2, T1, { at: FIRST_MERGE, version: 2, coversUnion: true });
    await absorb(T1, T2, { at: SECOND_MERGE, version: 2, coversUnion: true });

    await expect(checkFacts(db)).rejects.toThrow(/lead back to /u);
  });

  it('[IMP-11] throws on a resulting type merged back into the type it was split from', async () => {
    await insertEventType(db, { id: SPLIT, name: SPLIT });
    await split(FIRST_MERGE, [[FIRST_CHILD, 1]]);
    await absorb(FIRST_CHILD, SPLIT, { at: SECOND_MERGE, version: 2, coversUnion: true });

    await expect(checkFacts(db)).rejects.toThrow(`lead back to ${SPLIT}`);
  });
});
