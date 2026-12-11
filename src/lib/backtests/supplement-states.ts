// What the proposed supplements of supplements.ts are derived from, beside it for the size
// limits (BKT-05, BKT-06, CL-BKT-26): the profiled players that are not withdrawn, each
// with his coverage, his request to do and the plan of each of his imports' requests,
// and the research types with their broadening versions and last validation, read in a
// fixed number of queries whatever the number of players. Dates are calendar dates
// written YYYY-MM-DD.
import 'server-only';

import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import {
  backtestCoveragePeriods,
  backtestRequests,
  backtestRequestTypes,
  eventTypeStatusChanges,
  followedPlayers,
  imports,
  playerIndicators,
} from '@/lib/db';
import { statusGates } from '@/lib/players';
import { broadeningVersions, validatedSheets } from '@/lib/taxonomy';
import { toEpochMs } from '@/lib/time';

import type { Reader } from './request-reads';
import type { NewRequest, OpenRequest } from './request-write';
import type { CoveredResearchType, IsoDate } from '@/lib/stats-engine';
import type { EventTypeStatus, ValidatedSheet } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/** The player's request to do, with what decides whether its update would add a type. */
type RequestToDo = Readonly<{
  request: OpenRequest;
  createdAt: EpochMs;
  planned: ReadonlySet<string>;
}>;

/** A covered period of the player, as the engine counts it (CL-BKT-05 rule 1). */
type PlayerPeriod = CoveredResearchType['coveredPeriods'][number] &
  Readonly<{ eventTypeId: string }>;

/**
 * An import of the player: the last day its request planned, and the types it planned,
 * each with the version of its sheet that the request took.
 */
export type ImportPlan = Readonly<{
  importId: number;
  planEnd: IsoDate;
  planned: ReadonlyMap<string, number>;
}>;

/** A profiled player with everything his proposals are derived from. */
export type PlayerState = Readonly<{
  player: NewRequest['player'];
  periods: readonly PlayerPeriod[];
  toDo: RequestToDo | undefined;
  /** Every import of his, the latest first. */
  imports: readonly ImportPlan[];
}>;

/** A type's last move to validated: its instant, and the status it came from. */
type Validation = Readonly<{ at: EpochMs; from: EventTypeStatus | null }>;

/** What every player's proposals read of the taxonomy: the research types, in its order. */
export type ProposalContext = Readonly<{
  sheets: readonly ValidatedSheet[];
  broadening: ReadonlyMap<string, readonly number[]>;
  validations: ReadonlyMap<string, Validation>;
}>;

/**
 * The imports of the profiled players that are not withdrawn (BKT-10, C-8), by player
 * name, each player's latest first, with the creation day of their requests.
 */
async function profiledImports(db: Reader, playerId: string | undefined) {
  const rows = await db
    .select({
      id: followedPlayers.id,
      displayName: followedPlayers.displayName,
      status: followedPlayers.status,
      firstNbaGameOn: playerIndicators.firstNbaGameOn,
      importId: imports.id,
      requestId: imports.backtestRequestId,
      createdOn: backtestRequests.createdOn,
    })
    .from(followedPlayers)
    .innerJoin(imports, eq(imports.playerId, followedPlayers.id))
    .innerJoin(backtestRequests, eq(backtestRequests.id, imports.backtestRequestId))
    .leftJoin(playerIndicators, eq(playerIndicators.playerId, followedPlayers.id))
    .where(playerId === undefined ? undefined : eq(followedPlayers.id, playerId))
    .orderBy(
      asc(followedPlayers.displayNameNormalized),
      asc(followedPlayers.id),
      desc(imports.importedAt),
      desc(imports.id),
    );
  return rows.filter((row) => statusGates(row.status).manualBacktestRequests);
}

type ImportRow = Awaited<ReturnType<typeof profiledImports>>[number];

/** A profiled player, as his first import row gives him, with every import row of his. */
type Profiled = Readonly<{ player: ImportRow; imports: readonly ImportRow[] }>;

/** The import rows grouped by player, in the order of each player's first row. */
function byPlayer(rows: readonly ImportRow[]): readonly Profiled[] {
  const players = new Map<string, { player: ImportRow; imports: ImportRow[] }>();
  for (const row of rows) {
    const known = players.get(row.id);
    if (known === undefined) {
      players.set(row.id, { player: row, imports: [row] });
    } else {
      known.imports.push(row);
    }
  }
  return [...players.values()];
}

async function coveredPeriods(db: Reader, playerIds: readonly string[]) {
  return db
    .select({
      playerId: backtestCoveragePeriods.playerId,
      eventTypeId: backtestCoveragePeriods.eventTypeId,
      startOn: backtestCoveragePeriods.startOn,
      endOn: backtestCoveragePeriods.endOn,
      sheetVersionNumber: backtestCoveragePeriods.sheetVersionNumber,
    })
    .from(backtestCoveragePeriods)
    .where(inArray(backtestCoveragePeriods.playerId, [...playerIds]));
}

