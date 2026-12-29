'use server';

import { z } from 'zod';

import { acceptSupplement } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { sentence } from '@/lib/wording';

import { requireOwner } from './save-answers';
import { requestLink } from './supplement-lines';

import type { RequestLink } from './schema';
import type { AcceptedSupplement, SupplementRefusal } from '@/lib/backtests';
import type { DatabaseError } from '@/lib/db';

/**
 * What the form of a line shows after an attempt: nothing yet; a refusal; or the request of
 * that player, the supplement created, or the request to do that they already had, to
 * update or to wait for (CL-BKT-26).
 */
export type AcceptanceState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'refused'; message: string }>
  | Readonly<{ status: 'answered'; action: AcceptedSupplement['action']; request: RequestLink }>;

// The supplement that a line accepts, as its form binds it: that player's, for the type.
const TARGET = z.object({ eventTypeId: z.string().min(1), playerId: z.uuid() });

/** Why nothing was created, as the backtest block of a player writes it (BKT-05, CL-BKT-10). */
function refusalSentence(refusal: SupplementRefusal | DatabaseError): string {
  switch (refusal) {
    case 'player_not_found': {
      return sentence('backtests.playerNotFound');
    }
    case 'player_withdrawn': {
      return sentence('backtests.playerWithdrawn');
    }
    case 'not_proposed': {
      return sentence('backtests.supplementNotProposed');
    }
    case 'career_not_started': {
      return sentence('backtests.careerNotStarted');
    }
    default: {
      return sentence('backtests.actionUnavailable');
    }
  }
}

const refused = (refusal: SupplementRefusal | DatabaseError): AcceptanceState => ({
  status: 'refused',
  message: refusalSentence(refusal),
});

/**
 * Accepts the supplement that a broadening proposes to one player, the owner's own act
 * (TAX-24, BKT-05, CL-BKT-25): for an open session only, in one transaction, which creates
 * and journals the supplement of that player for that type, or gives back the request to do
 * that they already have (CL-BKT-26). The answer goes to the form of the line alone: the
 * screen is not read again, so that the other lines stay as they are.
 */
export async function acceptProposedSupplement(
  typeId: unknown,
  playerId: unknown,
): Promise<AcceptanceState> {
  await requireOwner(typeId);
  const target = TARGET.safeParse({ eventTypeId: typeId, playerId });
  if (!target.success) {
    return refused('not_proposed');
  }
  const accepted = await transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'type', ...target.data }),
  );
  if (!accepted.ok) {
    return refused(accepted.error);
  }
  const [supplement] = accepted.value;
  return supplement === undefined
    ? refused('not_proposed')
    : { status: 'answered', action: supplement.action, request: requestLink(supplement.request) };
}
