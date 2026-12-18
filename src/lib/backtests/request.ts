// The owner's creation of a backtest request (BKT-01, BKT-02, BKT-07 to BKT-09, BKT-12,
// BKT-20): the kind and the requested types that his action asks for, written by the
// shared write of request-write.ts. The extents are the engine's (CL-BKT-05); dates are
// calendar dates written YYYY-MM-DD.
import 'server-only';

import { firstNbaGame } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { get as getPlayer, statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { initialExtent, supplementExtent } from '@/lib/stats-engine';
import { validatedSheets, versionCounters } from '@/lib/taxonomy';
import { now, userDay } from '@/lib/time';

import { coverage, isProfiled } from './coverage';
import { insertRequest, requestToDo } from './request-write';

import type { SheetedType } from './prompt';
import type { NewRequest, OpenRequest } from './request-write';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  BacktestRequestKind,
  CoveredResearchType,
  ExtentResult,
  RequestedType,
  ResearchType,
} from '@/lib/stats-engine';
import type { ValidatedSheet } from '@/lib/taxonomy';

/**
 * What the owner chooses for a profiled player (BKT-01): « compléter », "Fill gaps", a
 * supplement and the default, or « refaire », "Redo", a full redo.
 */
export type ProfiledRequestKind = Exclude<BacktestRequestKind, 'initial'>;

/**
 * Why the owner's action created no request: the player is unknown or withdrawn
 * (BKT-01); no research type is validated (BKT-02, CL-BKT-03); "Fill gaps" finds every
 * research type covered up to today, and "Redo" is offered instead (CL-BKT-05 rule 6); or
 * his first NBA game comes after today, which leaves an initial request or a full redo no
 * day to research (BKT-08, CL-BKT-10).
 */
export type CreateRequestRefusal =
  | 'player_not_found'
  | 'player_withdrawn'
  | 'no_research_type'
  | 'coverage_complete'
  | 'career_not_started';

type PromptPlayer = NewRequest['player'];

/** The player as his prompt names him, or why no request can be made for him (BKT-01). */
async function requestablePlayer(
  tx: Transaction,
  playerId: string,
): Promise<Result<PromptPlayer, 'player_not_found' | 'player_withdrawn'>> {
  const player = await getPlayer(tx, playerId);
  if (player === null) {
    return err('player_not_found');
  }
  if (!statusGates(player.status).manualBacktestRequests) {
    return err('player_withdrawn');
  }
  const firstGame = await firstNbaGame(tx, playerId);
  return ok({
    id: playerId,
    displayName: player.displayName,
    firstNbaGameOn: firstGame?.firstNbaGameOn ?? null,
  });
}

/**
 * Each validated research type with the player's coverage of it and its latest
 * broadening version, which decide the periods that still count (CL-BKT-05 rule 1).
 */
async function coveredTypes(
  tx: Transaction,
  playerId: string,
): Promise<readonly CoveredResearchType[]> {
  const entries = await coverage(tx, playerId);
  return Promise.all(
    entries.map(async (entry) => {
      const versions = await versionCounters(tx, entry.eventTypeId);
      return {
        eventTypeId: entry.eventTypeId,
        // The coverage lists the research types only (CL-BKT-03).
        isCalendarDerived: false,
        coveredPeriods: entry.coveredPeriods,
        latestBroadeningVersion: versions.findLast((version) => version.isBroadening)
          ?.versionNumber,
      };
    }),
  );
}

/** What the extents of a new request read. */
type ExtentInputs = Readonly<{
  player: PromptPlayer;
  sheets: readonly ValidatedSheet[];
  createdOn: string;
}>;

/**
 * The requested types of a new request of `kind` (BKT-08, BKT-09): every research type
 * from its first uncovered day for a supplement (CL-BKT-05), over the whole career for an
 * initial request and a full redo; each to the creation day.
 */
