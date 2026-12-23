import { randomBytes } from 'node:crypto';

import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  accounts,
  backtestRequests,
  createTestDatabase,
  dedupTraces,
  drafts,
  restoreReportEvents,
  restoreReports,
  sequenceCounters,
  sessions,
  taskRuns,
  teams,
  withdrawnEventCounter,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
  ledgerEntryCounts,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { archiveEntries } from './archive';
import { purgeRestoreReports, restore, restoreSummary } from './restore';
import { zip } from './zip';

import type { BackupKind } from './archive';
import type { LedgerReapplied, RestoreSteps } from './restore';
import type { Database } from '@/lib/db';
import type { EpochMs, FixedClock } from '@/lib/time';

// Tuesday 1 December 2026, 09:00 UTC, the restore's instant; the archive, a day older.
const NOW = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY = 86_400_000;
const EXPORTED_AT = toEpochMs(NOW - DAY);
// The fingerprint horizon of the default parameters: 8 backups kept, one a week.
const HORIZON_DAYS = 56;
const HORIZON_START = toEpochMs(NOW - HORIZON_DAYS * DAY);
// The digest of a link, as dedup_traces.link_sha256 holds it.
const DIGEST = Buffer.alloc(32, 0xa7);
// A type withdrawn as merged into the media storm, and an initial password long enough.
const MERGED = 'quiet-surge';
const INITIAL = 'violet-ridge-lantern';
// The tables whose counts the summary shows.
const SHOWN_TABLES = ['followed_players', 'events', 'cases', 'imports'];
const NOTHING: LedgerReapplied = {
  playersDeletedAgain: 0,
  eventsWithdrawnAgain: 0,
  eventsToCheck: [],
};

/** The restore's steps: no previous database and no re-application, unless `overrides` gives them. */
const steps = (overrides: Partial<RestoreSteps> = {}): RestoreSteps => ({
  previous: null,
  copyLedger: vi.fn<RestoreSteps['copyLedger']>(),
  reapplyLedger: vi.fn(() => NOTHING),
  ...overrides,
});

/** The restore of a new server instance, configured with `initialPassword` ('' for none). */
async function instance(initialPassword: string) {
  vi.resetModules();
  vi.stubEnv('INITIAL_PASSWORD', initialPassword);
  return import('./restore');
}

/** The archive of `db` made at `at`, a backup's of `kind` when given. */
async function packed(db: Database, kind?: BackupKind, at: EpochMs = EXPORTED_AT) {
  return db.transaction(async (tx) => {
    const parts: Uint8Array[] = [];
    const archive = zip(archiveEntries(tx, at, kind), at);
    for await (const part of archive) {
      parts.push(part);
    }
    return Buffer.concat(parts);
  });
}

/** The text of each table file of the archive of `db`, but those of the restore reports. */
async function tableFiles(db: Database): Promise<ReadonlyMap<string, string>> {
  return db.transaction(async (tx) => {
    const files = new Map<string, string>();
    for await (const entry of archiveEntries(tx, EXPORTED_AT)) {
      const decoder = new TextDecoder();
      let text = '';
      for await (const part of entry.chunks) {
        text += decoder.decode(part, { stream: true });
      }
      files.set(entry.name, text);
    }
    for (const name of [
      'readme.txt',
      'manifest.json',
      'restore_reports.jsonl',
      'restore_report_events.jsonl',
    ]) {
      files.delete(name);
    }
    return files;
  });
}

/** Gives `db` an account, with one open session. */
async function withAccount(db: Database): Promise<void> {
  await db.insert(accounts).values({
    passwordHash: 'scrypt$hash',
    passwordStatus: 'chosen',
    initialPasswordFingerprint: 'scrypt$fingerprint',
  });
  await db.insert(sessions).values({
    tokenHash: randomBytes(32),
    device: 'Phone',
    lastUsedAt: new Date(NOW - DAY),
    expiresAt: new Date(NOW + DAY),
  });
}

/** Moves the identity sequence of `table` to `value`, as rows erased since leave it. */
async function issued(db: Database, table: string, value: number): Promise<void> {
  await db.execute(sql`select setval(pg_get_serial_sequence(${table}, 'id'), ${value})`);
}

