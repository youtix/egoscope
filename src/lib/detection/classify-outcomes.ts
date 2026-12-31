// What the answers of the language model make of an item of the queue, decided without a
// database, a clock or a parameter, which the caller passes in: the attempts that a cycle
// still allows, the merge of the answers of successive submissions (DET-22, CL-DET-03), why a
// run stops (DET-08, CL-DET-04, TRV-06) and what becomes of each fact before grouping (DET-20,
// DET-24). Internal to the module, for the classification of the queue.
import { checkAnswer } from '@/lib/ai-exchange';
import { eventIdOf } from '@/lib/events';
import { hasAnswer } from '@/lib/language-model';
import { err, ok } from '@/lib/result';

import type { ModelFact } from './grouping-create';
import type { handOverFact } from './proposal-facts';
import type { ArticlePartRow } from './types';
import type {
  CheckedFact,
  CheckedPart,
  CheckedText,
  CheckedValidatedTypeFact,
  ClassificationRequest,
} from '@/lib/ai-exchange';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type {
  ChainStep,
  LanguageModelError,
  ModelAnswer,
  ProviderOutcome,
} from '@/lib/language-model';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** A part of an article as it was submitted, with the attempts its cycle had used before (CL-DET-03). */
export type SubmittedPart = Readonly<
  Pick<ArticlePartRow, 'id' | 'articleId' | 'playerId' | 'cycleAttempts' | 'queuedAt'>
>;

/**
 * The usable answer of a part (DET-16, DET-53): its facts, possibly none, who gave it, as
 * `<ProviderName>/<model identifier>`, and the submission of its cycle that did, from 1.
 */
type UsableAnswer = Readonly<{
  facts: readonly CheckedFact[];
  modelId: string;
  attemptNumber: number;
}>;

/**
 * What a classification made of one submitted part (DET-22, CL-DET-03): `answered`; or
 * without a usable answer, `waiting` while its cycle has submissions left and `failed` once
 * it has none, with the attempts that the cycle has used.
 */
export type PartOutcome = Readonly<{ part: SubmittedPart }> &
  (
    | (Readonly<{ kind: 'answered' }> & UsableAnswer)
    | Readonly<{ kind: 'waiting' | 'failed'; attempts: number }>
  );

/** The bounds of one classification: `detection.classificationAttempts` and `events.maxDescriptionLength`. */
type AnswerLimits = Readonly<{ maxAttempts: number; maxDescriptionLength: number }>;

/** Why the chain submits again: a part without a usable answer still has a submission of its own. */
type PartsUnusable = Readonly<{ kind: 'parts_unusable' }>;

/** The three functions that a caller of the chain needs to merge its answers (see `collectAnswers`). */
type AnswerCollector = Readonly<{
  observe: (outcome: ProviderOutcome) => void;
  validate: (answer: ModelAnswer) => Result<null, PartsUnusable>;
  settle: () => readonly PartOutcome[];
}>;

/**
 * The most submissions that one of `parts` may still have in its cycle, of `maxAttempts`,
 * the first included (DET-22, CL-DET-03): 0 when they have all used theirs, a maximum
 * lowered below what they used included.
 */
export function attemptsLeft(parts: readonly SubmittedPart[], maxAttempts: number): number {
  return Math.max(0, ...parts.map(({ cycleAttempts }) => maxAttempts - cycleAttempts));
}

/** The facts that `checked` gives for `part`, possibly none, or null when it is unusable for it. */
function usableFacts(
  checked: readonly CheckedPart[],
  part: SubmittedPart,
): readonly CheckedFact[] | null {
  const found = checked.find(
    ({ articleId, playerId }) => articleId === String(part.articleId) && playerId === part.playerId,
  );
  if (found === undefined || found.kind === 'unusable') {
    return null;
  }
  return found.kind === 'facts' ? found.facts : [];
}

/**
 * Merges, part by part, the answers that the successive submissions of `request` get for
 * `parts` (DET-08, DET-22, CL-DET-03):
 * - `observe`, which the caller's budget calls with each outcome that it let through, in
 *   order and before the chain reads it, counts the submissions: the outcomes that came with
 *   an answer, usable or not. A refusal and a call without an answer count for nothing. The
 *   count is taken there because an answer that the provider itself refused never reaches
 *   `validate`, and the chain gives no step when it succeeds;
 * - `validate`, for the chain, keeps the usable answer of each part that has none yet and has
 *   not used its own submissions, and accepts the answer once no part can gain from another
 *   submission;
 * - `settle` gives the outcome of each part, in their order, however the classification
 *   ended: a usable answer is given even when the chain ended without one for every part.
 */
