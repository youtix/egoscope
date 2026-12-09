// The supplements that the app proposes and creates only once the owner accepts them
// (CL-BKT-25): one limited to a research type that a profiled player's coverage has no
// counting period for, after its validation, reactivation or broadening (BKT-05,
// CL-BKT-26), and one for what his last import left uncovered of its request's plan
// (BKT-06, CL-BKT-07). Both are derived whenever they are read (supplement-states.ts),
// never stored; accepting one writes the player's request through the shared write of
// request-write.ts. The counting periods, first uncovered days and extents are the
// engine's (CL-BKT-05); dates are calendar dates written YYYY-MM-DD.
import 'server-only';

import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { get as getPlayer, statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';
import {
  firstUncoveredOn,
  incompleteImportSupplement,
  isTypeSupplementNeeded,
  supplementExtent,
} from '@/lib/stats-engine';
import { versionCounters } from '@/lib/taxonomy';
import { now, userDay } from '@/lib/time';

import { latestOf } from './coverage';
import { insertRequest } from './request-write';
import { readStates } from './supplement-states';

import type { SheetedType } from './prompt';
import type { Reader } from './request-reads';
import type { NewRequest, OpenRequest } from './request-write';
import type { PlayerState, ProposalContext } from './supplement-states';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { CoveredResearchType, IsoDate, RequestedType } from '@/lib/stats-engine';
import type { TypeRef, ValidatedSheet } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/**
 * What a proposal offers (BKT-05, BKT-07, CL-BKT-26): to create the supplement; or, for a
 * player with a request to do, that request's update when the update would add a type of
 * the proposal (CL-BKT-08 step 1), otherwise to wait until it is imported or canceled.
 */
export type SupplementOffer =
  Readonly<{ action: 'create' }> | Readonly<{ action: 'update' | 'wait'; request: OpenRequest }>;

/** A planned type that an import left uncovered, from its first uncovered day, null while unknown. */
export type UncoveredType = Readonly<{ eventType: TypeRef; firstUncoveredOn: IsoDate | null }>;

/**
 * A proposed supplement for a profiled player (BKT-05, BKT-06): limited to one research
 * type over his whole career, or covering what his last import left uncovered.
 */
export type SupplementProposal = Readonly<{
  player: Readonly<{ id: string; displayName: string }>;
  offer: SupplementOffer;
}> &
  (
    | Readonly<{ proposal: 'type'; eventType: TypeRef }>
    | Readonly<{ proposal: 'incomplete_import'; importId: number; types: readonly UncoveredType[] }>
  );

/** Which proposals a read gives: those of one research type, of one player, or all of them. */
export type ProposalScope = Readonly<{ eventTypeId?: string; playerId?: string }>;

/**
 * What the owner accepts (BKT-05, BKT-06): a type's supplement for one player or for every
 * listed player at once, or the supplement after a player's incomplete import.
 */
export type SupplementAcceptance =
  | Readonly<{ proposal: 'type'; eventTypeId: string; playerId: string }>
  | Readonly<{ proposal: 'type_for_all'; eventTypeId: string }>
  | Readonly<{ proposal: 'incomplete_import'; playerId: string }>;

/**
 * What an acceptance gave a player: the supplement `created` (its `created` false when
 * another transaction made his request to do first), or the request to do that he
 * already had, offered for its `update` or to `wait` for (CL-BKT-26).
 */
export type AcceptedSupplement = Readonly<{
  playerId: string;
  action: 'created' | 'update' | 'wait';
  request: OpenRequest;
}>;

/**
 * Why an acceptance created nothing: the player is unknown or withdrawn (C-8, CL-JOU-05);
 * nothing of the kind is proposed, or no longer; or the player's first NBA game comes
 * after the acceptance day, which leaves a supplement no day to research (CL-BKT-10).
 */
export type SupplementRefusal =
  'player_not_found' | 'player_withdrawn' | 'not_proposed' | 'career_not_started';

function typeRef(sheet: ValidatedSheet): TypeRef {
  return { id: sheet.id, name: sheet.name };
}

/** The player's coverage of a research type, which the engine reads (CL-BKT-05). */
function covered(
  state: PlayerState,
  context: ProposalContext,
  typeId: string,
): CoveredResearchType {
  return {
    eventTypeId: typeId,
    // The sheets are those of the research types only (CL-BKT-03).
    isCalendarDerived: false,
    coveredPeriods: state.periods.filter((period) => period.eventTypeId === typeId),
    latestBroadeningVersion: latestOf(context.broadening.get(typeId)),
  };
}

/**
 * Create, or, with a request to do, its update when the update adds one of `typeIds`, a
 * type validated or reactivated after its creation that it does not plan (CL-BKT-08
 * step 1), else wait (CL-BKT-26).
 */
function offerOf(
  state: PlayerState,
  context: ProposalContext,
  typeIds: readonly string[],
): SupplementOffer {
  const { toDo } = state;
  if (toDo === undefined) {
    return { action: 'create' };
  }
  const isAdded = (typeId: string) =>
    !toDo.planned.has(typeId) &&
    (context.validations.get(typeId)?.at ?? toDo.createdAt) > toDo.createdAt;
  return {
    action: typeIds.some((typeId) => isAdded(typeId)) ? 'update' : 'wait',
    request: toDo.request,
  };
}

/** The research types his coverage has no counting period for (BKT-05, CL-BKT-26). */
function typeProposals(
  state: PlayerState,
  context: ProposalContext,
): readonly SupplementProposal[] {
  const { id, displayName } = state.player;
  return context.sheets
    .filter((sheet) => isTypeSupplementNeeded(covered(state, context, sheet.id)))
    .map((sheet) => ({
      player: { id, displayName },
      proposal: 'type',
      eventType: typeRef(sheet),
      offer: offerOf(state, context, [sheet.id]),
    }));
}

/** The planned types of his last import's request that are still validated (CL-BKT-07). */
function plannedSheets(state: PlayerState, context: ProposalContext): readonly ValidatedSheet[] {
  return context.sheets.filter((sheet) => state.lastImport.planned.has(sheet.id));
}

/**
 * What his last import left uncovered of its request's plan, a planned type still
 * validated with a day up to the plan's end that no counting period holds (BKT-06,
 * CL-BKT-07); nothing once those gaps are covered.
 */
function importProposals(
  state: PlayerState,
  context: ProposalContext,
): readonly SupplementProposal[] {
  const firstGameOn = state.player.firstNbaGameOn ?? undefined;
  const types = plannedSheets(state, context).flatMap((sheet) => {
    const first = firstUncoveredOn(covered(state, context, sheet.id), firstGameOn);
    return first === undefined || first <= state.lastImport.planEnd
      ? { eventType: typeRef(sheet), firstUncoveredOn: first ?? null }
      : [];
  });
  if (types.length === 0) {
    return [];
  }
  const { id, displayName } = state.player;
  const typeIds = types.map((type) => type.eventType.id);
  return [
    {
      player: { id, displayName },
      proposal: 'incomplete_import',
      importId: state.lastImport.importId,
      types,
      offer: offerOf(state, context, typeIds),
    },
  ];
}

function proposalsOf(state: PlayerState, context: ProposalContext): readonly SupplementProposal[] {
  return [...typeProposals(state, context), ...importProposals(state, context)];
}

/**
 * The proposed supplements, derived from the coverage whenever they are read and never
 * stored (BKT-05, BKT-06, CL-BKT-25, CL-BKT-26, C-8), with no network call and no
 * recalculation, in a fixed number of queries: for each profiled player who is not
 * withdrawn, by name, one per validated research type that his coverage has no counting
 * period for, whatever the order of his imports and of its validation, reactivation or
 * broadening, a calendar-derived type never; then the one that covers what his last
 * import left uncovered of its request's plan (CL-BKT-07). Each says what it offers: the
 * creation, or, with a request to do, its update or the wait (CL-BKT-26). `scope` narrows
 * them to one player, or to one type's proposals, which are what the type screens list.
 */
export async function proposedSupplements(
  db: Reader,
  scope: ProposalScope = {},
): Promise<readonly SupplementProposal[]> {
  const { eventTypeId, playerId } = scope;
  const { context, states } = await readStates(db, playerId);
  return states
    .flatMap((state) => proposalsOf(state, context))
    .filter(
      (proposal) =>
        eventTypeId === undefined ||
        (proposal.proposal === 'type' && proposal.eventType.id === eventTypeId),
    );
}

function isAccepted(proposal: SupplementProposal, acceptance: SupplementAcceptance): boolean {
  return acceptance.proposal === 'incomplete_import'
    ? proposal.proposal === 'incomplete_import'
    : proposal.proposal === 'type' && proposal.eventType.id === acceptance.eventTypeId;
}

/** The instant and the owner's day of the acceptance, which ends the periods (CL-BKT-10). */
type Acceptance = Readonly<{ context: ProposalContext; createdAt: EpochMs; createdOn: IsoDate }>;

/**
 * The trigger of a type's supplement: its latest broadening, unless it was validated or
 * reactivated later (CL-BKT-05 rule 1).
 */
async function typeTrigger(
  tx: Transaction,
  context: ProposalContext,
  eventTypeId: string,
): Promise<NewRequest['trigger']> {
  const validation = context.validations.get(eventTypeId);
  const versions = await versionCounters(tx, eventTypeId);
  const broadening = versions.findLast((version) => version.isBroadening);
  if (
    broadening !== undefined &&
    broadening.createdAt >= (validation?.at ?? broadening.createdAt)
  ) {
    return { trigger: 'type_broadened', eventTypeId };
  }
  const trigger = validation?.from === 'withdrawn' ? 'type_reactivated' : 'type_validated';
  return { trigger, eventTypeId };
}

/** The requested types with their current sheets, in the order of the taxonomy. */
function sheetedTypes(
  sheets: readonly ValidatedSheet[],
  requested: readonly RequestedType[],
): readonly SheetedType[] {
  return sheets.flatMap((sheet) => {
    const type = requested.find((candidate) => candidate.eventTypeId === sheet.id);
    return type === undefined
      ? []
      : { sheet, periodStartOn: type.periodStartOn ?? null, periodEndOn: type.periodEndOn };
  });
}

/**
 * The supplement that an accepted proposal creates, its periods ending on the acceptance
 * day (CL-BKT-05): its type over the whole career, or every planned type still validated
 * with a day left uncovered up to then (CL-BKT-07).
 */
async function newSupplement(
  tx: Transaction,
  { state, proposal }: Readonly<{ state: PlayerState; proposal: SupplementProposal }>,
  { context, createdAt, createdOn }: Acceptance,
): Promise<Result<NewRequest, 'career_not_started'>> {
  const firstGameOn = state.player.firstNbaGameOn ?? undefined;
  const isTypeProposal = proposal.proposal === 'type';
  const extent = isTypeProposal
    ? supplementExtent([covered(state, context, proposal.eventType.id)], firstGameOn, createdOn)
    : incompleteImportSupplement(
        plannedSheets(state, context).map((sheet) => covered(state, context, sheet.id)),
        firstGameOn,
        createdOn,
      );
  if (!extent.ok) {
    return err('career_not_started');
  }
  const trigger: NewRequest['trigger'] = isTypeProposal
    ? await typeTrigger(tx, context, proposal.eventType.id)
    : { trigger: 'incomplete_import', importId: proposal.importId };
  const types = sheetedTypes(context.sheets, extent.requestedTypes);
  return ok({ player: state.player, kind: 'supplement', trigger, createdAt, createdOn, types });
}

type Chosen = Readonly<{ state: PlayerState; proposal: SupplementProposal }>;

/**
 * Accepts one player's proposal: creates and journals his supplement (CL-TRV-10), no fact
 * being notified (TEL-18), or gives back his request to do with its offer (CL-BKT-26).
 */
async function acceptOne(
  tx: Transaction,
  chosen: Chosen,
  acceptance: Acceptance,
): Promise<Result<AcceptedSupplement, 'career_not_started'>> {
  const playerId = chosen.state.player.id;
  const { offer } = chosen.proposal;
  if (offer.action !== 'create') {
    return ok({ playerId, action: offer.action, request: offer.request });
  }
  const planned = await newSupplement(tx, chosen, acceptance);
  if (!planned.ok) {
    return planned;
  }
  const request = await insertRequest(tx, planned.value);
  if (!request.created) {
    // Another transaction has just created his request to do, which is waited for.
    return ok({ playerId, action: 'wait', request });
  }
  await record(tx, { messageKey: 'supplement_accepted', backtestRequestId: request.id });
  return ok({ playerId, action: 'created', request });
}

/**
 * Accepts each chosen proposal in their order, on the owner's day of now (CL-BKT-10); a
 * player whose career has not started by then is left out.
 */
async function acceptEach(
  tx: Transaction,
  chosen: readonly Chosen[],
  context: ProposalContext,
): Promise<Result<readonly AcceptedSupplement[], 'career_not_started'>> {
  const createdAt = now();
  const createdOn = userDay(createdAt, await getParam(tx, 'display.timeZone'));
  const accepted: AcceptedSupplement[] = [];
  for (const one of chosen) {
    const outcome = await acceptOne(tx, one, { context, createdAt, createdOn });
    if (outcome.ok) {
      accepted.push(outcome.value);
    }
  }
  return accepted.length === 0 ? err('career_not_started') : ok(accepted);
}

/** Whether a request can be made for the player: he is known and not withdrawn (C-8). */
async function playerGate(
  tx: Transaction,
  playerId: string,
): Promise<Result<undefined, 'player_not_found' | 'player_withdrawn'>> {
  const player = await getPlayer(tx, playerId);
  if (player === null) {
    return err('player_not_found');
  }
  return statusGates(player.status).manualBacktestRequests
    ? ok(undefined)
    : err('player_withdrawn');
}

/**
 * The owner's acceptance of a proposed supplement, inside the caller's transaction
 * (BKT-05, BKT-06, BKT-07, CL-BKT-25, CL-BKT-26): for one player or, for a type, for
 * every listed player at once, each gets one supplement to do, its trigger the type's
 * validation, reactivation or broadening, whichever came last, or his incomplete import,
 * with the periods of CL-BKT-05 ending on the acceptance day, the owner's (CL-BKT-10),
 * journaled; a player with a request to do gets nothing new, his request being given
 * back for its update or to wait for, so that a gap offered both under a type and after
 * an import leads to one request. Refuses an unknown or withdrawn player (C-8), a
 * proposal that is not, or no longer, derived, and a supplement whose player's career
 * starts after the acceptance day.
 */
export async function acceptSupplement(
  tx: Transaction,
  acceptance: SupplementAcceptance,
): Promise<Result<readonly AcceptedSupplement[], SupplementRefusal>> {
  const playerId = 'playerId' in acceptance ? acceptance.playerId : undefined;
  if (playerId !== undefined) {
    const gate = await playerGate(tx, playerId);
    if (!gate.ok) {
      return gate;
    }
  }
  const { context, states } = await readStates(tx, playerId);
  const chosen = states.flatMap((state) =>
    proposalsOf(state, context)
      .filter((proposal) => isAccepted(proposal, acceptance))
      .map((proposal) => ({ state, proposal })),
  );
  return chosen.length === 0 ? err('not_proposed') : acceptEach(tx, chosen, context);
}