/** The identifier that the identity sequence of `table` in `db` issues next. */
async function nextId(db: Database, table: string): Promise<number | undefined> {
  const [next] = await db
    .select({ id: sql<number>`nextval(pg_get_serial_sequence(${table}, 'id'))`.mapWith(Number) })
    .from(sql`(select 1) as one`);
  return next?.id;
}

const counters = async (db: Database) =>
  db
    .select({ name: sequenceCounters.name, value: sequenceCounters.lastValue })
    .from(sequenceCounters)
    .orderBy(asc(sequenceCounters.name));

/** The identifier of the first event of `profiled`. */
const firstEvent = (profiled: Awaited<ReturnType<typeof profiledPlayer>>) =>
  profiled.events[0]?.id ?? 0;

/** A profiled player, with a row in each of the five second-pass columns but the Lot 2 one, and a link digest. */
async function richSource(db: Database) {
  const profiled = await profiledPlayer(db);
  const storm = await insertEventType(db);
  await insertEventType(db, {
    id: MERGED,
    name: 'Quiet surge',
    status: 'withdrawn',
    withdrawalReasonKind: 'merged_into',
    mergedIntoTypeId: storm.id,
  });
  await db
    .update(backtestRequests)
    .set({ trigger: 'incomplete_import', triggerImportId: profiled.imported.id })
    .where(eq(backtestRequests.id, profiled.request.id));
  const [parent] = await db
    .insert(taskRuns)
    .values({ taskKey: 'purge', trigger: 'on_demand', dueAt: new Date(EXPORTED_AT) })
    .returning({ id: taskRuns.id });
  await db.insert(taskRuns).values({
    taskKey: 'recalculation',
    trigger: 'on_demand',
    dueAt: new Date(EXPORTED_AT),
    parentRunId: parent?.id ?? null,
  });
  await db.insert(dedupTraces).values({
    linkSha256: DIGEST,
    firstCollectedAt: new Date(EXPORTED_AT - DAY),
    articleDeletedAt: new Date(EXPORTED_AT),
  });
  return profiled;
}

