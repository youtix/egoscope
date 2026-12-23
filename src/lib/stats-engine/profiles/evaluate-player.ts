// Every case and every profile of one followed player, from his data (SEN-01 to SEN-27,
// SEN-32, SEN-36, IMP-18, CL-SEN-05, CL-SEN-06): each event attached to its measured game on its
// own and given its state, the events grouped into cases, each case measured against its
// season baseline, judged by the doubtful-case criteria and the owner's manual decisions
// and given its review flags (evaluate-cases.ts, evaluate-game.ts), then the profile of
// each type in its three views (profile-view.ts). Which stored case a group of events
// keeps, with its origin and its decisions, is the sensitivity module's
// (events-and-cases.md, 2.5): the caller answers it for each case.

import { dismissalExitsOf } from './case-counting';
import { evaluateCases } from './evaluate-cases';
import { casesByView, hasProfiles, hasTallyEvent } from './evaluate-trend';
import { profileViewValues } from './profile-view';

import type { Precedence } from '../measured-game/precedence';
import type { EngineParams, EventTypeId, PlayerEventId } from '../types';
import type { DismissedCase } from './case-counting';
import type {
  CaseEvaluation,
  EvaluatedCase,
  EvaluationType,
  PlayerEvaluationInput,
} from './evaluate-cases';
import type { ProfileViewValues } from './profile-view';

/** A profile of the player (SEN-19, SEN-21): its type, whether it is archived, its views. */
export type PlayerProfile = Readonly<{
  eventTypeId: EventTypeId;
  isArchived: boolean;
  views: readonly ProfileViewValues[];
}>;

/**
 * A player's evaluation (SEN-05, SEN-48, IMP-18, CL-SEN-05, CL-VUE-03, CL-IMP-17): his
 * cases, those that count and those measured apart, in the order of their earliest events;
 * his profiles; his cases all of whose events are dismissed, measured apart or kept, in the
 * same order; and the precedence of each of his historical events, the class that its
 * case's attachment used, to verify when a rule before the walk decides its case, in the
 * order of his cases, then of each case's events.
 */
export type PlayerEvaluation = Readonly<{
  cases: readonly EvaluatedCase[];
  profiles: readonly PlayerProfile[];
  dismissedCases: readonly DismissedCase[];
  precedences: ReadonlyMap<PlayerEventId, Precedence>;
}>;

/**
 * The profile of `type`, null when it has none (SEN-19, SEN-33, SEN-48, CL-SEN-26): a
 * validated or a withdrawn type has one while its tally holds an event, the events that
 * left it included, each of its dismissed events among them, and, while the birthday type
 * is validated, a player without a recorded birthday has one with an empty tally. It is
 * archived when the player or the type is withdrawn, and computed in full in each view all
 * the same, from the cases that count, each view reading the cases of the type that a
 * manual decision rules (SEN-27).
 */
function profileOf(
  type: EvaluationType,
  counted: readonly CaseEvaluation[],
  input: Pick<PlayerEvaluationInput, 'player' | 'events'> & Readonly<{ params: EngineParams }>,
): PlayerProfile | null {
  const { player } = input;
  const ofType = counted.filter(({ evaluated }) => evaluated.eventTypeId === type.eventTypeId);
  const exitReasons = [...type.exitReasons, ...dismissalExitsOf(input.events, type.eventTypeId)];
  const isBirthdayUnrecorded =
    !player.hasBirthday && type.calendarDerivation === 'birthday' && type.status === 'validated';
  const hasTally = hasTallyEvent(ofType, exitReasons) || isBirthdayUnrecorded;
  if (!hasTally || !hasProfiles(type.status)) {
    return null;
  }
  const cases = ofType.map(({ profileCase }) => profileCase);
  const manuallyDecidedCases = ofType
    .map(({ withoutDecision }) => withoutDecision)
    .filter((withoutDecision) => withoutDecision !== null);
  return {
    eventTypeId: type.eventTypeId,
    isArchived: player.isWithdrawn || type.status === 'withdrawn',
    views: casesByView(cases, exitReasons).map((part) =>
      profileViewValues({ ...part, manuallyDecidedCases }, input.params),
    ),
  };
}

/** The case of `evaluation` when all of its events are dismissed (SEN-48, CL-DET-15). */
function dismissedCaseOf({ counting, evaluated }: CaseEvaluation): readonly DismissedCase[] {
  return counting === 'counted'
    ? []
    : [{ counting, eventTypeId: evaluated.eventTypeId, eventIds: evaluated.eventIds }];
}

/**
 * Evaluates every case and every profile of one followed player (SEN-01 to SEN-27,
 * SEN-32, SEN-36, CL-SEN-05, CL-SEN-06, CL-SEN-26, JOU-14, VUE-03), whatever the order of
 * its inputs, to the bit. Each of his events of the given types is attached to its
 * measured game on its own, the first game he played after it with whichever team, and
 * given its state; the events of one type on one game form one case. A case whose gap is
 * computed is judged by the doubtful-case criteria, then by the manual decision made on
 * its game, and every case with a measured game gets its review flags, among them the
 * first game with a new team, which excludes nothing. The result of a game, its final
 * score, enters nothing: only his performance index is measured. Each validated or
 * withdrawn type then gets its profile in the views all cases, historical cases only and
 * tracked cases only, in the order of `types`, while its tally holds an event, archived
 * when the player or the type is withdrawn; a proposed or rejected type has none.
 * A dismissed event (SEN-48, DET-44, CL-VUE-03, CL-DET-15) stays in its case, out of every
 * calculation, and leaves its type's tally as an exit `dismissed`: a case that keeps an
 * event not dismissed counts from those events; a case all of whose events are dismissed
 * counts in no profile, and is named in `dismissedCases`, measured apart among his cases
 * when the last dismissal came at or after its expected game's scheduled start, kept and
 * among none of them otherwise. Each historical event gets the precedence its case was
 * decided with (IMP-18, CL-IMP-17), never classified a second time; a calendar-derived or
 * a detected event gets none.
 */
export function evaluatePlayer(
  input: PlayerEvaluationInput,
  params: EngineParams,
): PlayerEvaluation {
  const evaluations = evaluateCases(input, params);
  const counted = evaluations.filter(({ counting }) => counting === 'counted');
  const setting = { player: input.player, events: input.events, params };
  return {
    cases: evaluations
      .filter(({ counting }) => counting !== 'kept')
      .map(({ evaluated }) => evaluated),
    profiles: input.types.flatMap((type) => profileOf(type, counted, setting) ?? []),
    dismissedCases: evaluations.flatMap((evaluation) => dismissedCaseOf(evaluation)),
    precedences: new Map(evaluations.flatMap(({ precedences }) => precedences)),
  };
}
