import 'server-only';

import { coverage, get, proposedSupplements } from '@/lib/backtests';
import { fetchProgress } from '@/lib/games';
import { history, remainingRefusals } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { nextAvailableAt } from '@/lib/quotas';
import { isRecalculating } from '@/lib/sensitivity';
import { now, userDay } from '@/lib/time';

import type { RequestType, SupplementOffer, UncoveredType } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ImportTally, RemainingRefusal } from '@/lib/imports';
import type { IsoDate } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';

/**
 * A type that the request asked, still validated, with the address of its sheet (IHM-17) and
 * the period that this import covers, or null.
 */
export type SummaryType = Readonly<{
  eventTypeId: string;
  name: string;
  path: Route<`/types/${string}`>;
  covered: Readonly<{ startOn: IsoDate; endOn: IsoDate }> | null;
}>;

/** A type of the supplement, with the address of its sheet (IHM-17). */
type SupplementType = UncoveredType & Readonly<{ path: Route<`/types/${string}`> }>;

/** What the supplement offers: its creation, or the request to do to update or to wait for (CL-BKT-26). */
export type SummaryOffer =
  | Readonly<{ action: 'create' }>
  | Readonly<{ action: 'update' | 'wait'; reference: string; path: Route<`/backtests/${string}`> }>;

/** How far the statistics of the player are (IHM-30, STA-41). */
export type SummaryStatistics =
  | Readonly<{ kind: 'not_configured' }>
  | Readonly<{ kind: 'no_season_known' }>
  | Readonly<{
      kind: 'in_progress';
      seasonsRead: number;
      seasonsTotal: number;
      /** Null while no quota is entered. */
      estimatedEndAt: EpochMs | null;
      /** When a quota holds the source back, the instant at which it resumes; null otherwise. */
      resumesAt: EpochMs | null;
    }>
  | Readonly<{ kind: 'finished'; seasonsTotal: number }>;

/** Everything that the summary of a saved import shows, as plain data (IMP-35, IHM-30). */
export type ImportSummary = Readonly<{
  importId: number;
  sequenceNumber: number;
  player: Readonly<{ id: string; displayName: string; path: Route<`/players/${string}`> }>;
  /** The tally of this import; `added` counts the events added with a warning too. */
  tally: ImportTally;
  types: readonly SummaryType[];
  /** The supplement named after this import, or null. */
  supplement: Readonly<{ types: readonly SupplementType[]; offer: SummaryOffer }> | null;
  /** Empty when nothing was refused, and when a later import of the request replaced the refusals. */
  remainingRefusals: readonly RemainingRefusal[];
  statistics: SummaryStatistics;
  /** Whether a recalculation that touches the player or a requested type waits or runs. */
  isRecalculating: boolean;
  /** The owner's day of the read, on which a supplement accepted now would end. */
  day: IsoDate;
}>;

/** The import to read, by its player. */
type PlayerImport = Readonly<{ playerId: string; importId: number }>;

/**
 * The `requested` types that are still validated, each with the period that the import
 * brought: a type withdrawn since has no coverage to read, so it is left out.
 */
async function typesOf(
  db: Database,
  { playerId, importId }: PlayerImport,
  requested: readonly RequestType[],
): Promise<readonly SummaryType[]> {
  const entries = await coverage(db, playerId);
  return requested.flatMap(({ eventTypeId, name }) => {
    const entry = entries.find((one) => one.eventTypeId === eventTypeId);
    if (entry === undefined) {
      return [];
    }
    const period = entry.coveredPeriods.find((one) => one.importId === importId);
    const covered = period === undefined ? null : { startOn: period.startOn, endOn: period.endOn };
    return { eventTypeId, name, path: paths.typeSheet(eventTypeId), covered };
  });
}

function summaryOffer(offer: SupplementOffer): SummaryOffer {
  return offer.action === 'create'
    ? { action: 'create' }
    : {
        action: offer.action,
        reference: offer.request.reference,
        path: paths.request(offer.request.id),
      };
}