describe('restore', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let source: Database;
  let target: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const made = await createTestDatabase();
    onTestFinished(made.close);
    const restored = await createTestDatabase();
    onTestFinished(restored.close);
    source = made.db;
    target = restored.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] [CA-TRV-16] restores a full export into a new database, every table then holding the rows of the source, in both passes', async () => {
    const profiled = await richSource(source);
    await withAccount(target);

    const restored = await restore(target, await packed(source), steps());

    expect(restored).toStrictEqual({
      ok: true,
      value: { accountCreated: false, failedChecks: [] },
    });
    const [expected, actual] = [await tableFiles(source), await tableFiles(target)];
    expect([...actual.keys()]).toStrictEqual([...expected.keys()]);
    expect(actual).toStrictEqual(expected);
    expect(actual.get('dedup_traces.jsonl')).toContain(
      String.raw`"link_sha256":"\\x${'a7'.repeat(32)}"`,
    );
    await expect(restoreSummary(target)).resolves.toStrictEqual({
      restoredAt: NOW,
      backupCreatedAt: EXPORTED_AT,
      sourceKind: 'full_export',
      counts: {
        players: 1,
        events: profiled.events.length,
        cases: profiled.cases.length,
        researchResults: 1,
      },
      playersDeletedAgain: 0,
      eventsWithdrawnAgain: 0,
      eventsToCheck: [],
      ledgerCarriedOver: true,
      olderThanHorizon: false,
      horizonStart: HORIZON_START,
      consistencyCheckPassed: true,
    });
  });

  it("[TRV-53] [CL-TRV-05] replaces the current database's data and keeps its account, its ledger and its counter, then erases the drafts and ends the sessions", async () => {
    await profiledPlayer(source);
    await withAccount(target);
    await target.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
    await target
      .insert(drafts)
      .values({ kind: 'exploration_response', text: 'A pasted answer.', originDevice: 'phone' });
    await insertWithdrawalFingerprint(target, {
      playerId: 'player-a',
      eventTypeId: MERGED,
      reference: EXPORTED_AT,
    });
    await insertWithdrawnEventCount(target, 5);
    const [account] = await target.select().from(accounts);

    await restore(target, await packed(source), steps());

    expect(await tableFiles(target)).toStrictEqual(await tableFiles(source));
    await expect(target.select().from(accounts)).resolves.toStrictEqual([
      { ...account, allSessionsEndedAt: new Date(NOW), allSessionsEndReason: 'restored' },
    ]);
    await expect(
      target.select({ reason: sessions.endReason }).from(sessions),
    ).resolves.toStrictEqual([{ reason: 'restored' }]);
    await expect(
      Promise.all([
        target.select().from(drafts),
        ledgerEntryCounts(target),
        target.select({ value: withdrawnEventCounter.value }).from(withdrawnEventCounter),
      ]),
    ).resolves.toStrictEqual([[], { fingerprints: 1, deletedPlayers: 0 }, [{ value: 5 }]]);
  });

  it("[TRV-53] [CL-TRV-06] continues every counter and identity sequence from the larger of the target's value and the backup's", async () => {
    await source.insert(sequenceCounters).values([
      { name: 'import_sequence', lastValue: 5 },
      { name: 'request_reference_2025', lastValue: 7 },
    ]);
    await issued(source, 'teams', 4);
    await issued(source, 'backtest_requests', 30);
    await withAccount(target);
    await target.insert(sequenceCounters).values([
      { name: 'import_sequence', lastValue: 9 },
      { name: 'request_reference_2026', lastValue: 2 },
    ]);
    await issued(target, 'teams', 10);

    await restore(target, await packed(source), steps());

    await expect(counters(target)).resolves.toStrictEqual([
      { name: 'import_sequence', value: 9 },
      { name: 'request_reference_2025', value: 7 },
      { name: 'request_reference_2026', value: 2 },
    ]);
    expect([
      await nextId(target, 'teams'),
      await nextId(target, 'backtest_requests'),
    ]).toStrictEqual([11, 31]);
  });

  it('[TRV-53] [CL-TRV-06] copies the ledger of the previous database first, in the transaction, and continues from its numbers', async () => {
    const left = await createTestDatabase();
    onTestFinished(left.close);
    await left.db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 12 });
    await issued(left.db, 'teams', 20);
    await withAccount(target);
    const copyLedger = vi.fn(async (tx: Parameters<RestoreSteps['copyLedger']>[0]) => {
      await tx.insert(withdrawnEventCounter).values({ value: 4 });
    });

    const restored = await restore(
      target,
      await packed(source),
      steps({ previous: left.db, copyLedger }),
    );

    expect(restored).toStrictEqual({
      ok: true,
      value: { accountCreated: false, failedChecks: [] },
    });
    expect(copyLedger).toHaveBeenCalledExactlyOnceWith(expect.anything(), left.db);
    await expect(
      target.select({ value: withdrawnEventCounter.value }).from(withdrawnEventCounter),
    ).resolves.toStrictEqual([{ value: 4 }]);
    await expect(counters(target)).resolves.toStrictEqual([{ name: 'import_sequence', value: 12 }]);
    await expect(nextId(target, 'teams')).resolves.toBe(21);
  });

  describe('into a database without an account', () => {
    it.each([
      ['not carried over without the previous database', false],
      ['carried over from the previous database', true],
    ])(
      '[TRV-53] [CL-TRV-05] [CL-TRV-06] creates the account from the initial password, and says that the ledger was %s',
      async (_what, withPrevious) => {
        const left = await createTestDatabase();
        onTestFinished(left.close);
        const fresh = await instance(INITIAL);

        const restored = await fresh.restore(
          target,
          await packed(source),
          steps({ previous: withPrevious ? left.db : null }),
        );

        expect(restored).toStrictEqual({
          ok: true,
          value: { accountCreated: true, failedChecks: [] },
        });
        await expect(
          target.select({ status: accounts.passwordStatus }).from(accounts),
        ).resolves.toStrictEqual([{ status: 'initial' }]);
        await expect(fresh.restoreSummary(target)).resolves.toMatchObject({
          ledgerCarriedOver: withPrevious,
        });
      },
    );

    it('[TRV-53] [CL-TRV-05] refuses it without an initial password, and restores nothing', async () => {
      await profiledPlayer(source);
      await target.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
      const fresh = await instance('');

      const restored = await fresh.restore(target, await packed(source), steps());

      expect(restored).toStrictEqual({
        ok: false,
        error: { kind: 'account', error: { kind: 'initial-password-missing' } },
      });
      await expect(
        target.select({ abbreviation: teams.abbreviation }).from(teams),
      ).resolves.toStrictEqual([{ abbreviation: 'ZZQ' }]);
      await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
    });
  });

  it('[TRV-53] refuses an archive cut short before anything is written', async () => {
    await withAccount(target);
    await target.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
    const archive = await packed(source);
    const reapplyLedger = vi.fn(() => NOTHING);

    const restored = await restore(target, archive.subarray(0, -1), steps({ reapplyLedger }));

    expect(restored).toStrictEqual({ ok: false, error: { kind: 'not_an_archive' } });
    expect(reapplyLedger).not.toHaveBeenCalled();
    await expect(
      target.select({ abbreviation: teams.abbreviation }).from(teams),
    ).resolves.toStrictEqual([{ abbreviation: 'ZZQ' }]);
    await expect(
      target.select({ reason: sessions.endReason }).from(sessions),
    ).resolves.toStrictEqual([{ reason: null }]);
  });

  it('[TRV-53] [CL-TRV-06] keeps a restore whose consistency check fails, erasing the drafts and ending the sessions all the same', async () => {
    await insertEventType(source, {
      id: MERGED,
      name: 'Quiet surge',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
    });
    await withAccount(target);
    await target
      .insert(drafts)
      .values({ kind: 'exploration_response', text: 'A pasted answer.', originDevice: 'phone' });

    const restored = await restore(target, await packed(source), steps());

    expect(restored).toStrictEqual({
      ok: true,
      value: {
        accountCreated: false,
        failedChecks: [{ check: 'merged_without_survivor', types: [MERGED] }],
      },
    });
    await expect(restoreSummary(target)).resolves.toMatchObject({ consistencyCheckPassed: false });
    await expect(target.select().from(drafts)).resolves.toStrictEqual([]);
    await expect(
      target.select({ reason: sessions.endReason }).from(sessions),
    ).resolves.toStrictEqual([{ reason: 'restored' }]);
  });

  it("[TRV-53] [CL-DSN-08] fails the check of a counter below the backup's while nothing re-applies the ledger", async () => {
    await insertWithdrawnEventCount(source, 3);
    await withAccount(target);
    await insertWithdrawnEventCount(target, 1);

    const restored = await restore(target, await packed(source), steps());

    expect(restored).toStrictEqual({
      ok: true,
      value: {
        accountCreated: false,
        failedChecks: [{ check: 'counter', expected: 3, counted: 1 }],
      },
    });
  });

  it('[TRV-53] [CL-TRV-06] runs the re-application on the loaded rows, in the transaction, and records what it did and the events to check', async () => {
    const profiled = await profiledPlayer(source);
    await insertWithdrawnEventCount(source, 3);
    await withAccount(target);
    const toCheck = profiled.events
      .map((event) => event.id)
      .slice(0, 2)
      .toReversed();
    const reapplyLedger = vi.fn<RestoreSteps['reapplyLedger']>(async (tx, backup) => {
      const loaded = await tx.select({ id: teams.id }).from(teams);
      await tx.insert(withdrawnEventCounter).values({ value: backup.withdrawnEventCount });
      return {
        playersDeletedAgain: loaded.length,
        eventsWithdrawnAgain: 2,
        eventsToCheck: toCheck,
      };
    });

    const restored = await restore(target, await packed(source), steps({ reapplyLedger }));

    expect(restored).toStrictEqual({
      ok: true,
      value: { accountCreated: false, failedChecks: [] },
    });
    const teamCount = await source.$count(teams);
    await expect(restoreSummary(target)).resolves.toMatchObject({
      playersDeletedAgain: teamCount,
      eventsWithdrawnAgain: 2,
      eventsToCheck: toCheck.toSorted((left, right) => left - right),
    });
    await expect(target.select().from(restoreReportEvents)).resolves.toHaveLength(2);
  });
});

