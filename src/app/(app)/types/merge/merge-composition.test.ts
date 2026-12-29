import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestCoveragePeriods,
  createTestDatabase,
  events,
  eventTypes,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  transaction,
  typeSheetVersions,
} from '@/lib/db';
import { checklistFor } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { mergeWithCoverage } from './merge-composition';

import type { Database } from '@/lib/db';
import type { recordProposedSupplements, TypeMerge } from '@/lib/taxonomy';
import type { LeaguePlayer, TypePeriod } from '@/lib/testing';

// The real record of the supplements, watched, so that a test makes this last write fail.
const harness = vi.hoisted(() => ({
  recordProposedSupplements: vi.fn<typeof recordProposedSupplements>(),
}));
vi.mock(import('@/lib/taxonomy'), async (importOriginal) => {
  const original = await importOriginal();
  harness.recordProposedSupplements.mockImplementation(original.recordProposedSupplements);
  return { ...original, recordProposedSupplements: harness.recordProposedSupplements };
});

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const RIFT = 'locker-room-rift';
const FEUD = 'public-feud';
const STANDOFF = 'contract-standoff';
// The survivor's periods, and the absorbed type's, whose days in common a merge keeps.
const RIFT_PERIOD = { startOn: '2023-10-24', endOn: '2025-06-30' };
const FEUD_PERIOD = { startOn: '2024-07-01', endOn: '2026-11-08' };
const COMMON_PERIOD = { startOn: '2024-07-01', endOn: '2025-06-30' };
const SHEET = {
  name: 'Public rift',
  definition: 'A quarrel of the player with his team or in public.',
  inclusionCriteria: 'Two outlets report it.',
  exclusionCriteria: 'A joke.',
  datingRule: 'The day of the first article.',
  genericExample: 'A player answers his coach in the press.',
  documentationDifficulty: 'medium',
} as const;

/** A database of the test's own, served as the process database, which `transaction()` opens. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

const covers = (eventTypeId: string, period: Omit<TypePeriod, 'eventTypeId'>): TypePeriod => ({
  eventTypeId,
  ...period,
});

/** The player `source`, whose import covered `covered`, and that import. */
async function profiled(db: Database, source: LeaguePlayer, covered: readonly TypePeriod[]) {
  const player = await insertPlayer(db, { source });
  const request = await insertRequest(db, { playerId: player.id, types: covered });
  const imported = await insertImport(db, { request, covered });
  return { player, imported };
}

/**
 * Two validated types, the rift and the feud, and three profiled players: the first covered
 * for both types, over days that overlap; the second and the third for the rift alone, the
 * second with a request to do. The first has two events of the rift and one of the feud, and
 * one of a third type, to requalify before any merge.
 */
async function seed(db: Database) {
  const rift = await insertEventType(db, { id: RIFT, name: 'Locker room rift' });
  const feud = await insertEventType(db, { id: FEUD, name: 'Public feud' });
  const both = await profiled(db, 'p01', [covers(RIFT, RIFT_PERIOD), covers(FEUD, FEUD_PERIOD)]);
  const waiting = await profiled(db, 'p02', [covers(RIFT, RIFT_PERIOD)]);
  await insertRequest(db, {
    playerId: waiting.player.id,
    types: [covers(RIFT, RIFT_PERIOD)],
  });
  await profiled(db, 'p03', [covers(RIFT, RIFT_PERIOD)]);
  await insertEventType(db, { id: STANDOFF, name: 'Contract standoff' });
  for (const [eventTypeId, typeLinkMark] of [
    [RIFT, null],
    [RIFT, null],
    [FEUD, null],
    [STANDOFF, 'to_requalify'],
  ] as const) {
    await insertHistoricalEvent(db, {
      playerId: both.player.id,
      originImportId: both.imported.id,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, typeLinkMark },
    });
  }
  const request: TypeMerge = {
    survivor: { typeId: RIFT, expectedVersion: rift.rowVersion },
    absorbed: [{ typeId: FEUD, expectedVersion: feud.rowVersion }],
    sheet: SHEET,
    confirmed: checklistFor({ calendarDerivation: null }),
    coverage: { coversUnion: true, coversMore: false },
  };
  return { request, playerId: both.player.id };
}

/** The merge of `request`, in a transaction of the served database. */
const run = async (request: TypeMerge) => transaction(async (tx) => mergeWithCoverage(tx, request));

