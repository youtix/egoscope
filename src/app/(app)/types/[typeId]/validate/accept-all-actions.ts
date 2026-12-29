'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { acceptSupplement } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { allSupplementsRefusal } from '@/lib/screen-parts';
import { sentence } from '@/lib/wording';

import { ACCEPTANCE_TARGET } from './schema';

import type { AcceptanceState } from './schema';
import type { Route } from 'next';

/** The answer of an acceptance refused with `message`. */
const failed = (message: string): AcceptanceState => ({ status: 'failed', message });

const UNAVAILABLE = failed(sentence('backtests.actionUnavailable'));

/**
 * Accepts every supplement proposed for the validated type `typeId` at once, by the owner's
 * own act (BKT-05, CL-BKT-25, CL-BKT-26): for an open session only (TRV-58), a device
 * without one going to the login page, which comes back to this screen. One transaction
 * serves every player listed when it runs, each with a supplement to do and its journal
 * entry, or with the request to do that player already has, so that a failure leaves none;
 * the screen is then read again. Refused, nothing written, when no player is left to serve or
 * when the first NBA game of each comes after today (CL-BKT-10).
 */
export async function acceptAllTypeSupplements(typeId: string): Promise<AcceptanceState> {
  const parsed = ACCEPTANCE_TARGET.shape.typeId.safeParse(typeId);
  if (!parsed.success) {
    return failed(allSupplementsRefusal('not_proposed'));
  }
  const session = await requireSession(paths.validateType(parsed.data));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, which typed routes cannot check, as the screen guard does
      redirect(session.error.redirect as Route);
    }
    return UNAVAILABLE;
  }
  const accepted = await transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'type_for_all', eventTypeId: parsed.data }),
  );
  if (!accepted.ok) {
    return typeof accepted.error === 'string'
      ? failed(allSupplementsRefusal(accepted.error))
      : UNAVAILABLE;
  }
  refresh();
  return { status: 'succeeded' };
}
