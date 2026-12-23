import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { ok } from '@/lib/result';
import { reject } from '@/lib/taxonomy';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';

import { decide } from './decision-run';

import type { Database } from '@/lib/db';

const { requireSession, refresh } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));

// The key under which `@/lib/db` keeps the process database, which `transaction()` opens:
// the test puts its own database there, and Vitest takes it away before the next test.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
const TYPE_ID = 'sideline-dispute';

/** A database of the test's own, which `transaction()` of `@/lib/db` opens as the process database. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db: database.db })]]));
  return database.db;
}

describe('decide', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue({ ok: true, value: { id: 4 } });
    refresh.mockReset();
  });

  it('[CL-IHM-18] [TAX-01] shows every element of the sheet of a stale proposal, an empty one as None', async () => {
    const db = await servedDatabase();
    const type = await insertEventType(db, {
      id: TYPE_ID,
      name: 'Sideline dispute',
      status: 'proposed',
      definition: null,
      inclusionCriteria: null,
      exclusionCriteria: null,
      datingRule: null,
      knownInAdvance: true,
      coverageThresholdOutlets: 3,
      coverageThresholdDays: 2,
      genericExample: null,
      documentationDifficulty: null,
      cautionNotes: 'Mind the rivalry games.',
      isIntimateSubject: true,
      switchedOffCriterion: 'injury_return',
    });

    await expect(
      decide(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion - 1 },
        'Proposal rejected',
        ok(async (tx, { typeId, expectedVersion }) =>
          reject(tx, typeId, { reason: 'not_clean', expectedVersion }),
        ),
      ),
    ).resolves.toMatchObject({
      current: {
        facts: [
          ['Status', 'Proposed'],
          ['Name', 'Sideline dispute'],
          ['Definition', 'None'],
          ['Inclusion criteria', 'None'],
          ['Exclusion criteria', 'None'],
          ['Dating rule', 'None'],
          ['Known in advance', 'Yes'],
          ['Coverage threshold, outlets', '3'],
          ['Coverage threshold, days', '2'],
          ['Example', 'None'],
          ['Documentation difficulty', 'None'],
          ['Caution notes', 'Mind the rivalry games.'],
          ['Intimate subject', 'Yes'],
          ['Criterion switched off', 'Return from injury'],
        ],
      },
    });
  });

  it.each([
    ['whose version is no whole number', { typeId: TYPE_ID, expectedVersion: 1.5 }],
    ['whose type is no text', { typeId: 7, expectedVersion: 1 }],
    ['with a field too many', { typeId: TYPE_ID, expectedVersion: 1, status: 'rejected' }],
  ])(
    '[CL-IHM-19] refuses a target %s, which no page of the sheet sends, as a type that no longer exists, without asking for the session',
    async (_case, target) => {
      const run = vi.fn();

      await expect(decide(target, 'Proposal rejected', ok(run))).resolves.toStrictEqual({
        status: 'failed',
        message: 'This item no longer exists',
        fieldErrors: {},
      });
      expect(requireSession).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    },
  );
});