describe('restoreSummary', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // A second restore, a day later, and the start of the fingerprint horizon then.
  const SECOND_AT = toEpochMs(NOW + DAY);
  const SECOND_HORIZON = toEpochMs(SECOND_AT - HORIZON_DAYS * DAY);
  let clock: FixedClock;
  let source: Database;
  let target: Database;

  beforeEach(async () => {
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    const made = await createTestDatabase();
    onTestFinished(made.close);
    const restored = await createTestDatabase();
    onTestFinished(restored.close);
    source = made.db;
    target = restored.db;
    await withAccount(target);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] is null while the installation has never been restored', async () => {
    await expect(restoreSummary(target)).resolves.toBeNull();
  });

  it.each([
    ['older than the fingerprint horizon', SECOND_HORIZON - 1, true],
    ['made as the horizon starts', SECOND_HORIZON, false],
  ])('[TRV-53] [CL-TRV-06] gives the last restore, of a backup %s', async (_when, at, older) => {
    await restore(target, await packed(source, 'manual', toEpochMs(NOW - 2 * DAY)), steps());
    clock.advance(DAY);
    // Two reports that the archive brings back: one earlier, and one of the same instant
    // as the restore that follows, which a larger identifier tells apart.
    await source.insert(restoreReports).values(
      [toEpochMs(NOW - 2 * DAY), SECOND_AT].map((restoredAt) => ({
        restoredAt: new Date(restoredAt),
        backupCreatedAt: new Date(NOW - 3 * DAY),
        sourceKind: 'full_export' as const,
        tableCounts: Object.fromEntries(SHOWN_TABLES.map((table) => [table, 0])),
        playersDeletedAgain: 0,
        eventsWithdrawnAgain: 0,
        ledgerCarriedOver: true,
        olderThanHorizon: false,
        consistencyCheckPassed: true,
      })),
    );
    await restore(target, await packed(source, 'weekly', toEpochMs(at)), steps());

    await expect(target.$count(restoreReports)).resolves.toBe(3);
    await expect(restoreSummary(target)).resolves.toMatchObject({
      restoredAt: SECOND_AT,
      backupCreatedAt: at,
      sourceKind: 'backup',
      olderThanHorizon: older,
      horizonStart: SECOND_HORIZON,
    });
  });
});

