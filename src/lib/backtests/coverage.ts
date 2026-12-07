// A player's backtest coverage (backtest-and-import.md section 1.4): what each saved
// import adds to it and to its request's status, and the reads that say what it holds
// per research type and whether the player is profiled; what a merge or a split of types
// carries over sits in coverage-inheritance.ts. The rules on counting periods and first
// uncovered days are the engine's (CL-BKT-05); dates are calendar dates written
// YYYY-MM-DD, compared as written (CL-IMP-09).
import 'server-only';

import { and, asc, eq, ne, sql } from 'drizzle-orm';

import { backtestCoveragePeriods, backtestRequests, backtestRequestTypes, imports } from '@/lib/db';
import { firstNbaGame } from '@/lib/games';
import { firstUncoveredOn, isTypeCovered, isTypeSupplementNeeded } from '@/lib/stats-engine';
import { broadeningVersions, handledByCalendarList, validatedSheets } from '@/lib/taxonomy';
import { toEpochMs } from '@/lib/time';

import type { BacktestCoveragePeriodRow, NewBacktestCoveragePeriodRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { IsoDate, RetainedPeriod, TypeCoverage } from '@/lib/stats-engine';
import type { TypeRef } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/** Where a covered period comes from: an import, or the merge or split of its type (CL-BKT-06). */
export type CoverageOrigin = BacktestCoveragePeriodRow['origin'];

/** What the save of an import hands over, inside its transaction (IMP-10, IMP-30). */
export type SavedImport = Readonly<{
  /** The import row that the save has just written. */
  importId: number;
  /** The coverage the import retained, each type's period as the engine computed it (IMP-10). */
  retainedPeriods: readonly RetainedPeriod[];
  /** Whether the owner confirmed importing a result for a canceled request (IMP-08). */
  isCanceledRequestConfirmed: boolean;
}>;

/**
 * Why an import's coverage is not recorded: a retained period of a calendar-derived type,
 * which no coverage holds (CL-BKT-03), or a canceled request whose import the owner has
 * not confirmed (BKT-13, IMP-08).
 */
export type ImportRecordRefusal = 'calendar_derived_type' | 'canceled_request_not_confirmed';

/** A period of a player's coverage of one type, both days included (BKT-10, CL-BKT-06). */
export type CoveragePeriod = Readonly<{
  startOn: IsoDate;
  endOn: IsoDate;
  sheetVersionNumber: number;
  origin: CoverageOrigin;
  /** The import that brought it; null for a period that a merge or a split carried over. */
  importId: number | null;
  /** The import's instant, or the merge's or split's. */
  recordedAt: EpochMs;
}>;

/** A player's coverage of one research type and what it derives (BKT-10, CL-BKT-05). */
export type TypeCoverageEntry = Readonly<{
  eventTypeId: string;
  name: string;
  /** Its covered periods, by start day, then in the order they were recorded. */
  coveredPeriods: readonly CoveragePeriod[];
  /** Whether the coverage includes the type: one period at least, whatever its version. */
  isIncluded: boolean;
  /** Included, but only under versions older than its latest broadening version. */
  isCoveredUnderEarlierVersion: boolean;
  /** The first day of his career that no counting period holds; null while unknown. */
  firstUncoveredOn: IsoDate | null;
}>;

/**
 * The import with its player, its instant and its request's status, or a bug. The
 * request's row stays locked until the transaction ends, so that a cancellation cannot
 * slip in between this read and the move to imported.
 */
async function importOf(tx: Transaction, importId: number) {
  const [row] = await tx
    .select({
      playerId: imports.playerId,
      requestId: imports.backtestRequestId,
      importedAt: imports.importedAt,
      status: backtestRequests.status,
    })
    .from(imports)
    .innerJoin(backtestRequests, eq(backtestRequests.id, imports.backtestRequestId))
    .where(eq(imports.id, importId))
    .for('update', { of: backtestRequests });
  if (row === undefined) {
    throw new Error(`recordImport: no import ${String(importId)}`);
  }
  return row;
}

async function hasCalendarType(
  tx: Transaction,
  periods: readonly RetainedPeriod[],
): Promise<boolean> {
  const calendarTypes = await handledByCalendarList(tx);
  const calendarIds = new Set(calendarTypes.map((type) => type.id));
  return periods.some((period) => calendarIds.has(period.eventTypeId));
}

/** The sheet version of each type of the request, that of its prompt (BKT-10, IMP-30). */
async function requestVersions(
  tx: Transaction,
  requestId: number,
): Promise<ReadonlyMap<string, number>> {
  const rows = await tx
    .select({
      eventTypeId: backtestRequestTypes.eventTypeId,
      version: backtestRequestTypes.sheetVersionNumber,
    })
    .from(backtestRequestTypes)
    .where(eq(backtestRequestTypes.backtestRequestId, requestId));
  return new Map(rows.map((row) => [row.eventTypeId, row.version]));
}

/**
 * Writes covered periods, when there are any, since an insert needs one at least: those
 * of an import or of a merge or a split (BKT-10, CL-BKT-06).
 */
export async function insertPeriods(
  tx: Transaction,
  rows: readonly NewBacktestCoveragePeriodRow[],
): Promise<void> {
  if (rows.length > 0) {
    await tx.insert(backtestCoveragePeriods).values([...rows]);
  }
}

/**
 * Records, inside the save's transaction, what a saved import adds (BKT-10, BKT-13,
 * IMP-30, CL-BKT-20): each retained period, under the sheet version that the request's
 * prompt gave its type, with the import and its instant, added to the player's coverage
 * whatever the request, since coverage is a union per player and type; and the request
 * imported at the import's instant, from to do, or from canceled once the owner
 * confirmed it (IMP-08), its cancellation kept, while an imported request stays as it
 * is, `imported` being final. Refuses a calendar-derived type, which no coverage holds
 * (CL-BKT-03), and writes nothing then. Throws for an unknown import or a type its
 * request does not plan, which the import never retains.
 */
export async function recordImport(
  tx: Transaction,
  saved: SavedImport,
): Promise<{ ok: true } | { ok: false; error: ImportRecordRefusal }> {
  const imported = await importOf(tx, saved.importId);
  if (imported.status === 'canceled' && !saved.isCanceledRequestConfirmed) {
    return { ok: false, error: 'canceled_request_not_confirmed' };
  }
  if (await hasCalendarType(tx, saved.retainedPeriods)) {
    return { ok: false, error: 'calendar_derived_type' };
  }
  const versions = await requestVersions(tx, imported.requestId);
  const rows = saved.retainedPeriods.map((period) => {
    const sheetVersionNumber = versions.get(period.eventTypeId);
    if (sheetVersionNumber === undefined) {
      throw new Error(`recordImport: the request does not plan ${period.eventTypeId}`);
    }
    return {
      playerId: imported.playerId,
      eventTypeId: period.eventTypeId,
      startOn: period.startOn,
      endOn: period.endOn,
      sheetVersionNumber,
      origin: 'import',
      importId: saved.importId,
      recordedAt: imported.importedAt,
    } as const;
  });
  await insertPeriods(tx, rows);
  await tx
    .update(backtestRequests)
    .set({
      status: 'imported',
      importedAt: imported.importedAt,
      rowVersion: sql`${backtestRequests.rowVersion} + 1`,
    })
    .where(
      and(eq(backtestRequests.id, imported.requestId), ne(backtestRequests.status, 'imported')),
    );
  return { ok: true };
}

/**
 * Whether the player is profiled, "already processed": one saved import at least, even
 * of an empty result; with none he has no backtest yet (BKT-10, H-VUE-02).
 */
export async function isProfiled(db: Reader, playerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: imports.id })
    .from(imports)
    .where(eq(imports.playerId, playerId))
    .limit(1);
  return row !== undefined;
}

