// The owner's acceptance of a proposed supplement of supplements.ts, beside it for the
// size limits (BKT-05, BKT-06, CL-BKT-25): it derives the proposals again inside the
// caller's transaction and writes the accepted one through the shared write of
// request-write.ts, its periods ending on the owner's day of the acceptance (CL-BKT-05,
// CL-BKT-10). Dates are calendar dates written YYYY-MM-DD.
import 'server-only';

import { record } from '@/lib/journal';
import { get as getPlayer, statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { supplementExtent } from '@/lib/stats-engine';
import { versionCounters } from '@/lib/taxonomy';
import { now } from '@/lib/time';

import { lockPlayers } from './request-player';
import { insertRequest } from './request-write';
import { readStates } from './supplement-states';
import { covered, ownerDay, proposalsOf } from './supplements';

import type { SheetedType } from './prompt';
import type { NewRequest, OpenRequest } from './request-write';
import type { PlayerState, ProposalContext } from './supplement-states';
import type { SupplementProposal } from './supplements';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { IsoDate, RequestedType } from '@/lib/stats-engine';
import type { ValidatedSheet } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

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

function isAccepted(proposal: SupplementProposal, acceptance: SupplementAcceptance): boolean {
  return acceptance.proposal === 'incomplete_import'
    ? proposal.proposal === 'incomplete_import'
    : proposal.proposal === 'type' && proposal.eventType.id === acceptance.eventTypeId;
}

type Chosen = Readonly<{ state: PlayerState; proposal: SupplementProposal }>;

/**
 * What every supplement of one acceptance shares: the proposals' context, the instant
 * and the owner's day of the acceptance, which ends the periods (CL-BKT-10), and the
 * trigger, since one acceptance is of one type or of one player's import.
 */
type Acceptance = Readonly<{
  context: ProposalContext;
  createdAt: EpochMs;
  createdOn: IsoDate;
  trigger: NewRequest['trigger'];
}>;

/**
 * The trigger of a type's supplement: its latest broadening, unless it was validated or
 * reactivated later (CL-BKT-05 rule 1), a type born of a split being validated.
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

/** The trigger of the accepted proposal: its type's, or its import (CL-BKT-25). */
async function triggerOf(
  tx: Transaction,
  context: ProposalContext,
  { proposal }: Chosen,
): Promise<NewRequest['trigger']> {
  return proposal.proposal === 'type'
    ? typeTrigger(tx, context, proposal.eventType.id)
    : { trigger: 'incomplete_import', importId: proposal.importId };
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
 * The types that an accepted proposal asks up to the acceptance day (CL-BKT-05): its
 * type over the whole career, or the types that the proposal after an incomplete import
 * lists, derived on that day (CL-BKT-07).
 */
function requestedTypes(
  { state, proposal }: Chosen,
  { context, createdOn }: Acceptance,
): readonly RequestedType[] | undefined {
  if (proposal.proposal === 'incomplete_import') {
    return proposal.types.map((type) => ({
      eventTypeId: type.eventType.id,
      periodStartOn: type.firstUncoveredOn ?? undefined,
      periodEndOn: createdOn,
    }));
  }
  const extent = supplementExtent(
    [covered(state, context, proposal.eventType.id)],
    state.player.firstNbaGameOn ?? undefined,
    createdOn,
  );
  return extent.ok ? extent.requestedTypes : undefined;
}

/**
 * Accepts one player's proposal: creates and journals his supplement (CL-TRV-10), no fact
 * being notified (TEL-18), or gives back his request to do with its offer (CL-BKT-26).
 */
async function acceptOne(
  tx: Transaction,
  chosen: Chosen,
  acceptance: Acceptance,
): Promise<Result<AcceptedSupplement, 'career_not_started'>> {
  const { player } = chosen.state;
  const { offer } = chosen.proposal;
  if (offer.action !== 'create') {
    return ok({ playerId: player.id, action: offer.action, request: offer.request });
  }
  const requested = requestedTypes(chosen, acceptance);
  if (requested === undefined) {
    return err('career_not_started');
  }
  const { context, createdAt, createdOn, trigger } = acceptance;
  const types = sheetedTypes(context.sheets, requested);
  const supplement: NewRequest = {
    player,
    kind: 'supplement',
    trigger,
    createdAt,
    createdOn,
    types,
  };
  const request = await insertRequest(tx, supplement);
  if (!request.created) {
    // Another transaction has just created his request to do, which is waited for.
    return ok({ playerId: player.id, action: 'wait', request });
  }
  await record(tx, { messageKey: 'supplement_accepted', backtestRequestId: request.id });
  return ok({ playerId: player.id, action: 'created', request });
}

/**
 * Accepts each chosen proposal in their order; a player whose career has not started by
 * the acceptance day is left out (CL-BKT-10).
 */
async function acceptEach(
  tx: Transaction,
  chosen: readonly Chosen[],
  acceptance: Acceptance,
): Promise<Result<readonly AcceptedSupplement[], 'career_not_started'>> {
  const accepted: AcceptedSupplement[] = [];
  for (const one of chosen) {
    const outcome = await acceptOne(tx, one, acceptance);
    if (outcome.ok) {
      accepted.push(outcome.value);
    }
  }
  return accepted.length === 0 ? err('career_not_started') : ok(accepted);
}

/**
 * Whether a request can be made for the player: he is known and not withdrawn (C-8),
 * judged once his row is locked (JOU-19, CL-JOU-05).
 */
async function playerGate(
  tx: Transaction,
  playerId: string,
): Promise<Result<undefined, 'player_not_found' | 'player_withdrawn'>> {
  await lockPlayers(tx, [playerId]);
  const player = await getPlayer(tx, playerId);
  if (player === null) {
    return err('player_not_found');
  }
  return statusGates(player.status).manualBacktestRequests
    ? ok(undefined)
    : err('player_withdrawn');
}

/**
 * The chosen proposals of an acceptance for all whose players their locked rows still
 * show requestable, in their order (JOU-19, CL-JOU-05): a player withdrawn since the
 * proposals were read, or gone, is left out.
 */
async function stillRequestable(
  tx: Transaction,
  chosen: readonly Chosen[],
): Promise<readonly Chosen[]> {
  const locked = await lockPlayers(
    tx,
    chosen.map(({ state }) => state.player.id),
  );
  return chosen.filter(({ state }) => {
    const status = locked.get(state.player.id);
    return status !== undefined && statusGates(status).manualBacktestRequests;
  });
}

/**
 * The owner's acceptance of a proposed supplement, inside the caller's transaction
 * (BKT-05, BKT-06, BKT-07, CL-BKT-25, CL-BKT-26): for one player or, for a type, for
 * every listed player at once, in their order, each gets one supplement to do, its
 * trigger the type's validation, reactivation or broadening, whichever came last, or his
 * incomplete import, with the periods of CL-BKT-05 ending on the acceptance day, the
 * owner's (CL-BKT-10), journaled; the supplement after an incomplete import asks exactly
 * the types its proposal lists that day (CL-BKT-07). A player with a request to do gets
 * nothing new, his request being given back for its update or to wait for, so that a
 * gap offered both under a type and after an import leads to one request. Refuses an
 * unknown or withdrawn player (C-8), a proposal that is not, or no longer, derived, and
 * a supplement whose player's career starts after the acceptance day, a player whose
 * career has not started being left out of an acceptance for all. Each player is judged
 * under the share lock of his row, so that a withdrawal never leaves him a request to do
 * (JOU-19, BKT-14): an acceptance for all leaves out a player withdrawn since the
 * proposals were read.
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
  const createdAt = now();
  const createdOn = await ownerDay(tx, createdAt);
  const { context, states } = await readStates(tx, playerId);
  const proposed = states.flatMap((state) =>
    proposalsOf(state, context, createdOn)
      .filter((proposal) => isAccepted(proposal, acceptance))
      .map((proposal) => ({ state, proposal })),
  );
  // One player's row is already locked by his gate.
  const chosen = playerId === undefined ? await stillRequestable(tx, proposed) : proposed;
  const [first] = chosen;
  if (first === undefined) {
    return err('not_proposed');
  }
  const trigger = await triggerOf(tx, context, first);
  return acceptEach(tx, chosen, { context, createdAt, createdOn, trigger });
}