async function requestsToDo(db: Reader, playerIds: readonly string[]) {
  return db
    .select({
      id: backtestRequests.id,
      reference: backtestRequests.reference,
      playerId: backtestRequests.playerId,
      createdAt: backtestRequests.createdAt,
    })
    .from(backtestRequests)
    .where(
      and(inArray(backtestRequests.playerId, [...playerIds]), eq(backtestRequests.status, 'to_do')),
    );
}

async function plannedTypes(db: Reader, requestIds: readonly number[]) {
  return db
    .select({
      requestId: backtestRequestTypes.backtestRequestId,
      eventTypeId: backtestRequestTypes.eventTypeId,
      sheetVersionNumber: backtestRequestTypes.sheetVersionNumber,
      periodEndOn: backtestRequestTypes.periodEndOn,
    })
    .from(backtestRequestTypes)
    .where(inArray(backtestRequestTypes.backtestRequestId, [...requestIds]));
}

/** Each type's last move to validated, a validation or a reactivation (TAX-20, TAX-32). */
async function lastValidations(
  db: Reader,
  typeIds: readonly string[],
): Promise<ReadonlyMap<string, Validation>> {
  const rows = await db
    .select({
      eventTypeId: eventTypeStatusChanges.eventTypeId,
      at: eventTypeStatusChanges.changedAt,
      from: eventTypeStatusChanges.fromStatus,
    })
    .from(eventTypeStatusChanges)
    .where(inArray(eventTypeStatusChanges.eventTypeId, [...typeIds]))
    .orderBy(asc(eventTypeStatusChanges.changedAt), asc(eventTypeStatusChanges.id));
  // The later change of a type replaces the earlier one: the last change of a validated
  // type is its move to validated.
  return new Map(
    rows.map((row) => [row.eventTypeId, { at: toEpochMs(row.at.getTime()), from: row.from }]),
  );
}

type StateRows = Readonly<{
  periods: Awaited<ReturnType<typeof coveredPeriods>>;
  toDos: Awaited<ReturnType<typeof requestsToDo>>;
  planned: Awaited<ReturnType<typeof plannedTypes>>;
}>;

function toDoOf(playerId: string, rows: StateRows): RequestToDo | undefined {
  const toDo = rows.toDos.find((request) => request.playerId === playerId);
  if (toDo === undefined) {
    return undefined;
  }
  const planned = rows.planned.filter((type) => type.requestId === toDo.id);
  return {
    request: { id: toDo.id, reference: toDo.reference, created: false },
    createdAt: toEpochMs(toDo.createdAt.getTime()),
    planned: new Set(planned.map((type) => type.eventTypeId)),
  };
}

/**
 * The last day a request planned: its creation day, or the later day an update moved its
 * periods to; a reduction brings periods back, but what it removed stays planned up to
 * that day (BKT-15, CL-BKT-07).
 */
function planEndOf(createdOn: IsoDate, planned: StateRows['planned']): IsoDate {
  let end = createdOn;
  for (const type of planned) {
    if (type.periodEndOn > end) {
      end = type.periodEndOn;
    }
  }
  return end;
}

function planOf(row: ImportRow, rows: StateRows): ImportPlan {
  const planned = rows.planned.filter((type) => type.requestId === row.requestId);
  return {
    importId: row.importId,
    planEnd: planEndOf(row.createdOn, planned),
    planned: new Map(planned.map((type) => [type.eventTypeId, type.sheetVersionNumber])),
  };
}

function stateOf({ player, imports: imported }: Profiled, rows: StateRows): PlayerState {
  const { id, displayName, firstNbaGameOn } = player;
  return {
    player: { id, displayName, firstNbaGameOn },
    periods: rows.periods.filter((period) => period.playerId === id),
    toDo: toDoOf(id, rows),
    imports: imported.map((row) => planOf(row, rows)),
  };
}

/**
 * Everything the proposals of the profiled players, or of one of them, are derived from
 * (BKT-05, BKT-06, CL-BKT-26), in seven queries whatever their number.
 */
export async function readStates(
  db: Reader,
  playerId: string | undefined,
): Promise<Readonly<{ context: ProposalContext; states: readonly PlayerState[] }>> {
  const sheets = await validatedSheets(db, 'research_prompt');
  const typeIds = sheets.map((sheet) => sheet.id);
  const importRows = await profiledImports(db, playerId);
  const players = byPlayer(importRows);
  const playerIds = players.map(({ player }) => player.id);
  const toDos = await requestsToDo(db, playerIds);
  const requestIds = [...importRows.map((row) => row.requestId), ...toDos.map((one) => one.id)];
  const rows = {
    periods: await coveredPeriods(db, playerIds),
    toDos,
    planned: await plannedTypes(db, requestIds),
  };
  const context = {
    sheets,
    broadening: await broadeningVersions(db, typeIds),
    validations: await lastValidations(db, typeIds),
  };
  return { context, states: players.map((player) => stateOf(player, rows)) };
}