/**
 * The latest of a type's broadening versions, given in ascending order as
 * `broadeningVersions` reads them, a merge's or a split's included; `undefined` for a type
 * with none (CL-BKT-05 rule 1, CL-BKT-06).
 */
export function latestOf(versions: readonly number[] | undefined): number | undefined {
  return versions?.at(-1);
}

/** A covered period as the reads give it. */
function coveragePeriod(row: BacktestCoveragePeriodRow): CoveragePeriod {
  return {
    startOn: row.startOn,
    endOn: row.endOn,
    sheetVersionNumber: row.sheetVersionNumber,
    origin: row.origin,
    importId: row.importId,
    recordedAt: toEpochMs(row.recordedAt.getTime()),
  };
}

/** What every entry of a player's coverage is derived from. */
type PlayerRows = Readonly<{
  rows: readonly BacktestCoveragePeriodRow[];
  versions: ReadonlyMap<string, readonly number[]>;
  careerStart: IsoDate | undefined;
}>;

function typeEntry(type: TypeRef, { rows, versions, careerStart }: PlayerRows): TypeCoverageEntry {
  const coveredPeriods = rows
    .filter((row) => row.eventTypeId === type.id)
    .map((row) => coveragePeriod(row));
  const typeCoverage: TypeCoverage = {
    coveredPeriods,
    latestBroadeningVersion: latestOf(versions.get(type.id)),
  };
  const isIncluded = isTypeCovered(typeCoverage);
  return {
    eventTypeId: type.id,
    name: type.name,
    coveredPeriods,
    isIncluded,
    isCoveredUnderEarlierVersion: isIncluded && isTypeSupplementNeeded(typeCoverage),
    firstUncoveredOn: firstUncoveredOn(typeCoverage, careerStart) ?? null,
  };
}

/**
 * A player's coverage, one entry per validated research type in the order of the
 * taxonomy, a calendar-derived type never listed (BKT-10, CL-BKT-03, CL-BKT-05,
 * CL-BKT-06): each covered period with its import, date and sheet version; whether the
 * coverage includes the type, as soon as one period exists whatever its version, the
 * read of the routing (BKT-30), the profiles (SEN-46) and the alert sheet; whether it is
 * covered only under versions older than the type's latest broadening version; and the
 * first day of his career, from his first NBA game, that no counting period holds. The
 * types that a merge absorbed or a split replaced are withdrawn, so their periods stay
 * as history, never consulted.
 */
export async function coverage(
  db: Reader,
  playerId: string,
): Promise<readonly TypeCoverageEntry[]> {
  const types = await validatedSheets(db, 'import');
  const rows = await db
    .select()
    .from(backtestCoveragePeriods)
    .where(eq(backtestCoveragePeriods.playerId, playerId))
    .orderBy(asc(backtestCoveragePeriods.startOn), asc(backtestCoveragePeriods.id));
  // One read of the versions of the listed types that the player has a period for: a
  // withdrawn type keeps its periods as history, but no entry consults its versions.
  const coveredTypeIds = new Set(rows.map((row) => row.eventTypeId));
  const versions = await broadeningVersions(
    db,
    types.filter((type) => coveredTypeIds.has(type.id)).map((type) => type.id),
  );
  const firstGame = await firstNbaGame(db, playerId);
  const playerRows = { rows, versions, careerStart: firstGame?.firstNbaGameOn };
  return types.map((type) => typeEntry(type, playerRows));
}
