// The creation of backtest requests (BKT-01, BKT-02, BKT-07 to BKT-09, BKT-12, BKT-20):
// the owner's manual action, and the write that every creator shares, which numbers the
// request, produces and stores its prompt, and keeps one request to do per player. The
// extents are the engine's (CL-BKT-05); dates are calendar dates written YYYY-MM-DD.
import 'server-only';

import { and, eq, sql } from 'drizzle-orm';

import { backtestRequests, backtestRequestTypes, nextValue } from '@/lib/db';
import { firstNbaGame } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { get as getPlayer, statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { initialExtent, supplementExtent } from '@/lib/stats-engine';
import { validatedSheets, versionCounters } from '@/lib/taxonomy';
import { now, userDay } from '@/lib/time';

import { coverage, isProfiled } from './coverage';
import { producePrompt } from './prompt';

import type { SheetedType } from './prompt';
import type { Reader } from './request-reads';
import type { ResearchPromptInput } from '@/lib/ai-exchange';
import type { SequenceName, Transaction } from '@/lib/db';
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
 * What creates a request (BKT-01, BKT-03 to BKT-06): the owner's manual action or a
 * detection; the validation, reactivation or broadening of the type it names; or the
 * incomplete import it names.
 */
export type RequestTrigger =
  | Readonly<{ trigger: 'manual_action' | 'detection' }>
  | Readonly<{
      trigger: 'type_validated' | 'type_reactivated' | 'type_broadened';
      eventTypeId: string;
    }>
  | Readonly<{ trigger: 'incomplete_import'; importId: number }>;

/** A new request as its creator gives it (BKT-01, BKT-04 to BKT-06, BKT-08, BKT-09). */
export type NewRequest = Readonly<{
  /** The player, as the prompt names him (BKT-22). */
  player: ResearchPromptInput['player'];
  kind: BacktestRequestKind;
  trigger: RequestTrigger;
  /** The owner's day of the creation, an ISO date, which ends the periods (CL-BKT-10). */
  createdOn: string;
  /** Its requested types, one at least, each with its current sheet and its period. */
  types: readonly SheetedType[];
}>;

/** A player's request to do: the one just created, or the one he already had (BKT-07). */
export type OpenRequest = Readonly<{ id: number; reference: string; created: boolean }>;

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

// A reference, REQ-2026-0007: the prefix, the year's four digits, and the number in the
// year, zero-padded to four digits (CL-BKT-11).
const REFERENCE_PREFIX = 'REQ';
const YEAR_DIGITS = 4;
const NUMBER_DIGITS = 4;

/** The counter of the references of the year of `createdOn`, the owner's (CL-BKT-11). */
function referenceSequence(createdOn: string): SequenceName {
  const year = Number(createdOn.slice(0, YEAR_DIGITS));
  // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- SequenceName types the year as `${number}`, which only a number fills; a year prints without a fraction or an exponent.
  return `request_reference_${year}`;
}

/** The reference of the request numbered `number` in the year of `createdOn` (CL-BKT-11). */
function referenceOf(createdOn: string, number: number): string {
  const year = createdOn.slice(0, YEAR_DIGITS);
  return `${REFERENCE_PREFIX}-${year}-${String(number).padStart(NUMBER_DIGITS, '0')}`;
}

/** The player's request to do, when he has one (BKT-07). */
async function requestToDo(db: Reader, playerId: string): Promise<OpenRequest | undefined> {
  const [row] = await db
    .select({ id: backtestRequests.id, reference: backtestRequests.reference })
    .from(backtestRequests)
    .where(and(eq(backtestRequests.playerId, playerId), eq(backtestRequests.status, 'to_do')));
  return row === undefined ? undefined : { ...row, created: false };
}

/** The trigger's columns: the type or the import it names, null otherwise. */
function triggerColumns(trigger: RequestTrigger) {
  return {
    trigger: trigger.trigger,
    triggerEventTypeId: 'eventTypeId' in trigger ? trigger.eventTypeId : null,
    triggerImportId: 'importId' in trigger ? trigger.importId : null,
  };
}

/**
 * Writes a request to do inside the caller's transaction (BKT-07, BKT-08, BKT-09, BKT-12,
 * BKT-20, CL-BKT-11): its reference, the next of the counter of the owner's year of its
 * creation, never changed or reused, canceled requests included; its prompt, produced
 * from the current sheets and stored with its instant; and its types, each at its current
 * sheet version with its period (CL-TAX-06). The creator journals it and emits its facts.
 * A player has one request to do at most: when another transaction has just created his,
 * that one is given back and nothing is written, the number drawn staying unused, which
 * CL-BKT-11 allows since a reference is never reused.
 */
export async function insertRequest(tx: Transaction, request: NewRequest): Promise<OpenRequest> {
  const { player, createdOn, types } = request;
  const reference = referenceOf(createdOn, await nextValue(tx, referenceSequence(createdOn)));
  const promptText = await producePrompt(tx, { reference, today: createdOn, player, types });
  const at = new Date(now());
  const [inserted] = await tx
    .insert(backtestRequests)
    .values({
      reference,
      playerId: player.id,
      kind: request.kind,
      ...triggerColumns(request.trigger),
      createdAt: at,
      createdOn,
      promptText,
      promptProducedAt: at,
    })
    .onConflictDoNothing({ target: backtestRequests.playerId, where: sql`status = 'to_do'` })
    .returning({ id: backtestRequests.id });
  if (inserted === undefined) {
    const open = await requestToDo(tx, player.id);
    if (open === undefined) {
      throw new Error(`insertRequest: no request to do of ${player.id} blocked the insert`);
    }
    return open;
  }
  await tx.insert(backtestRequestTypes).values(
    types.map(({ sheet, periodStartOn, periodEndOn }) => ({
      backtestRequestId: inserted.id,
      eventTypeId: sheet.id,
      sheetVersionNumber: sheet.versionNumber,
      periodStartOn,
      periodEndOn,
    })),
  );
  return { id: inserted.id, reference, created: true };
}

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

/** The requested types with their current sheets, in the order of the taxonomy. */
function sheetedTypes(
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
  const createdOn = userDay(now(), await getParam(tx, 'display.timeZone'));
  const kind = (await isProfiled(tx, player.id)) ? choice : 'initial';
  const extent = await extentOf(tx, kind, { player, sheets, createdOn });
  if (!extent.ok) {
    return err(kind === 'supplement' ? 'coverage_complete' : 'career_not_started');
  }
  const types = sheetedTypes(sheets, extent.requestedTypes);
  return ok({ player, kind, trigger: { trigger: 'manual_action' }, createdOn, types });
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
