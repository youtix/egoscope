// What the rows of one fetch-queue unit changed, and the hooks those changes call for, in
// the unit's own transaction (module map §2.4, games; CL-SEN-16, CL-SEN-17, CL-TAX-19,
// TRV-30). Internal to games, used by fetch-store.ts and fetch-ingest.ts.
import { ok } from '@/lib/result';

import type { CasesChange, CasesChanges, FetchQueueHooks } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { GameId, PlayerId } from '@/lib/stats-engine';

type Cause = CasesChange['cause'];

/** The players and games of a change of cases, before they make a scope. */
type Ids = Readonly<{ playerIds: readonly PlayerId[]; gameIds: readonly GameId[] }>;

/**
 * What a unit's rows changed: the recalculations they call for, each cause possibly more
 * than once; the players whose team history changed (CL-JOU-03); and the players a season
 * of whose history the unit stored for the first time (CL-STA-25).
 */
export type UnitChanges = Readonly<{
  cases: readonly CasesChange[];
  teamHistory: readonly PlayerId[];
  historyStored: readonly PlayerId[];
}>;

/** A unit whose rows changed nothing that a hook follows. */
export const NO_CHANGE: UnitChanges = { cases: [], teamHistory: [], historyStored: [] };

const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);
const byValue = (left: number, right: number): number => left - right;

/**
 * The change of cases of `cause` for these players and games, or null when either list is
 * empty, which concerns no case (SEN-34, STA-32).
 */
export function casesChange<C extends Cause>(cause: C, ids: Ids): CasesChange<C> | null {
  const isEmpty = ids.playerIds.length === 0 || ids.gameIds.length === 0;
  return isEmpty ? null : { cause, scope: { kind: 'statistics_update', ...ids } };
}

/** The one change of `cause`, whose scope holds every player and game of its changes. */
function merged<C extends Cause>(cause: C, cases: readonly CasesChange[]): CasesChange<C> | null {
  const own = cases.filter((change) => change.cause === cause);
  return casesChange(cause, {
    playerIds: [...new Set(own.flatMap((change) => change.scope.playerIds))].toSorted(byCodeUnits),
    gameIds: [...new Set(own.flatMap((change) => change.scope.gameIds))].toSorted(byValue),
  });
}

function withoutCorrection(
  newCases: CasesChange<'new_cases'> | null,
  baseline: CasesChange<'baseline_updated'> | null,
): CasesChanges | null {
  if (newCases === null) {
    return baseline === null ? null : [baseline];
  }
  return baseline === null ? [newCases] : [newCases, baseline];
}

/**
 * The unit's changes of cases as the one list `onCasesChanged` takes: at most one item per
 * cause, in the order statistics correction, new cases, baseline updated, each scope the
 * union of its cause's changes; null when no case changed (CL-SEN-16, CL-SEN-17).
 */
export function inOrder(cases: readonly CasesChange[]): CasesChanges | null {
  const correction = merged('stats_correction', cases);
  const newCases = merged('new_cases', cases);
  const baseline = merged('baseline_updated', cases);
  if (correction === null) {
    return withoutCorrection(newCases, baseline);
  }
  if (newCases === null) {
    return baseline === null ? [correction] : [correction, baseline];
  }
  return baseline === null ? [correction, newCases] : [correction, newCases, baseline];
}

/** Calls `hook` for each player once, in order, stopping at the first failure. */
async function forEachPlayer<E>(
  tx: Transaction,
  playerIds: readonly PlayerId[],
  hook: (tx: Transaction, playerId: PlayerId) => Promise<Result<undefined, E>>,
): Promise<Result<undefined, E>> {
  const once = new Set(playerIds);
  for (const playerId of once) {
    const called = await hook(tx, playerId);
    if (!called.ok) {
      return called;
    }
  }
  return ok(undefined);
}

/**
 * Calls, in the unit's transaction, the hooks that its changes call for (module map §2.4):
 * `onCasesChanged` once with the ordered list when a case changed, then
 * `onTeamHistoryChanged` and `onHistoryStored` once per player; the first failure is the
 * answer, and the caller rolls the unit back (CL-SEN-16, CL-SEN-17, CL-TAX-19, TRV-30).
 */
export async function callHooks<E>(
  tx: Transaction,
  changes: UnitChanges,
  hooks: FetchQueueHooks<E>,
): Promise<Result<undefined, E>> {
  const cases = inOrder(changes.cases);
  if (cases !== null) {
    const called = await hooks.onCasesChanged(tx, cases);
    if (!called.ok) {
      return called;
    }
  }
  const teams = await forEachPlayer(tx, changes.teamHistory, hooks.onTeamHistoryChanged);
  return teams.ok ? forEachPlayer(tx, changes.historyStored, hooks.onHistoryStored) : teams;
}
