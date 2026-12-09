import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { backups, createTestDatabase, incidents, journalEntries } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordFailure, recordStored } from './record';

import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// Monday 16 November 2026, 04:00:00.250 UTC: the instant of the attempts.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4, 0, 0, 250));
// How long the attempt lasted, from its start to its record.
const ATTEMPT_MS = 1000;
const STORING_CAUSES = [
  'missing_key',
  'missing_token',
  'storage_not_private',
  'storage_unreachable',
  'upload_failed',
] as const;

describe('the record of a backup attempt', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  const registerOf = async () =>
    db
      .select({
        kind: backups.kind,
        status: backups.status,
        startedAt: backups.startedAt,
        finishedAt: backups.finishedAt,
        objectName: backups.objectName,
        sizeBytes: backups.sizeBytes,
        failureCause: backups.failureCause,
      })
      .from(backups)
      .orderBy(asc(backups.id));
  const openCauses = async () => {
    const rows = await db
      .select({ cause: incidents.causeKey })
      .from(incidents)
      .where(and(eq(incidents.kind, 'backup_failed'), eq(incidents.status, 'open')))
      .orderBy(asc(incidents.causeKey));
    return rows.map((row) => row.cause);
  };

  it('[TRV-50] [CL-TRV-04] records a failed attempt with its cause, started at its instant and finished when it ends, and opens its incident', async () => {
    clock.advance(ATTEMPT_MS);

    await recordFailure(db, { kind: 'weekly', startedAt: AT }, 'upload_failed');

    expect(await registerOf()).toStrictEqual([
      {
        kind: 'weekly',
        status: 'failed',
        startedAt: new Date(AT),
        finishedAt: new Date(AT + ATTEMPT_MS),
        objectName: null,
        sizeBytes: null,
        failureCause: 'upload_failed',
      },
    ]);
    expect(await openCauses()).toStrictEqual(['upload_failed']);
  });

  it('[TRV-50] [CL-TRV-04] records a stored backup: its register row, started at its instant and finished when it ends, the five storing causes closed and its journal entry', async () => {
    for (const cause of [...STORING_CAUSES, 'verification_failed' as const]) {
      await recordFailure(db, { kind: 'weekly', startedAt: AT }, cause);
    }
    const file = { id: '7', name: 'stored.bin', sizeBytes: 640, createdAt: AT, complete: true };
    clock.advance(ATTEMPT_MS);

    const stored = await recordStored(db, { kind: 'manual', startedAt: AT }, file);

    const rows = await registerOf();
    const [row] = await db
      .select({ id: backups.id })
      .from(backups)
      .where(eq(backups.status, 'done'));
    expect(stored).toStrictEqual({
      id: row?.id,
      kind: 'manual',
      startedAt: AT,
      objectName: 'stored.bin',
      sizeBytes: 640,
    });
    expect(rows.at(-1)).toStrictEqual({
      kind: 'manual',
      status: 'done',
      startedAt: new Date(AT),
      finishedAt: new Date(AT + ATTEMPT_MS),
      objectName: 'stored.bin',
      sizeBytes: 640,
      failureCause: null,
    });
    expect(await openCauses()).toStrictEqual(['verification_failed']);
    const journal = await db
      .select({ messageKey: journalEntries.messageKey })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    expect(journal.slice(-6).map((entry) => entry.messageKey)).toStrictEqual([
      ...STORING_CAUSES.map(() => 'incident_closed'),
      'backup_stored',
    ]);
  });
});
