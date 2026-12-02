// The owner's decisions that touch a tracked case, as the validation table reads them (SUI-16,
// SUI-17, CL-DET-09, CL-DET-15, CL-SUI-03, CL-SUI-10). Every decision is stored with its effect
// whatever its position; whether it came after tip-off is derived on each read, against the
// measured game once established, else the expected game, else "before", so that a
// later-established game reclassifies it. A measured-game change also keeps the start of the
// game it replaced, and is a post-tip-off decision when it came at or after that start too: a
// change made after seeing that game's result stays visible once the case points to a later
// game (CL-SUI-03). A case is touched as soon as one of its decisions is a post-tip-off
// decision: it tests nothing and shows once, by the effect of its latest decision, whether
// that one came after tip-off or not. A case all of whose events are dismissed leaves every
// calculation: it shows nowhere when no decision touched it and the dismissal that left none
// of its events came before tip-off, and only among the cases now out of the counts
// otherwise. A parameter change is no decision (CL-SUI-04).

import { valuesOf } from '../cases/case-state';
import { isDetectedAfterTipOff } from '../measured-game/late-detection';

import type { EpochMs } from '../types';

// The glossary's effects, in its order, which is also the precedence of two decisions taken
// at the same instant: an exit, then an entry, then a measured-game change.
const POST_TIP_OFF_DECISION_EFFECTS = valuesOf(['exit', 'entry', 'measured_game_change']);

/**
 * The effect of a tracked-case decision (SUI-17, CL-SUI-10), the glossary's
 * `PostTipOffDecisionEffect`: the case left the counts, entered them, or changed its measured
 * game.
 */
export type PostTipOffDecisionEffect = (typeof POST_TIP_OFF_DECISION_EFFECTS)[number];

/**
 * A decision recorded on a tracked case (SUI-17, CL-SUI-03): its effect, its instant, and,
 * for a measured-game change, the scheduled start, as known at that instant, of the game it
 * replaced, the measured game or else the expected game; null when the case pointed to no
 * game, and for an exit or an entry.
 */
export type TrackedCaseDecision = Readonly<{
  effect: PostTipOffDecisionEffect;
  decidedAt: EpochMs;
  replacedGameStartAt: EpochMs | null;
}>;

/**
 * The games a decision's position is derived against (CL-DET-15, CL-SUI-13): the last known
 * scheduled start of the case's measured game, null until one is established, and of its
 * expected game, null while none is known.
 */
export type TipOffGames = Readonly<{
  measuredGameStartAt: EpochMs | null;
  expectedGameStartAt: EpochMs | null;
}>;

/**
 * What the table reads of a tracked case's decisions (SUI-16, SUI-17, CL-DET-09): its games,
 * its decisions in any order, and, when all of its events are dismissed, the instant of the
 * dismissal that left none of them undismissed, null while one of them is not dismissed.
 */
export type DecisionStandingInput = TipOffGames &
  Readonly<{
    decisions: readonly TrackedCaseDecision[];
    allEventsDismissedAt: EpochMs | null;
  }>;

/**
 * Where the owner's decisions leave a tracked case in the validation table (SUI-16, SUI-17,
 * CL-SUI-10): `untouched`, it counts by its own situation; `removed`, it shows nowhere; or the
 * effect under which it shows among the post-tip-off counts.
 */
export type DecisionStanding = 'untouched' | 'removed' | PostTipOffDecisionEffect;

/**
 * Whether an instant is after tip-off (SUI-17, CL-DET-15, CL-SUI-13): at or after the
 * scheduled start of the measured game once established, otherwise of the expected game; with
 * neither known, it is before. The rule is that of the "detected after tip-off" mark.
 */
export function isPostTipOff(instant: EpochMs, games: TipOffGames): boolean {
  return isDetectedAfterTipOff({
    createdAt: instant,
    measuredGameStartAt: games.measuredGameStartAt,
    expectedGameStartAt: games.expectedGameStartAt,
  });
}

/**
 * Whether a decision on a tracked case is a post-tip-off decision (SUI-17, CL-SUI-03,
 * CL-DET-15): its instant is after tip-off of the case's current game, as `isPostTipOff` says,
 * or it is a measured-game change at or after the start of the game it replaced. An exit or an
 * entry is judged against the current game alone.
 */
export function isPostTipOffDecision(decision: TrackedCaseDecision, games: TipOffGames): boolean {
  return (
    isPostTipOff(decision.decidedAt, games) ||
    (decision.effect === 'measured_game_change' &&
      decision.replacedGameStartAt !== null &&
      decision.replacedGameStartAt <= decision.decidedAt)
  );
}

/**
 * Gives where the owner's decisions leave a tracked case (SUI-16, SUI-17, CL-DET-09,
 * CL-DET-15, CL-SUI-03, CL-SUI-10). The case is touched when any of its decisions is a
 * post-tip-off decision (`isPostTipOffDecision`). A case all of whose events are dismissed is
 * `removed` when no decision touched it and the dismissal that left none of them came before
 * tip-off, and an `exit` otherwise, so that a sorting made after seeing a result stays
 * visible. Otherwise a touched case stands by the effect of its latest decision, post-tip-off
 * or not, `exit`, `entry` or `measured_game_change`; of two decisions at the same instant, an
 * exit counts as the later, then an entry. A case that no decision touched is `untouched`, so
 * that dismissing or reinstating one event of a case that keeps another counts apart only
 * through the decision recorded for it.
 */
export function decisionStanding(input: DecisionStandingInput): DecisionStanding {
  const { decisions, allEventsDismissedAt } = input;
  const isTouched = decisions.some((decision) => isPostTipOffDecision(decision, input));
  if (allEventsDismissedAt !== null) {
    return isTouched || isPostTipOff(allEventsDismissedAt, input) ? 'exit' : 'removed';
  }
  // The latest decisions of a touched case, none for an untouched one.
  const latestAt = Math.max(...decisions.map(({ decidedAt }) => decidedAt));
  const latest = decisions.filter((decision) => isTouched && decision.decidedAt === latestAt);
  const latestEffect = POST_TIP_OFF_DECISION_EFFECTS.find((effect) =>
    latest.some((decision) => decision.effect === effect),
  );
  return latestEffect ?? 'untouched';
}
