// What the next recalculation writes for the cases of given events (Lot 2: CL-SEN-16,
// CL-DET-09, CL-DET-15, CL-SUI-19; tracking-and-validation.md section 2.4): the player
// evaluated in the caller's transaction by the loader, the engine and the case writer's
// choice of the kept case, as a job's unit does, with nothing written. A caller that records
// a decision on a tracked case compares two of its answers, one before its own write and one
// after; no rule of the engine is copied here.
import 'server-only';

import { firstCoveredSeason } from '@/lib/games';
import { ok } from '@/lib/result';
import { evaluatePlayer } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import { originOf, present } from './case-rows';
import { readState, targetsOf } from './case-store';
import { buildPlayerInput } from './inputs';
import { storedCasesOf } from './recalculated-kept-cases';
import { isMeasuredGameEstablished } from './tracked-case-timing';

import type { CaseStatusReason } from './calculation-values';
import type { CaseStatus } from './case-queries';
import type { Target } from './case-store';
import type { SourceNotConfigured } from './job-units';
import type { MeasuredGameStart, StoredCaseReader } from './recalculated-kept-cases';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  CaseId,
  CaseOrigin,
  DismissedCase,
  EvaluatedCase,
  GameId,
  PlayerEvaluation,
  PlayerEvaluationInput,
  PlayerEventId,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * The events whose cases are read, of one player, and the dismissals and reinstatements
 * that the caller's change would store and has not stored yet: each event with the instant
 * of its dismissal, or null for a reinstatement.
 */
export type RecalculatedCasesQuery = Readonly<{
  playerId: string;
  eventIds: readonly PlayerEventId[];
  assumedDismissals?: ReadonlyMap<PlayerEventId, EpochMs | null>;
}>;

/**
 * The case of an event as the next recalculation writes it: the stored case it keeps, null
 * for a new one; its events; its origin; how it counts; its state and reference instant; and
 * its measured game, the value of `cases.measured_game_id`, with that game's scheduled start.
 */
export type RecalculatedCase = Readonly<{
  caseId: CaseId | null;
  eventIds: readonly [PlayerEventId, ...PlayerEventId[]];
  origin: CaseOrigin;
  counting: DismissedCase['counting'] | 'counted';
  status: CaseStatus;
  statusReason: CaseStatusReason | null;
  referenceInstantAt: EpochMs | null;
  measuredGame: MeasuredGameStart | null;
  isMeasuredGameEstablished: boolean;
}>;

/** Why no case is read: the player is not followed, or the statistics source is not configured. */
export type RecalculatedCasesRefusal = Readonly<{ kind: 'player_not_found' }> | SourceNotConfigured;

/** What a case is in the answer besides its stored case, its events, its origin and its counting. */
type CaseValues = Pick<
  RecalculatedCase,
  'status' | 'statusReason' | 'referenceInstantAt' | 'measuredGame' | 'isMeasuredGameEstablished'
>;

/** A player's input, with the assumptions in place, and what the engine made of it. */
type Evaluated = Readonly<{ input: PlayerEvaluationInput; evaluation: PlayerEvaluation }>;

const NO_ASSUMPTIONS: ReadonlyMap<PlayerEventId, EpochMs | null> = new Map();

/**
 * The input with each assumed dismissal or reinstatement in place of the stored one; an
 * assumption on an event that is not one of his detected events is a bug of the caller.
 */
function withAssumptions(
  input: PlayerEvaluationInput,
  assumed: ReadonlyMap<PlayerEventId, EpochMs | null>,
): PlayerEvaluationInput {
  for (const eventId of assumed.keys()) {
    const event = input.events.find((each) => each.eventId === eventId);
    if (event?.stateEvent.origin !== 'detected') {
      throw new Error(`Event ${String(eventId)} is not one of the player's detected events`);
    }
  }
  return {
    ...input,
    events: input.events.map((event) => {
      const dismissedAt = assumed.get(event.eventId);
      const { stateEvent } = event;
      return dismissedAt === undefined || stateEvent.origin !== 'detected'
        ? event
        : { ...event, stateEvent: { ...stateEvent, dismissedAt } };
    }),
  };
}

