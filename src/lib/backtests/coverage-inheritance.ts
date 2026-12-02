// What a merge or a split of research types carries over of the players' backtest
// coverage (CL-BKT-06): the days that still count (CL-BKT-05 rule 1), joined and
// intersected as disjoint spans. Apart from coverage.ts only to keep each file within the
// size limits. Dates are calendar dates written YYYY-MM-DD, compared as written
// (CL-IMP-09).
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { backtestCoveragePeriods } from '@/lib/db';
import { countingPeriods } from '@/lib/stats-engine';
import { broadeningVersions } from '@/lib/taxonomy';
import { now } from '@/lib/time';

import { insertPeriods, latestOf } from './coverage';

import type { Transaction } from '@/lib/db';
import type { CoveredPeriod, IsoDate } from '@/lib/stats-engine';

/**
 * What a merge or a split of types hands over to the coverage (TAX-27, TAX-29,
 * CL-BKT-06): the surviving type, the types it absorbed and its version in force before
 * the merge; or the split type and the types born of it.
 */
export type CoverageInheritance =
  | Readonly<{
      kind: 'merge';
      survivorTypeId: string;
      absorbedTypeIds: readonly string[];
      survivorVersionBeforeMerge: number;
    }>
  | Readonly<{ kind: 'split'; originalTypeId: string; resultingTypeIds: readonly string[] }>;

type Merge = Extract<CoverageInheritance, { kind: 'merge' }>;
type Split = Extract<CoverageInheritance, { kind: 'split' }>;

/** Days of a type, both included. */
type Span = Readonly<{ startOn: IsoDate; endOn: IsoDate }>;

/** A stored period of a merged type, as the merge reads it. */
type MergedRow = CoveredPeriod & Readonly<{ id: number; playerId: string; eventTypeId: string }>;

// The version that a period a split type's children inherit is recorded under (CL-BKT-06).
const SPLIT_INHERITED_VERSION = 0;

const later = (left: IsoDate, right: IsoDate): IsoDate => (left > right ? left : right);
const earlier = (left: IsoDate, right: IsoDate): IsoDate => (left < right ? left : right);

/** The days of `spans`, sorted by start, as disjoint spans: overlapping ones joined. */
function union(spans: readonly Span[]): readonly Span[] {
  const joined: Span[] = [];
  for (const span of spans) {
    const last = joined.at(-1);
    if (last === undefined || span.startOn > last.endOn) {
      joined.push(span);
    } else {
      joined[joined.length - 1] = { startOn: last.startOn, endOn: later(last.endOn, span.endOn) };
    }
  }
  return joined;
}

/** The days that both lists of disjoint sorted spans hold, as disjoint sorted spans. */
function intersection(left: readonly Span[], right: readonly Span[]): readonly Span[] {
  const common: Span[] = [];
  for (const one of left) {
    for (const other of right) {
      const startOn = later(one.startOn, other.startOn);
      const endOn = earlier(one.endOn, other.endOn);
      if (startOn <= endOn) {
        common.push({ startOn, endOn });
      }
    }
  }
  return common;
}

/**
 * The rows that count for a type whose latest broadening version is `latest`, by the
 * engine's rule (CL-BKT-05 rule 1), in their order: the engine keeps the periods it is
 * given, so each one it keeps is one of `rows`.
 */
function counting<Row extends CoveredPeriod>(
  rows: readonly Row[],
  latest: number | undefined,
): readonly Row[] {
  const kept = new Set(countingPeriods({ coveredPeriods: rows, latestBroadeningVersion: latest }));
  return rows.filter((row) => kept.has(row));
}

/**
 * The counting rows of every merged type, by start day. The survivor's latest broadening
 * version is taken among its versions up to the one in force before the merge, since the
 * merge's own version may already be written; an absorbed type gets no version from it.
 */