export function collectAnswers(
  request: ClassificationRequest,
  parts: readonly SubmittedPart[],
  { maxAttempts, maxDescriptionLength }: AnswerLimits,
): AnswerCollector {
  const answers = new Map<SubmittedPart['id'], UsableAnswer>();
  let submissions = 0;

  const canGain = (part: SubmittedPart): boolean =>
    !answers.has(part.id) && part.cycleAttempts + submissions < maxAttempts;

  function keep(part: SubmittedPart, checked: readonly CheckedPart[], modelId: string): void {
    const attemptNumber = part.cycleAttempts + submissions;
    if (answers.has(part.id) || attemptNumber > maxAttempts) {
      return;
    }
    const facts = usableFacts(checked, part);
    if (facts !== null) {
      answers.set(part.id, { facts, modelId, attemptNumber });
    }
  }

  function outcomeOf(part: SubmittedPart): PartOutcome {
    const answer = answers.get(part.id);
    if (answer !== undefined) {
      return { part, kind: 'answered', ...answer };
    }
    return canGain(part)
      ? { part, kind: 'waiting', attempts: part.cycleAttempts + submissions }
      : { part, kind: 'failed', attempts: Math.max(part.cycleAttempts, maxAttempts) };
  }

  return {
    observe: (outcome) => {
      if (outcome.ok || hasAnswer(outcome.error)) {
        submissions += 1;
      }
    },
    validate: ({ raw, provider, model }) => {
      const checked = checkAnswer(raw, request, { maxDescriptionLength });
      for (const part of parts) {
        keep(part, checked, `${provider}/${model}`);
      }
      return parts.some((part) => canGain(part)) ? err({ kind: 'parts_unusable' }) : ok(null);
    },
    settle: () => parts.map((part) => outcomeOf(part)),
  };
}

// The length of the providers' rolling minute. A limit that frees its provider within it lets
// a later tick call again, whether it is a limit per minute or a day's about to be reset.
const ROLLING_MINUTE_MS = 60_000;

/**
 * Why a run stops submitting (DET-08, DET-11, CL-DET-04): the cause that the classification
 * incident takes, or `minute_limit`, which is no stop: the caller ends its portion, and a
 * later tick resumes it.
 */
export type StopReason = QuotaIncidentCause | 'minute_limit';

const isWithinMinute = (delayMs: number | null): boolean =>
  delayMs !== null && delayMs <= ROLLING_MINUTE_MS;

/** What a provider's failure says of it, null when it came with an answer (TRV-06). */
function holdOfFailure(error: LanguageModelError): StopReason | null {
  if (error.kind === 'rate_limited' && isWithinMinute(error.retryAfterMs)) {
    return 'minute_limit';
  }
  if (error.kind === 'rate_limited' || error.kind === 'quota_refused') {
    return 'refused_before_limit';
  }
  return hasAnswer(error) ? null : 'not_answering';
}

/** What holds the provider of `step` at the instant `at`, or null when it gave an answer. */
function holdOf(step: ChainStep<unknown>, at: EpochMs): StopReason | null {
  if (step.kind === 'unusable') {
    return null;
  }
  if (step.kind === 'failed') {
    return holdOfFailure(step.error);
  }
  const delayMs = step.availableAt === null ? null : step.availableAt - at;
  return isWithinMinute(delayMs) ? 'minute_limit' : 'limit_reached';
}

/**
 * Why the run stops after a classification that ended `unanswered` with `steps`, at the
 * instant `at` (DET-08, DET-11, CL-DET-04, TRV-06): `minute_limit` when a provider is held for
 * a minute at most; otherwise the cause of the first provider held by a quota, `limit_reached`
 * for a deferral and `refused_before_limit` for a refusal, before `not_answering`, since the
 * queue resumes at a quota's reset only when the incident names a quota; null when nothing
 * held a provider, as when the call's time had come. The chain passes a provider by as soon
 * as it is held, so a step that holds one is its last.
 */