/**
 * Evaluates the player of `query` from the stored data as `tx` sees them, with the
 * parameters in force and the query's assumptions in place (SEN-36, CL-SEN-16).
 */
async function evaluationOf(
  tx: Transaction,
  query: RecalculatedCasesQuery,
): Promise<Result<Evaluated, RecalculatedCasesRefusal>> {
  const season = firstCoveredSeason();
  if (!season.ok) {
    return season;
  }
  const { playerId } = query;
  const built = await buildPlayerInput(tx, { playerId, firstCoveredSeason: season.value });
  if (!built.ok) {
    return built;
  }
  const input = withAssumptions(built.value.input, query.assumedDismissals ?? NO_ASSUMPTIONS);
  return ok({ input, evaluation: evaluatePlayer(input, built.value.params) });
}

/** The measured game `gameId` with its scheduled start among his team games, none without a game. */
function measuredGameOf(
  gameId: GameId | null,
  input: PlayerEvaluationInput,
): MeasuredGameStart | null {
  if (gameId === null) {
    return null;
  }
  const teamGame = input.teamGames.find(({ game }) => game.id === gameId);
  const { scheduledStartAt } = present(teamGame, `team game ${String(gameId)}`).game;
  return { gameId, scheduledStartAt: toEpochMs(scheduledStartAt) };
}

/** The state, reference instant and measured game of an evaluated case, as the write stores them. */
function evaluatedValues(evaluated: EvaluatedCase, input: PlayerEvaluationInput): CaseValues {
  const { status, statusReason, referenceInstantAt, measuredGameId } = evaluated;
  return {
    status,
    statusReason,
    referenceInstantAt: referenceInstantAt === null ? null : toEpochMs(referenceInstantAt),
    measuredGame: measuredGameOf(measuredGameId, input),
    isMeasuredGameEstablished: isMeasuredGameEstablished(evaluated),
  };
}

/**
 * The answer for a kept case (CL-DET-15, CL-VUE-03): the stored case of its
 * earliest-recorded event as the write leaves it, the row as it is unless a case of the
 * write keeps it; none when that event has no case, since no case is written for it.
 */
function keptAnswer(
  keptCase: DismissedCase,
  of: Readonly<{
    storedCaseOf: StoredCaseReader;
    targets: readonly Target[];
    input: PlayerEvaluationInput;
  }>,
): RecalculatedCase | null {
  const stored = of.storedCaseOf(keptCase);
  if (stored === null) {
    return null;
  }
  const { caseId, origin, status, statusReason, referenceInstantAt, measuredGame } = stored;
  const writer = of.targets.find(({ kept }) => kept?.id === caseId);
  const values =
    writer === undefined
      ? {
          status,
          statusReason,
          referenceInstantAt,
          measuredGame,
          isMeasuredGameEstablished: isMeasuredGameEstablished(stored),
        }
      : evaluatedValues(writer.evaluated, of.input);
  return { caseId, eventIds: keptCase.eventIds, origin, counting: 'kept', ...values };
}

/** The answer for the event `eventId`: its evaluated case, else its kept case, else none. */
function answerOf(
  eventId: PlayerEventId,
  of: Readonly<{
    targets: readonly Target[];
    dismissedCases: readonly DismissedCase[];
    storedCaseOf: StoredCaseReader;
    input: PlayerEvaluationInput;
  }>,
): RecalculatedCase | null {
  const hasEvent = ({ eventIds }: Readonly<{ eventIds: readonly PlayerEventId[] }>) =>
    eventIds.includes(eventId);
  const target = of.targets.find(({ evaluated }) => hasEvent(evaluated));
  if (target === undefined) {
    const keptCase = of.dismissedCases.find((dismissed) => hasEvent(dismissed));
    return keptCase === undefined ? null : keptAnswer(keptCase, of);
  }
  const { evaluated, kept } = target;
  // A dismissed case that the evaluation holds is measured apart: a kept one is in no target.
  const isApart = of.dismissedCases.some((dismissed) => hasEvent(dismissed));
  return {
    caseId: kept === null ? null : kept.id,
    eventIds: evaluated.eventIds,
    origin: originOf(target),
    counting: isApart ? 'measured_apart' : 'counted',
    ...evaluatedValues(evaluated, of.input),
  };
}