describe('purgeRestoreReports', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const RETENTION_DAYS = 90;
  const CUTOFF = toEpochMs(NOW - RETENTION_DAYS * DAY);

  it('[TRV-53] [CL-TRV-06] deletes the reports older than the retention, with the events they listed, and keeps the one at the cutoff', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const profiled = await profiledPlayer(db);
    const reports = await db
      .insert(restoreReports)
      .values(
        [CUTOFF - 1, CUTOFF].map((at) => ({
          restoredAt: new Date(at),
          backupCreatedAt: new Date(at - DAY),
          sourceKind: 'full_export' as const,
          tableCounts: {},
          playersDeletedAgain: 0,
          eventsWithdrawnAgain: 0,
          ledgerCarriedOver: true,
          olderThanHorizon: false,
          consistencyCheckPassed: true,
        })),
      )
      .returning({ id: restoreReports.id });
    await db
      .insert(restoreReportEvents)
      .values(
        reports.map(({ id }) => ({ restoreReportId: id, playerEventId: firstEvent(profiled) })),
      );

    const deleted = await db.transaction(async (tx) =>
      purgeRestoreReports(tx, { now: NOW, retentionDays: RETENTION_DAYS }),
    );

    expect(deleted).toBe(1);
    await expect(db.select({ id: restoreReports.id }).from(restoreReports)).resolves.toStrictEqual([
      { id: reports[1]?.id },
    ]);
    await expect(
      db.select({ id: restoreReportEvents.restoreReportId }).from(restoreReportEvents),
    ).resolves.toStrictEqual([{ id: reports[1]?.id }]);
  });
});
