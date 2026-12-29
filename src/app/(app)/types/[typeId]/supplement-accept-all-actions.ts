'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { acceptSupplement } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { allSupplementsRefusal } from '@/lib/screen-parts';
import { sentence } from '@/lib/wording';

import type { SupplementState } from './supplement-actions';

// The type of the sheet, as the form of the control binds it.
const TYPE_ID = z.string().min(1);

const failed = (message: string): SupplementState => ({ status: 'failed', message });
const UNAVAILABLE = failed(sentence('backtests.actionUnavailable'));

/**
 * Accepts every supplement proposed for the type of the sheet at once, the owner's own act
 * (BKT-05, CL-BKT-25): for an open session only, in one transaction, which serves every
 * player listed when it runs, each with a journaled supplement or with the request to do
 * that they already have (CL-BKT-26), so that a failure leaves none. The screen is then read
 * again, so that each line shows its request. Refused, nothing written, when no player is
 * left to serve or when the first NBA game of each comes after today (CL-BKT-10).
 */
export async function acceptAllSheetSupplements(typeId: unknown): Promise<SupplementState> {
  const parsed = TYPE_ID.safeParse(typeId);
  if (!parsed.success) {
    return failed(allSupplementsRefusal('not_proposed'));
  }
  const eventTypeId = parsed.data;
  // A Server Action is a public endpoint: the guard of the sheet sends a device without an
  // open session to the login page (TRV-58).
  const session = await requireSession(paths.typeSheet(eventTypeId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      redirect(paths.typeSheet(eventTypeId));
    }
    return UNAVAILABLE;
  }
  const accepted = await transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'type_for_all', eventTypeId }),
  );
  if (!accepted.ok) {
    return typeof accepted.error === 'string'
      ? failed(allSupplementsRefusal(accepted.error))
      : UNAVAILABLE;
  }
  refresh();
  return { status: 'succeeded' };
}