/**
 * Reads, in the caller's transaction `tx`, what the next recalculation writes for the case
 * of each of the events `query.eventIds` of the player `query.playerId` (SEN-05, SEN-07,
 * SEN-48, CL-SEN-05, CL-SEN-16, CL-VUE-03, CL-DET-09, CL-DET-15, CL-SUI-19), one key per
 * distinct id in the order given. It evaluates him as a job's unit does, from the stored
 * data as `tx` sees them, its own uncommitted writes included, through the loader, the
 * engine and the case writer's choice of the kept case, and writes nothing: every
 * statement is a `select` that locks no row, and it opens no savepoint.
 *
 * Each answer gives the stored case that the write keeps, null for a new case; the case's
 * events; its origin, the stored case's own or, for a new case, that of its
 * earliest-recorded event; how it counts, `counted`, `measured_apart` when all its events are
 * dismissed, the last at or after the scheduled start of its expected game, or `kept`
 * otherwise; its status, reason and reference instant; its measured game, the very value
 * that the write puts in `cases.measured_game_id`, whatever the status, with that game's
 * scheduled start; and whether that game is established, a separate field that never
 * filters the game. A kept case is the stored case of its earliest-recorded event as the
 * write leaves it, null when that event has no case. An event that the evaluation does not
 * hold, an unknown id, another player's event or a calendar-derived event whose game is no
 * longer his, gives null.
 *
 * `query.assumedDismissals` gives each event the dismissal instant that the caller's change
 * would store, or null for a reinstatement, in place of the stored one; an assumption on an
 * event that is not one of his detected events is a bug of the caller, thrown.
 *
 * A caller compares two answers of this read, one before its write and one after, never an
 * answer with the stored case, which a pending job can leave stale. For an answer to still
 * hold at its commit, the caller holds, before the read, the followed player's row locked
 * `for update`, then the rows of the events it changes, which the operations of `events`
 * lock `for update`: without the player's lock, two dismissals of the two last events of
 * one case, made at once, would each see the other not dismissed. A recalculation unit
 * takes neither lock: it can write the player's cases between the read and the caller's
 * commit, but only what the committed data gave, and the caller's own job follows. The read
 * evaluates with the parameters in force, where a job evaluates with the snapshot it took
 * when it started (TRV-35). It records nothing: when an answer shows an event in another
 * stored case than its former one, the exit of the emptied case is the regrouping
 * reaction's, during the job's write. Refused when the player is not followed or the
 * statistics source is not configured.
 */
export async function recalculatedCasesOf(
  tx: Transaction,
  query: RecalculatedCasesQuery,
): Promise<Result<ReadonlyMap<PlayerEventId, RecalculatedCase | null>, RecalculatedCasesRefusal>> {
  const { eventIds, playerId } = query;
  if (eventIds.length === 0) {
    return ok(new Map());
  }
  const player = await evaluationOf(tx, query);
  if (!player.ok) {
    return player;
  }
  const { input, evaluation } = player.value;
  const { cases: evaluatedCases, dismissedCases } = evaluation;
  const results = { playerId, cases: evaluatedCases };
  const targets = targetsOf(results, await readState(tx, results));
  const keptCases = dismissedCases.filter(({ counting }) => counting === 'kept');
  const storedCaseOf = await storedCasesOf(tx, keptCases);
  const of = { targets, dismissedCases, storedCaseOf, input };
  return ok(new Map(eventIds.map((eventId) => [eventId, answerOf(eventId, of)])));
}
