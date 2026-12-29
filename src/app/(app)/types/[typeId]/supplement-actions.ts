'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { acceptSupplement } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import type { SupplementRefusal } from '@/lib/backtests';

// The supplement that a line accepts, as its form binds it: that player's, for the type.
const TARGET = z.strictObject({ typeId: z.string().min(1), playerId: z.uuid() });
export type SupplementTarget = z.infer<typeof TARGET>;

/** What the form of a line shows after an attempt: nothing yet, a refusal, or an acceptance. */
export type SupplementState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'succeeded' }>
  | Readonly<{ status: 'failed'; message: string }>;

/** Why nothing was created, as the backtest block of a player writes it (BKT-05, CL-BKT-10). */
function refusalSentence(refusal: SupplementRefusal): string {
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
  }
}

const failed = (message: string): SupplementState => ({ status: 'failed', message });
const UNAVAILABLE = failed(sentence('backtests.actionUnavailable'));

/**
 * Accepts the supplement proposed to one player for the type of the sheet, the owner's own
 * act (BKT-05, CL-BKT-25): for an open session only, in one transaction, which creates and
 * journals the supplement of that player for that type, or leaves the request to do that
 * they already have (CL-BKT-26). Either way the screen is read again, so that the line shows
 * that request, and nothing says that a supplement was created.
 */
export async function acceptSheetSupplement(target: unknown): Promise<SupplementState> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return failed(refusalSentence('not_proposed'));
  }
  const { typeId, playerId } = parsed.data;
  // A Server Action is a public endpoint: the guard of the sheet sends a device without an
  // open session to the login page (TRV-58).
  const session = await requireSession(paths.typeSheet(typeId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      redirect(paths.typeSheet(typeId));
    }
    return UNAVAILABLE;
  }
  const accepted = await transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'type', eventTypeId: typeId, playerId }),
  );
  if (!accepted.ok) {
    return typeof accepted.error === 'string'
      ? failed(refusalSentence(accepted.error))
      : UNAVAILABLE;
  }
  refresh();
  return { status: 'succeeded' };
}
