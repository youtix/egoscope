import { randomUUID } from 'node:crypto';

import { asc, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { runChain } from './run-chain';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const MINUTE_MS = 60_000;
const PASS = randomUUID();

describe('the rows of a collection run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /**
   * A finished row of `news-collection` of the pass PASS, started `minutes` after AT;
   * `overrides` replaces any column.
   */
  async function row(
    minutes: number,
    result: 'succeeded' | 'failed' | 'interrupted',
    overrides: Partial<typeof taskRuns.$inferInsert> = {},
  ) {
    const at = new Date(AT + minutes * MINUTE_MS);
    const values = { passId: PASS, dueAt: at, startedAt: at, finishedAt: at, result, ...overrides };
    const { id } = await insertCollectionRun(db, { overrides: values });
    return id;
  }

  /** The ids of the rows of the run whose row is `id`, in ascending order. */
  async function chainOf(id: number) {
    const rows = await db
      .select({ id: taskRuns.id })
      .from(taskRuns)
      .where(inArray(taskRuns.id, runChain(id)))
      .orderBy(asc(taskRuns.id));
    return rows.map((chained) => chained.id);
  }

  it('[COL-15] [TRV-30] holds a row and every interrupted row that it resumes, back to the first', async () => {
    const first = await row(0, 'interrupted');
    const second = await row(5, 'interrupted');
    const third = await row(10, 'succeeded');
    expect(await chainOf(third)).toStrictEqual([first, second, third]);
    expect(await chainOf(first)).toStrictEqual([first]);
  });

  it('[COL-13] [CL-COL-20] holds only its own row after a run of the pass that ended without an interruption', async () => {
    const interrupted = await row(0, 'interrupted');
    const resumption = await row(5, 'succeeded');
    const next = await row(10, 'succeeded', { trigger: 'on_demand' });
    expect({ resumption: await chainOf(resumption), next: await chainOf(next) }).toStrictEqual({
      resumption: [interrupted, resumption],
      next: [next],
    });
  });

  it('[COL-13] [CL-COL-20] holds only its own row after a run of the pass that failed, itself the resumption of an interrupted one', async () => {
    const interrupted = await row(0, 'interrupted');
    const failed = await row(5, 'failed');
    const next = await row(10, 'succeeded', { trigger: 'on_demand' });
    expect({ failed: await chainOf(failed), next: await chainOf(next) }).toStrictEqual({
      failed: [interrupted, failed],
      next: [next],
    });
  });

  it('[COL-13] resumes no interrupted run of another pass or of another parent', async () => {
    await row(0, 'interrupted', { passId: randomUUID() });
    const afterOtherPass = await row(5, 'succeeded');
    const parent = await row(10, 'succeeded', { taskKey: 'statistics-update' });
    await row(15, 'interrupted', { parentRunId: parent });
    const withoutParent = await row(20, 'succeeded');
    expect(await chainOf(afterOtherPass)).toStrictEqual([afterOtherPass]);
    expect(await chainOf(withoutParent)).toStrictEqual([withoutParent]);
  });

  it('[COL-15] [TRV-30] passes over the rows of another task to the run that it resumes', async () => {
    const interrupted = await row(0, 'interrupted');
    await row(2, 'succeeded', { taskKey: 'detection' });
    const resumption = await row(5, 'succeeded');
    expect(await chainOf(resumption)).toStrictEqual([interrupted, resumption]);
  });

  it('[COL-13] [TRV-30] takes, of two rows started at the same instant, the one written last as the previous run', async () => {
    const interrupted = await row(0, 'interrupted');
    const sameStart = await row(0, 'succeeded');
    const next = await row(5, 'succeeded');
    expect({ next: await chainOf(next), sameStart: await chainOf(sameStart) }).toStrictEqual({
      next: [next],
      sameStart: [interrupted, sameStart],
    });
  });
});
