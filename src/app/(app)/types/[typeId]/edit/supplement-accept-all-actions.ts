'use server';

import { z } from 'zod';

import { acceptSupplement, proposedSupplements } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { ok } from '@/lib/result';
import { allSupplementsRefusal } from '@/lib/screen-parts';
import { sentence } from '@/lib/wording';

import { requireOwner } from './save-answers';
import { requestLink } from './supplement-lines';

import type { RequestLink } from './schema';
import type { AcceptedSupplement } from '@/lib/backtests';

/** What an acceptance for all gave one player: the supplement created, or their request to do (CL-BKT-26). */
export type ServedSupplement = Readonly<{
  playerId: string;
  action: AcceptedSupplement['action'];
  request: RequestLink;
}>;

/**
 * The answer of an acceptance for all: a refusal; or the players served, and the identifiers
 * of those left with a supplement to create, their first NBA game coming after today
 * (CL-BKT-10).
 */
export type AllAcceptanceAnswer =
  | Readonly<{ status: 'refused'; message: string }>
  | Readonly<{
      status: 'answered';
      served: readonly ServedSupplement[];
      playersLeft: readonly string[];
    }>;

// The type that the save broadened, as the list binds it.
const TYPE_ID = z.string().min(1);

const refused = (message: string): AllAcceptanceAnswer => ({ status: 'refused', message });

/**
 * Accepts every supplement that a broadening proposes at once, the owner's own act (TAX-24,
 * BKT-05, CL-BKT-25): for an open session only, in one transaction, which serves every player
 * listed when it runs, each with a journaled supplement or with the request to do that they
 * already have (CL-BKT-26), so that a failure leaves none. The players left are read in that
 * transaction, once the others are served. The answer holds what each line shows: the lines
 * are state of the screen, which a refresh would not read again.
 */
export async function acceptAllProposedSupplements(typeId: unknown): Promise<AllAcceptanceAnswer> {
  await requireOwner(typeId);
  const parsed = TYPE_ID.safeParse(typeId);
  if (!parsed.success) {
    return refused(allSupplementsRefusal('not_proposed'));
  }
  const eventTypeId = parsed.data;
  const accepted = await transaction(async (tx) => {
    const served = await acceptSupplement(tx, { proposal: 'type_for_all', eventTypeId });
    return served.ok
      ? ok({ served: served.value, proposals: await proposedSupplements(tx, { eventTypeId }) })
      : served;
  });
  if (!accepted.ok) {
    return refused(
      typeof accepted.error === 'string'
        ? allSupplementsRefusal(accepted.error)
        : sentence('backtests.actionUnavailable'),
    );
  }
  const { served, proposals } = accepted.value;
  return {
    status: 'answered',
    served: served.map(({ playerId, action, request }) => ({
      playerId,
      action,
      request: requestLink(request),
    })),
    playersLeft: proposals
      .filter(({ offer }) => offer.action === 'create')
      .map(({ player }) => player.id),
  };
}