/** The versions of the surviving type, the first one first. */
const versionsOf = async (db: Database) =>
  db
    .select({
      number: typeSheetVersions.versionNumber,
      kind: typeSheetVersions.kind,
      coversUnion: typeSheetVersions.mergeCoversUnion,
      isBroadening: typeSheetVersions.isBroadening,
      supplements: typeSheetVersions.supplementaryRequestsProposedCount,
    })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.eventTypeId, RIFT))
    .orderBy(asc(typeSheetVersions.versionNumber));

/** Every row that a merge writes, or that a refused one leaves. */
async function rowsOf(db: Database) {
  return {
    types: await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
    versions: await db.select().from(typeSheetVersions).orderBy(asc(typeSheetVersions.id)),
    coverage: await db
      .select()
      .from(backtestCoveragePeriods)
      .orderBy(asc(backtestCoveragePeriods.id)),
    events: await db.select().from(events).orderBy(asc(events.id)),
    jobs: await db.select().from(recalculationJobs),
    journal: await db.select().from(journalEntries),
  };
}

describe('mergeWithCoverage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TAX-27] [CL-BKT-06] leaves the surviving type the days covered for both types, under its version before the merge, and the absorbed type its own', async () => {
    const db = await servedDatabase();
    const { request, playerId } = await seed(db);

    await expect(run(request)).resolves.toMatchObject({ ok: true });

    const periods = await db
      .select({
        playerId: backtestCoveragePeriods.playerId,
        typeId: backtestCoveragePeriods.eventTypeId,
        startOn: backtestCoveragePeriods.startOn,
        endOn: backtestCoveragePeriods.endOn,
        version: backtestCoveragePeriods.sheetVersionNumber,
        origin: backtestCoveragePeriods.origin,
      })
      .from(backtestCoveragePeriods)
      .orderBy(asc(backtestCoveragePeriods.eventTypeId));
    expect(periods).toStrictEqual([
      { playerId, typeId: RIFT, ...COMMON_PERIOD, version: 1, origin: 'merge' },
      { playerId, typeId: FEUD, ...FEUD_PERIOD, version: 1, origin: 'import' },
    ]);
  });

  // The coverage of every player includes the surviving type until the inheritance: counted before
  // it, the supplements of a merge that does not broaden the type would be none.
  it.each([
    { coversUnion: true, coversMore: false, supplements: 2, toReview: null },
    { coversUnion: false, coversMore: false, supplements: 2, toReview: 3 },
    { coversUnion: true, coversMore: true, supplements: 3, toReview: null },
    { coversUnion: false, coversMore: true, supplements: 3, toReview: 3 },
  ])(
    '[TAX-26] [TAX-24] [TAX-25] [CL-TAX-08] records $supplements supplements on the merge version, that of a player with a request to do included, and counts $toReview events to review, when it covers the union: $coversUnion, and more: $coversMore',
    async ({ coversUnion, coversMore, supplements, toReview }) => {
      const db = await servedDatabase();
      const { request } = await seed(db);

      const result = await run({ ...request, coverage: { coversUnion, coversMore } });

      expect(result).toMatchObject({
        ok: true,
        value: {
          merged: { version: { versionNumber: 2 }, absorbedTypeIds: [FEUD] },
          supplementCount: supplements,
          eventsToReview: toReview,
        },
      });
      await expect(versionsOf(db)).resolves.toStrictEqual([
        { number: 1, kind: 'validation', coversUnion: null, isBroadening: false, supplements: 0 },
        { number: 2, kind: 'merge', coversUnion, isBroadening: coversMore, supplements },
      ]);
    },
  );

  it('[TAX-27] writes nothing when the merge is refused, and answers its refusal', async () => {
    const db = await servedDatabase();
    const { request } = await seed(db);
    const before = await rowsOf(db);

    const result = await run({ ...request, confirmed: [] });

    expect(result).toMatchObject({ ok: false, error: { kind: 'unconfirmed_points' } });
    await expect(rowsOf(db)).resolves.toStrictEqual(before);
  });

  it('[TAX-27] [TAX-26] leaves nothing of the merge when a later step fails', async () => {
    const db = await servedDatabase();
    const { request } = await seed(db);
    const before = await rowsOf(db);
    harness.recordProposedSupplements.mockRejectedValueOnce(new Error('The record failed.'));

    await expect(run(request)).rejects.toThrow('The record failed.');

    await expect(rowsOf(db)).resolves.toStrictEqual(before);
  });
});