async function countingMergedRows(tx: Transaction, merge: Merge): Promise<readonly MergedRow[]> {
  const mergedTypeIds = [merge.survivorTypeId, ...merge.absorbedTypeIds];
  const rows = await tx
    .select({
      id: backtestCoveragePeriods.id,
      playerId: backtestCoveragePeriods.playerId,
      eventTypeId: backtestCoveragePeriods.eventTypeId,
      startOn: backtestCoveragePeriods.startOn,
      endOn: backtestCoveragePeriods.endOn,
      sheetVersionNumber: backtestCoveragePeriods.sheetVersionNumber,
    })
    .from(backtestCoveragePeriods)
    .where(inArray(backtestCoveragePeriods.eventTypeId, mergedTypeIds))
    .orderBy(asc(backtestCoveragePeriods.startOn));
  const versions = await broadeningVersions(tx, mergedTypeIds);
  const latestFor = (typeId: string) => {
    const typeVersions = versions.get(typeId);
    return latestOf(
      typeId === merge.survivorTypeId
        ? typeVersions?.filter((version) => version <= merge.survivorVersionBeforeMerge)
        : typeVersions,
    );
  };
  return mergedTypeIds.flatMap((typeId) =>
    counting(
      rows.filter((row) => row.eventTypeId === typeId),
      latestFor(typeId),
    ),
  );
}

async function inheritMerge(tx: Transaction, merge: Merge): Promise<void> {
  const rows = await countingMergedRows(tx, merge);
  const recorded = {
    eventTypeId: merge.survivorTypeId,
    sheetVersionNumber: merge.survivorVersionBeforeMerge,
    origin: 'merge',
    importId: null,
    recordedAt: new Date(now()),
  } as const;
  const players = [...new Set(rows.map((row) => row.playerId))];
  const inherited = players.flatMap((playerId) => {
    const spansOf = (typeId: string) =>
      union(rows.filter((row) => row.playerId === playerId && row.eventTypeId === typeId));
    let common = spansOf(merge.survivorTypeId);
    for (const typeId of merge.absorbedTypeIds) {
      common = intersection(common, spansOf(typeId));
    }
    return common.map(({ startOn, endOn }) => ({ playerId, startOn, endOn, ...recorded }));
  });
  // The survivor's periods that had stopped counting stay, as history.
  const replaced = rows.filter((row) => row.eventTypeId === merge.survivorTypeId);
  await tx.delete(backtestCoveragePeriods).where(
    inArray(
      backtestCoveragePeriods.id,
      replaced.map((row) => row.id),
    ),
  );
  await insertPeriods(tx, inherited);
}

async function inheritSplit(tx: Transaction, split: Split): Promise<void> {
  const rows = await tx
    .select({
      playerId: backtestCoveragePeriods.playerId,
      startOn: backtestCoveragePeriods.startOn,
      endOn: backtestCoveragePeriods.endOn,
      sheetVersionNumber: backtestCoveragePeriods.sheetVersionNumber,
    })
    .from(backtestCoveragePeriods)
    .where(eq(backtestCoveragePeriods.eventTypeId, split.originalTypeId));
  const versions = await broadeningVersions(tx, [split.originalTypeId]);
  const carried = counting(rows, latestOf(versions.get(split.originalTypeId)));
  const recorded = {
    sheetVersionNumber: SPLIT_INHERITED_VERSION,
    origin: 'split',
    importId: null,
    recordedAt: new Date(now()),
  } as const;
  const inherited = split.resultingTypeIds.flatMap((eventTypeId) =>
    carried.map(({ playerId, startOn, endOn }) => ({
      playerId,
      startOn,
      endOn,
      ...recorded,
      eventTypeId,
    })),
  );
  await insertPeriods(tx, inherited);
}

/**
 * Carries the players' coverage over a merge or a split of types, inside the caller's
 * transaction, after `taxonomy.merge` or `taxonomy.split` (TAX-27, TAX-29, CL-BKT-06),
 * only the days that still count: a period counts for a type when its version is not
 * older than the type's latest broadening version, and every period of a type with none
 * (CL-BKT-05 rule 1). Merge: for each player, the surviving type's counting periods
 * become the days that count for every merged type, surviving and absorbed alike,
 * recorded under the survivor's version before the merge, so that a merge that broadened
 * the type stops them counting; for the survivor, the latest broadening version among its
 * versions up to that one decides, for an absorbed type its latest. The survivor's
 * periods that had stopped counting stay as they are, as history that keeps the type
 * included in his coverage (BKT-10), and so do the absorbed types' periods. Split: each
 * resulting type inherits the periods that count for the split type, under version 0,
 * before its version 1, the split type keeping all of its own. The periods carried over
 * are dated now and count for "coverage includes the type" like any other.
 */
export async function inheritCoverage(
  tx: Transaction,
  inheritance: CoverageInheritance,
): Promise<void> {
  await (inheritance.kind === 'merge'
    ? inheritMerge(tx, inheritance)
    : inheritSplit(tx, inheritance));
}
