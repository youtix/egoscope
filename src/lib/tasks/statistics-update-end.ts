// The final step of the daily statistics update (module map §4 `statistics-update`, step 5):
// what a run whose queue is drained still derives and records, in one transaction, and the
// result that its finding gives it (CL-TRV-23, CL-TRV-30).
import { requestDerivation } from '@/lib/calendar-events';
import { consolidate, markUnavailable } from '@/lib/games';
import { getParams } from '@/lib/params';
import { recordUpdateDay } from '@/lib/scheduler';

import { fetchQueueHooks } from './fetch-hooks';
import { competitionDayOfRun } from './statistics-update-guard';

import type { DerivationRefusal } from '@/lib/calendar-events';
import type { Transaction } from '@/lib/db';
import type { CasesChange, CasesChanges, DailyUpdateFinding } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const SOURCE_LATE: ChunkOutcome = { kind: 'done', result: 'source_late' };

/** The items of two lists, each once. */
const union = <T>(left: readonly T[], right: readonly T[]): readonly T[] => [
  ...new Set([...left, ...right]),
];

/**
 * The one list that `onCasesChanged` takes, one item per cause in the order new cases, then
 * baseline updated (CL-SEN-17): the changes of the consolidation, the box scores that became
 * unavailable joining its new cases; null when no case changed.
 */
function changesOf(
  consolidated: CasesChanges | null,
  unavailable: CasesChange<'new_cases'> | null,
): CasesChanges | null {
  if (unavailable === null) {
    return consolidated;
  }
  const changes: readonly CasesChanges[number][] = consolidated ?? [];
  const settled = changes.find((change) => change.cause === 'new_cases');
  const baseline = changes.find((change) => change.cause === 'baseline_updated');
  const newCases: CasesChange<'new_cases'> = {
    cause: 'new_cases',
    scope: {
      kind: 'statistics_update',
      playerIds: union(settled?.scope.playerIds ?? [], unavailable.scope.playerIds),
      gameIds: union(settled?.scope.gameIds ?? [], unavailable.scope.gameIds),
    },
  };
  return baseline === undefined ? [newCases] : [newCases, baseline];
}

/**
 * Throws on a refusal, which rolls the final step back and so ends the run as failed: neither
 * record of the step names an event type, the only thing that can be refused (CL-TAX-18).
 */
function assertAccepted(recorded: Result<undefined, DerivationRefusal>): void {
  if (!recorded.ok) {
    throw new Error(`The end of the statistics update was refused: ${recorded.error}.`);
  }
}

/**
 * The derivations that follow the passing of time and not an answer of the source (STA-33,
 * STA-35, CL-SEN-16): on a day when every file is unchanged no unit runs them, so the update
 * does, the games past their correction window consolidated, then the box scores missing for
 * too long marked unavailable, with the recalculation jobs of the cases they changed.
 */
async function settleGames(tx: Transaction, context: TaskContext): Promise<void> {
  const params = await getParams(tx);
  const derivation = { now: context.now, timeZone: params.get('display.timeZone') };
  const consolidated = await consolidate(tx, derivation);
  const unavailable = await markUnavailable(tx, derivation);
  const changes = changesOf(consolidated, unavailable);
  if (changes !== null) {
    assertAccepted(await fetchQueueHooks.onCasesChanged(tx, changes));
  }
}

/**
 * Ends the run of `context`, its queue drained, in one transaction (module map §4
 * `statistics-update`; STA-32, STA-33, STA-35, CL-SEN-16, CL-TRV-23, CL-TRV-30, TRV-30): the
 * derivations of a day without a new answer, the regular derivation request, and the day and
 * the last refresh on its own row, since a resumed run is a new row that has the day but not
 * the refresh. The run is "source late" when it found no refresh past its day's threshold,
 * and succeeded otherwise, after a day without games included.
 */
export async function endStatisticsUpdate(
  context: TaskContext,
  { found, lastRefreshAt }: DailyUpdateFinding,
): Promise<ChunkOutcome> {
  await context.db.transaction(async (tx) => {
    await settleGames(tx, context);
    assertAccepted(await requestDerivation(tx, { kind: 'regular', cause: 'statistics_update' }));
    await recordUpdateDay(tx, context.runId, {
      competitionDayOn: await competitionDayOfRun(tx, context.runId),
      lastRefreshSeenAt: lastRefreshAt,
    });
  });
  return found === 'no_refresh' ? SOURCE_LATE : SUCCEEDED;
}