async function extentOf(
  tx: Transaction,
  kind: BacktestRequestKind,
  { player, sheets, createdOn }: ExtentInputs,
): Promise<ExtentResult> {
  const firstGameOn = player.firstNbaGameOn ?? undefined;
  if (kind === 'supplement') {
    return supplementExtent(await coveredTypes(tx, player.id), firstGameOn, createdOn);
  }
  // The sheets of the research prompt are those of the research types only (CL-BKT-03).
  const types: readonly ResearchType[] = sheets.map((sheet) => ({
    eventTypeId: sheet.id,
    isCalendarDerived: false,
  }));
  return initialExtent(types, firstGameOn, createdOn);
}

/**
 * The requested types with their current sheets, in the order of the taxonomy (BKT-08,
 * BKT-09, CL-TAX-06), which the requests born of a detection share (BKT-03, BKT-04).
 */
export function sheetedTypes(
  sheets: readonly ValidatedSheet[],
  requested: readonly RequestedType[],
): readonly SheetedType[] {
  const periods = new Map(requested.map((type) => [type.eventTypeId, type]));
  const types: SheetedType[] = [];
  for (const sheet of sheets) {
    const period = periods.get(sheet.id);
    if (period !== undefined) {
      types.push({
        sheet,
        periodStartOn: period.periodStartOn ?? null,
        periodEndOn: period.periodEndOn,
      });
    }
  }
  return types;
}

/**
 * The request that the owner's action asks for, created on his day (CL-BKT-10): an
 * initial request for a player without backtest, the owner's choice for a profiled one
 * (BKT-01, H-VUE-02); or why it asks for none.
 */
async function manualRequest(
  tx: Transaction,
  player: PromptPlayer,
  choice: ProfiledRequestKind,
): Promise<Result<NewRequest, CreateRequestRefusal>> {
  const sheets = await validatedSheets(tx, 'research_prompt');
  if (sheets.length === 0) {
    return err('no_research_type');
  }
  const createdAt = now();
  const createdOn = userDay(createdAt, await getParam(tx, 'display.timeZone'));
  const kind = (await isProfiled(tx, player.id)) ? choice : 'initial';
  const extent = await extentOf(tx, kind, { player, sheets, createdOn });
  if (!extent.ok) {
    return err(kind === 'supplement' ? 'coverage_complete' : 'career_not_started');
  }
  const types = sheetedTypes(sheets, extent.requestedTypes);
  return ok({ player, kind, trigger: { trigger: 'manual_action' }, createdAt, createdOn, types });
}

/**
 * The owner's "Request a backtest" on a player's page, inside the caller's transaction
 * (BKT-01, BKT-02, BKT-07 to BKT-09, BKT-12, BKT-20): for an active or paused player, an
 * initial request when he has no backtest, otherwise `kind`, "Fill gaps" by default or
 * "Redo"; asked by hand, it researches the validated research types only, a proposed or
 * calendar-derived type never (TAX-11, CL-BKT-03), and is journaled with the request as
 * its only reference (CL-TRV-10), no fact being notified (TEL-18). When the player has a
 * request to do, it is given back and nothing is created. Nothing calls the research
 * tool: the request waits for the owner (VUE-07).
 */
export async function createRequest(
  tx: Transaction,
  playerId: string,
  kind: ProfiledRequestKind = 'supplement',
): Promise<Result<OpenRequest, CreateRequestRefusal>> {
  const player = await requestablePlayer(tx, playerId);
  if (!player.ok) {
    return player;
  }
  const open = await requestToDo(tx, playerId);
  if (open !== undefined) {
    return ok(open);
  }
  const planned = await manualRequest(tx, player.value, kind);
  if (!planned.ok) {
    return planned;
  }
  const request = await insertRequest(tx, planned.value);
  if (request.created) {
    await record(tx, { messageKey: 'backtest_request_created', backtestRequestId: request.id });
  }
  return ok(request);
}