export function stopOf(steps: readonly ChainStep<unknown>[], at: EpochMs): StopReason | null {
  const holds = steps.map((step) => holdOf(step, at)).filter((hold) => hold !== null);
  return holds.includes('minute_limit')
    ? 'minute_limit'
    : (holds.find((hold) => hold !== 'not_answering') ?? holds[0] ?? null);
}

/** A fact that grouping never sees, with the reason why it is not relevant (DET-20, DET-24). */
export type ClosedFact = Readonly<{
  reason: 'below_threshold' | 'old_fact';
  columns: ModelFact;
}>;

type WithoutResult<Fact> = Fact extends unknown ? Omit<Fact, 'classificationResultId'> : never;

/** A fact for the taxonomy (DET-34), as `handOverFact` takes it once its result is stored. */
export type TaxonomyFact = Readonly<WithoutResult<Parameters<typeof handOverFact>[1]>>;

/**
 * The facts of one part, sorted before grouping (DET-20, DET-24, DET-34): those that close at
 * once, those that grouping takes and those that the taxonomy takes, each list in the order
 * of the answer, with the number of descriptions replaced (DET-55, CL-DET-25).
 */
export type JudgedFacts = Readonly<{
  closed: readonly ClosedFact[];
  toGroup: readonly ModelFact[];
  toTaxonomy: readonly TaxonomyFact[];
  descriptionsReplaced: number;
}>;

const textOf = (checked: CheckedText): string | null => (checked.kept ? checked.text : null);

function columnsOf(fact: CheckedValidatedTypeFact): ModelFact {
  const { eventTypeId, detectionConfidence, novelty, playerEventId, timingHintOn, context } = fact;
  return {
    eventTypeId,
    detectionConfidence,
    description: textOf(fact.description),
    novelty,
    designatedEventId: playerEventId === null ? null : eventIdOf(playerEventId),
    timingHintOn,
    injuryReturn: context.injuryReturn,
    gameStakes: context.gameStakes,
    justification: textOf(fact.justification),
  };
}

function taxonomyFactOf(fact: Exclude<CheckedFact, CheckedValidatedTypeFact>): TaxonomyFact {
  const justification = textOf(fact.justification);
  return fact.kind === 'known_entry'
    ? { kind: fact.kind, eventTypeId: fact.eventTypeId, justification }
    : {
        kind: fact.kind,
        suggestedTypeName: textOf(fact.suggestedTypeName),
        suggestedTypeDefinition: textOf(fact.suggestedTypeDefinition),
        justification,
      };
}

/** Why `fact` closes before grouping, its confidence judged before its novelty, or null. */
function closingReason(
  fact: CheckedValidatedTypeFact,
  threshold: number,
): ClosedFact['reason'] | null {
  if (fact.detectionConfidence < threshold) {
    return 'below_threshold';
  }
  return fact.novelty === 'old_fact' ? 'old_fact' : null;
}

/**
 * Sorts the facts of one part before grouping (DET-20, DET-24, DET-34): a validated-type
 * fact under `threshold`, the detection threshold, closes as `below_threshold`, one that
 * reaches it but only returns to an old fact as `old_fact`, and the others go to grouping; a
 * new-type or known-entry fact, which has neither confidence nor novelty, goes to the
 * taxonomy. A text that the checks did not keep is null in the three lists (DET-21,
 * CL-DET-18), and each description among them is counted (CL-DET-25).
 */
export function judgeFacts(facts: readonly CheckedFact[], threshold: number): JudgedFacts {
  const closed: ClosedFact[] = [];
  const toGroup: ModelFact[] = [];
  const toTaxonomy: TaxonomyFact[] = [];
  let descriptionsReplaced = 0;
  for (const fact of facts) {
    if (fact.kind !== 'validated_type') {
      toTaxonomy.push(taxonomyFactOf(fact));
      continue;
    }
    const reason = closingReason(fact, threshold);
    const columns = columnsOf(fact);
    if (reason === null) {
      toGroup.push(columns);
    } else {
      closed.push({ reason, columns });
    }
    descriptionsReplaced += fact.description.kept ? 0 : 1;
  }
  return { closed, toGroup, toTaxonomy, descriptionsReplaced };
}
