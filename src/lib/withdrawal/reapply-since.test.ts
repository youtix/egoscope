import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { exportAll, restore, restoreSummary } from '@/lib/backups';
import { accounts, createTestDatabase, events, serveTestDatabase } from '@/lib/db';
import { copyLedger } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { reapplyLedger } from './reapply';
import { withdrawEvent } from './withdraw';

import type { ArchiveManifest, LedgerReapplied } from '@/lib/backups';
import type { Database } from '@/lib/db';
import type { PlayerRow } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

// 1 December 2026, 09:00 UTC: the instant of the first withdrawal of a test.
const T = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY_MS = 86_400_000;
// The margin of CL-DSN-07, written as a number of its own, so that a changed margin fails.
const MARGIN_MS = 3_600_000;
// The day of the events of the cases.
const DAY = '2024-01-15';
const NOTHING: LedgerReapplied = {
  playersDeletedAgain: 0,
  eventsWithdrawnAgain: 0,
  eventsToCheck: [],
};

/** A database of the test's own with the media storm type, on the clock T. */
async function world() {
  const clock = fixedClock(T);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  await insertEventType(created.db);
  return { ...created, clock };
}

/** The invented player `p01` with an imported request, and what writes an event of theirs. */
async function followed(db: Database) {
  const player = await insertPlayer(db, { source: 'p01' });
  const request = await insertRequest(db, { playerId: player.id });
  const { id: originImportId } = await insertImport(db, { request });
  const historicalOn = async (referenceDateOn: string) =>
    insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId,
      overrides: { referenceDateOn },
    });
  return { player, historicalOn };
}

/** The identifiers of the events that `db` holds. */
async function heldBy(db: Database): Promise<readonly number[]> {
  const held = await db.select({ id: events.id }).from(events).orderBy(asc(events.id));
  return held.map(({ id }) => id);
}

/** Records the fingerprint of a withdrawn media storm of `player` on the day `day`. */
async function fingerprint(db: Database, player: PlayerRow, day: string): Promise<void> {
  const withdrawn = { playerId: player.id, eventTypeId: MEDIA_STORM, reference: toIsoDate(day) };
  await insertWithdrawalFingerprint(db, withdrawn);
}

/** What the step answers for a backup made at `exportedAt`. */
async function reapplied(db: Database, exportedAt: number): Promise<LedgerReapplied> {
  const backup: ArchiveManifest = {
    exportedAt: toEpochMs(exportedAt),
    withdrawnEventCount: 0,
    backupKind: 'weekly',
    identitySequences: {},
  };
  return db.transaction(async (tx) => reapplyLedger(tx, backup));
}

/** Two media storms of one player on one day, the first of them withdrawn at T. */
async function twins() {
  const { db, close, clock } = await world();
  onTestFinished(serveTestDatabase({ db, close }));
  await db.insert(accounts).values({
    passwordHash: 'scrypt$hash',
    passwordStatus: 'chosen',
    initialPasswordFingerprint: 'scrypt$fingerprint',
  });
  const { historicalOn } = await followed(db);
  const [first, second] = [await historicalOn(DAY), await historicalOn(DAY)];
  await withdrawEvent(db, first.id);
  return { db, clock, second };
}

/**
 * Exports `db` a day after the clock's instant, then, a day later, does `meanwhile` and
 * restores that export; answers what the restore answered.
 */
async function restoredFromExport(
  { db, clock }: Readonly<{ db: Database; clock: FixedClock }>,
  meanwhile?: () => Promise<unknown>,
) {
  clock.advance(DAY_MS);
  const download = await exportAll();
  const body = download.ok ? download.value.body : null;
  const file = new Uint8Array(await new Response(body).arrayBuffer());
  clock.advance(DAY_MS);
  await meanwhile?.();
  return restore(db, file, { previous: null, copyLedger, reapplyLedger });
}

const RESTORED = ok({ accountCreated: false, failedChecks: [] });

describe('reapplyLedger, since the backup', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-53] [CL-TRV-06] keeps the twin of an event withdrawn before the backup, withdraws nothing again and lists nothing', async () => {
    const before = await twins();

    await expect(restoredFromExport(before)).resolves.toStrictEqual(RESTORED);

    await expect(heldBy(before.db)).resolves.toStrictEqual([before.second.id]);
    await expect(restoreSummary(before.db)).resolves.toMatchObject({
      eventsWithdrawnAgain: 0,
      eventsToCheck: [],
      consistencyCheckPassed: true,
    });
  });

  it('[TRV-53] [CL-TRV-06] [CL-DSN-07] withdraws the twin again when the owner withdrew it after the backup', async () => {
    const before = await twins();

    const done = await restoredFromExport(before, async () =>
      withdrawEvent(before.db, before.second.id),
    );

    expect(done).toStrictEqual(RESTORED);
    await expect(heldBy(before.db)).resolves.toStrictEqual([]);
    await expect(restoreSummary(before.db)).resolves.toMatchObject({
      eventsWithdrawnAgain: 1,
      eventsToCheck: [],
      consistencyCheckPassed: true,
    });
  });

  it('[CL-TRV-06] [CL-DSN-07] re-applies a fingerprint recorded one millisecond less than the margin before the backup, and leaves one recorded exactly the margin before it', async () => {
    const { db } = await world();
    const { player, historicalOn } = await followed(db);
    const { id } = await historicalOn(DAY);
    await fingerprint(db, player, DAY);

    await expect(reapplied(db, T + MARGIN_MS)).resolves.toStrictEqual(NOTHING);
    await expect(heldBy(db)).resolves.toStrictEqual([id]);

    await expect(reapplied(db, T + MARGIN_MS - 1)).resolves.toStrictEqual({
      ...NOTHING,
      eventsWithdrawnAgain: 1,
    });
    await expect(heldBy(db)).resolves.toStrictEqual([]);
  });

  it('[CL-TRV-06] lists no event within the window of a fingerprint older than the backup, and lists it for a recent one', async () => {
    const { db } = await world();
    const { player, historicalOn } = await followed(db);
    const { id } = await historicalOn('2024-01-16');
    await fingerprint(db, player, DAY);

    await expect(reapplied(db, T + MARGIN_MS)).resolves.toStrictEqual(NOTHING);
    await expect(reapplied(db, T + MARGIN_MS - 1)).resolves.toStrictEqual({
      ...NOTHING,
      eventsToCheck: [id],
    });
    await expect(heldBy(db)).resolves.toStrictEqual([id]);
  });

  it('[CL-TRV-06] lists, and does not withdraw, an event on the day of an older fingerprint and within the window of a recent one', async () => {
    const { db, clock } = await world();
    const { player, historicalOn } = await followed(db);
    const { id } = await historicalOn(DAY);
    await fingerprint(db, player, DAY);
    clock.advance(2 * DAY_MS);
    await fingerprint(db, player, '2024-01-16');

    await expect(reapplied(db, T + DAY_MS)).resolves.toStrictEqual({
      ...NOTHING,
      eventsToCheck: [id],
    });

    await expect(heldBy(db)).resolves.toStrictEqual([id]);
  });
});