/** The supplement proposed after this import, and no other proposal of the player (BKT-06, CL-BKT-07). */
async function supplementOf(
  db: Database,
  { playerId, importId }: PlayerImport,
): Promise<ImportSummary['supplement']> {
  const proposals = await proposedSupplements(db, { playerId });
  const named = proposals.find(
    (one) => one.proposal === 'incomplete_import' && one.importId === importId,
  );
  if (named?.proposal !== 'incomplete_import') {
    return null;
  }
  const types = named.types.map((type) => ({ ...type, path: paths.typeSheet(type.eventType.id) }));
  return { types, offer: summaryOffer(named.offer) };
}

/**
 * The instant at which the statistics source resumes, while a quota holds it back until a
 * known reset (CL-STA-15). A source that nothing holds back answers the clock as it reads
 * it, so the clock is read again after the answer, which is then no later.
 */
async function resumptionOf(db: Database): Promise<EpochMs | null> {
  const availableAt = await nextAvailableAt(db, 'statsSource');
  return availableAt !== null && availableAt > now() ? availableAt : null;
}

/** How far the player's statistics are; a player without a known season is never "finished" (STA-41). */
async function statisticsOf(db: Database, playerId: string): Promise<SummaryStatistics> {
  const progress = await fetchProgress(db, playerId);
  if (!progress.ok) {
    return { kind: 'not_configured' };
  }
  const { seasonsRead, seasonsTotal, isFinished, estimatedEndAt } = progress.value;
  if (seasonsTotal === 0) {
    return { kind: 'no_season_known' };
  }
  if (isFinished) {
    return { kind: 'finished', seasonsTotal };
  }
  const resumesAt = await resumptionOf(db);
  return { kind: 'in_progress', seasonsRead, seasonsTotal, estimatedEndAt, resumesAt };
}

/** Whether a recalculation touches the player or one of the `requested` types (SEN-36). */
async function isCalculating(
  db: Database,
  playerId: string,
  requested: readonly RequestType[],
): Promise<boolean> {
  const answers = await Promise.all(
    requested.map(async ({ eventTypeId }) => isRecalculating(db, playerId, eventTypeId)),
  );
  return answers.includes(true);
}

/**
 * The summary of the saved import `importId` of the request `requestId` (IMP-35, IHM-30,
 * IMP-24, BKT-06, STA-41), read at `at` in the owner's zone, or null when that request has
 * no such import: the tally of this import; the period that it covers for each type that the
 * request asked and that is still validated; the supplement named after it; the remaining
 * refusals, those of the request's last import only, so none once a later one replaced them
 * (CL-IMP-24); how far the statistics are; and whether a recalculation waits or runs. It
 * writes nothing.
 */
export async function importSummary(
  db: Database,
  { requestId, importId }: Readonly<{ requestId: number; importId: number }>,
  { at, timeZone }: Readonly<{ at: EpochMs; timeZone: string }>,
): Promise<ImportSummary | null> {
  const request = await get(db, requestId, at);
  if (request === null) {
    return null;
  }
  const { id: playerId, displayName } = request.player;
  const imports = await history(db, playerId);
  // The imports of the request, the last one first, as its remaining refusals read them.
  const ofRequest = imports.filter((entry) => entry.backtestRequestId === requestId);
  const saved = ofRequest.find((entry) => entry.importId === importId);
  if (saved === undefined) {
    return null;
  }
  const isLast = ofRequest[0] === saved;
  const requested = request.types.filter((type) => type.isRequested);
  const target = { playerId, importId };
  const [types, supplement, refusals, statistics, calculating] = await Promise.all([
    typesOf(db, target, requested),
    supplementOf(db, target),
    isLast ? remainingRefusals(db, requestId) : [],
    statisticsOf(db, playerId),
    isCalculating(db, playerId, requested),
  ]);
  return {
    importId,
    sequenceNumber: saved.sequenceNumber,
    player: { id: playerId, displayName, path: paths.player(playerId) },
    tally: saved.tally,
    types,
    supplement,
    remainingRefusals: refusals,
    statistics,
    isRecalculating: calculating,
    day: userDay(at, timeZone),
  };
}
