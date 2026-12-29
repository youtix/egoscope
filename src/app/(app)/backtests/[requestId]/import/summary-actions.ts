'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { acceptSupplement } from '@/lib/backtests';
import { isUuid, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import type { SupplementRefusal } from '@/lib/backtests';
import type { Route } from 'next';

/** The request whose import screen offers the supplement, and the player who gets it. */
export type AcceptanceTarget = Readonly<{ requestId: number; playerId: string }>;

/** What the form shows after an attempt: nothing yet, or why nothing was created. An acceptance leaves the page. */
export type AcceptanceState =
  Readonly<{ status: 'idle' }> | Readonly<{ status: 'refused'; message: string }>;

const TARGET = z.strictObject({
  requestId: z.int32().positive(),
  playerId: z.string().refine((id) => isUuid(id)),
});

/**
 * What a refusal says: what is wrong and how to put it right (BKT-06, BKT-07), "unavailable"
 * for a server that cannot check the session or has no database.
 */
function refusalSentence(refusal: SupplementRefusal | 'unavailable'): string {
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
    case 'unavailable': {
      return sentence('backtests.actionUnavailable');
    }
  }
}

const refused = (refusal: SupplementRefusal | 'unavailable'): AcceptanceState => ({
  status: 'refused',
  message: refusalSentence(refusal),
});

/**
 * Accepts the supplement that the summary of an import proposes for its player (BKT-06,
 * BKT-07, IMP-35, CL-BKT-07, CL-BKT-26), for an open session only (TRV-58): the proposal is
 * derived again and its supplement created, in one transaction; then the owner goes to that
 * request, or to the request to do that the player already had, which nothing changes. A
 * device without a session goes to the login page, which brings it back to the import
 * screen; a refusal writes nothing and says why.
 */
export async function acceptImportSupplement(target: AcceptanceTarget): Promise<AcceptanceState> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return refused('not_proposed');
  }
  const { requestId, playerId } = parsed.data;
  const session = await requireSession(paths.importResult(requestId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the login or choose-password address as a string, which typed routes cannot check, as the screen guard says
      redirect(session.error.redirect as Route);
    }
    return refused('unavailable');
  }
  const accepted = await transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'incomplete_import', playerId }),
  );
  if (!accepted.ok) {
    return refused(typeof accepted.error === 'string' ? accepted.error : 'unavailable');
  }
  const [first] = accepted.value;
  return first === undefined ? refused('not_proposed') : redirect(paths.request(first.request.id));
}
