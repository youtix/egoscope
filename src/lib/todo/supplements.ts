import { proposedSupplements } from '@/lib/backtests';

import type { PlayerRef } from './players';
import type { SupplementProposal, UncoveredType } from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { TypeRef } from '@/lib/taxonomy';

type Reader = Database | Transaction;

/**
 * What accepting a proposed supplement does for its player: create a request, or update
 * the one to do that he already has (BKT-07). A proposal that waits for that request is
 * no item.
 */
export type SupplementOfferItem =
  | Readonly<{ action: 'create' }>
  | Readonly<{ action: 'update'; request: Readonly<{ id: number; reference: string }> }>;

type SupplementItemBase = Readonly<{
  ref: PlayerRef;
  player: Readonly<{ id: string; displayName: string }>;
  offer: SupplementOfferItem;
}>;

/**
 * A validated research type that a player's coverage lacks, proposed for him after its
 * validation, reactivation or broadening (BKT-05, TAX-20, TAX-24, TAX-32).
 */
export type TypeSupplementTodoItem = SupplementItemBase &
  Readonly<{ proposal: 'type'; eventType: TypeRef }>;

/**
 * The types that a player's latest incomplete import left uncovered, each with its first
 * uncovered day, proposed together (BKT-06).
 */
export type ImportSupplementTodoItem = SupplementItemBase &
  Readonly<{
    proposal: 'incomplete_import';
    importId: number;
    types: readonly UncoveredType[];
  }>;

/** A proposed supplement in the to-do list (IHM-20). */
export type SupplementTodoItem = TypeSupplementTodoItem | ImportSupplementTodoItem;

// The offer of an item: a proposal that waits has none.
function offerItemOf(offer: SupplementProposal['offer']): SupplementOfferItem | null {
  if (offer.action === 'wait') {
    return null;
  }
  return offer.action === 'create'
    ? { action: 'create' }
    : { action: 'update', request: { id: offer.request.id, reference: offer.request.reference } };
}

function itemOf(proposal: SupplementProposal): SupplementTodoItem | null {
  const offer = offerItemOf(proposal.offer);
  if (offer === null) {
    return null;
  }
  const ref: PlayerRef = { kind: 'player', id: proposal.player.id };
  const base = { ref, player: proposal.player, offer };
  return proposal.proposal === 'type'
    ? { ...base, proposal: 'type', eventType: proposal.eventType }
    : {
        ...base,
        proposal: 'incomplete_import',
        importId: proposal.importId,
        types: proposal.types,
      };
}

/**
 * The supplements section of the to-do list: one item per proposed supplement that the
 * owner can act on now, in the order of `proposedSupplements`, each referring to the
 * player's page, where it is accepted. A proposal that waits for the player's request to
 * do to be imported or canceled awaits no action of the owner's own, so it is no item and
 * is not counted (IHM-20); an accepted proposal, a withdrawn player's and a
 * calendar-derived type never appear (BKT-05, BKT-06, TAX-20, TAX-24, TAX-32).
 */
export async function supplementItems(db: Reader): Promise<readonly SupplementTodoItem[]> {
  const proposals = await proposedSupplements(db);
  return proposals.flatMap((proposal) => itemOf(proposal) ?? []);
}
