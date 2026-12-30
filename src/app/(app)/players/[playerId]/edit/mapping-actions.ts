'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { requestDerivation } from '@/lib/calendar-events';
import { getDb, transaction } from '@/lib/db';
import { eventsOfPlayer } from '@/lib/events';
import { confirmMapping, pendingMappings, requestHistory } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { get } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { requestRecalculation } from '@/lib/sensitivity';
import { registry } from '@/lib/tasks';
import { sentence } from '@/lib/wording';

import { IDENTITY_FIELD } from './mapping-fields';

import type { MappingFormState } from './mapping-fields';
import type { DerivationRefusal } from '@/lib/calendar-events';
import type { Database, DatabaseError, Transaction } from '@/lib/db';
import type { ConfirmRefusal } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { IsoDate } from '@/lib/time';

/** The confirmation that the form asks for: the player, and the identity chosen. */
type Confirmation = Readonly<{ playerId: string; sourcePlayerRef: string }>;

/** What a committed confirmation tells the action: whether it queued a season to fetch. */
type Confirmed = Readonly<{ isHistoryQueued: boolean }>;

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page with this screen to come back to (IHM-10, TRV-58): a Server Action is a public
 * endpoint, so it checks the session before anything else (module map section 1.5).
 */
async function requireOwner(playerId: string): Promise<void> {
  const session = await requireSession(paths.editPlayer(playerId));
  if (!session.ok) {
    redirect(paths.editPlayer(playerId));
  }
}

/**
 * Whether the identity is a stored candidate of the player's own mapping to establish
 * (JOU-10): not that of another player, nor of a mapping that another device confirmed
 * meanwhile, whose candidates are gone.
 */
async function isCandidate(
  tx: Transaction,
  { playerId, sourcePlayerRef }: Confirmation,
): Promise<boolean> {
  const pending = await pendingMappings(tx);
  return pending.some(
    (mapping) =>
      mapping.playerId === playerId &&
      mapping.candidates.some((candidate) => candidate.sourcePlayerRef === sourcePlayerRef),
  );
}

/** The distinct days of the player's historical events, whose seasons are fetched first (STA-40). */
async function historicalDays(tx: Transaction, playerId: string): Promise<readonly IsoDate[]> {
  const events = await eventsOfPlayer(tx, playerId);
  const days = events
    .filter((event) => event.origin === 'historical')
    .map((event) => event.referenceDate.on);
  return [...new Set(days)];
}

/**
 * The confirmation of module map section 1.7, in the transaction `tx` (JOU-10, JOU-12,
 * STA-03, CL-JOU-11): refused when the player is gone, then when the identity is no
 * candidate of theirs, then as `confirmMapping` refuses it (CL-JOU-04). Accepted, the
 * identity that the player had before included, it records the recalculation of the
 * player's cases, the full derivation of the calendar and the seasons to fetch. A stats
 * source that is not configured queues none, and the next statistics update asks again.
 */
async function confirmIn(
  tx: Transaction,
  confirmation: Confirmation,
): Promise<Result<Confirmed, ConfirmRefusal | DerivationRefusal>> {
  const { playerId } = confirmation;
  if ((await get(tx, playerId)) === null) {
    return err({ kind: 'player_not_found' });
  }
  if (!(await isCandidate(tx, confirmation))) {
    return err({ kind: 'unknown_identity' });
  }
  const confirmed = await confirmMapping(tx, confirmation);
  if (!confirmed.ok) {
    return confirmed;
  }
  await requestRecalculation(
    tx,
    { kind: 'event_or_case_change', playerIds: [playerId] },
    'stats_correction',
  );
  const derivation = await requestDerivation(tx, {
    kind: 'full',
    player: playerId,
    cause: 'mapping_changed',
  });
  if (!derivation.ok) {
    return derivation;
  }
  const pendingCaseDays = await historicalDays(tx, playerId);
  const history = await requestHistory(tx, { playerId, pendingCaseDays });
  return ok({ isHistoryQueued: history.ok && history.value.length > 0 });
}

/**
 * What follows the commit of a confirmation: the device reads again the screens that it
 * keeps, this one included, then the work recorded is asked to run. The answers of the
 * runs change nothing of what the form shows: the work stays recorded for the next run.
 */
async function followCommit(db: Database, { isHistoryQueued }: Confirmed): Promise<void> {
  refresh();
  await requestRun(db, registry(), 'recalculation');
  await requestRun(db, registry(), 'calendar-derivation');
  if (isHistoryQueued) {
    await requestRun(db, registry(), 'statistics-fetch');
  }
}

/** What the form shows of a confirmation that wrote nothing (CL-JOU-04, CL-IHM-19). */
function refused(error: ConfirmRefusal | DerivationRefusal | DatabaseError): MappingFormState {
  if (typeof error === 'string') {
    return { message: sentence('players.identityNotStored') };
  }
  switch (error.kind) {
    case 'database-not-configured': {
      return { message: sentence('players.identityNotStored') };
    }
    case 'player_not_found': {
      return { message: sentence('interface.itemNoLongerExists') };
    }
    case 'unknown_identity': {
      return { message: sentence('players.identityNotCandidate') };
    }
    case 'already_followed': {
      const { displayName, playerId } = error;
      return {
        message: sentence('players.identityTaken', { player: displayName }),
        followedAs: { displayName, page: paths.player(playerId) },
      };
    }
  }
}

/**
 * Confirms, from the edit screen, the candidate chosen as the identity of the player
 * `playerId` in the stats source (JOU-10, JOU-12, STA-03), for an open session only
 * (TRV-58). The mapping and the work that it calls for are one transaction, committed
 * together or not at all, and the runs are asked for once it has committed. An empty
 * choice or a refusal writes nothing and says why.
 */
export async function confirmIdentity(
  playerId: string,
  _previous: MappingFormState,
  formData: FormData,
): Promise<MappingFormState> {
  await requireOwner(playerId);
  const sourcePlayerRef = formData.get(IDENTITY_FIELD);
  if (typeof sourcePlayerRef !== 'string' || sourcePlayerRef === '') {
    return { errors: { [IDENTITY_FIELD]: sentence('players.chooseIdentity') } };
  }
  const database = await getDb();
  if (!database.ok) {
    return refused(database.error);
  }
  const confirmed = await transaction(async (tx) => confirmIn(tx, { playerId, sourcePlayerRef }));
  if (!confirmed.ok) {
    return refused(confirmed.error);
  }
  await followCommit(database.db, confirmed.value);
  return {};
}
