/**
 * The check by hand of the classification model (CA-DET-11, DET-19), which the owner runs
 * once the language-model keys are entered and before the first collection, never in CI:
 * it sends each invented sample article of `data/fixtures/detection/model-check/`, alone,
 * through the configured provider chain, with the request and the answer checks that
 * detection uses, the nine candidate sheets taken as validated, and prints for each article
 * the provider and the model that answered, the facts expected and the facts obtained. The
 * samples hold the DET-19 pair: the same public criticism, once alone and once followed by
 * a 40-point game, which the model must judge the same way. It exits non-zero on a mismatch
 * or on an article without a usable answer, and names it. Its few calls count against the
 * providers' daily allocation. Run with
 * `bun --conditions=react-server scripts/check-detection-model.ts`.
 */
import {
  buildClassificationRequest,
  checkAnswer,
  CLASSIFICATION_ANSWER_SCHEMA,
  classificationInstructions,
  classificationRequestText,
} from '@/lib/ai-exchange';
import { languageModel } from '@/lib/language-model';
import { storedValueOf } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';
import samples from '@data/fixtures/detection/model-check/samples.json';
import candidateSheets from '@data/seeds/event-types.json';

import type {
  CheckedFact,
  CheckedPart,
  ClassificationArticleInput,
  ClassificationListEntry,
  ClassificationRequest,
  ClassificationTypeSheet,
} from '@/lib/ai-exchange';
import type {
  Budget,
  ChainStep,
  Classification,
  LanguageModel,
  LanguageModelAccessError,
  ModelAnswer,
  ModelChoice,
  ClassificationRequest as PortRequest,
  ProviderName,
} from '@/lib/language-model';
import type { Result } from '@/lib/result';

/** A fact that a sample expects for one of its players. */
type ExpectedFact = Readonly<{ type: string; novelty: string }>;

/** An invented article, with its recognized players and the facts expected for each. */
type Sample = Readonly<{
  id: string;
  title: string;
  excerpt: string;
  outlet: string;
  publishedAt: number;
  outletOffsetMinutes: number;
  players: readonly Readonly<{
    id: string;
    displayName: string;
    variants: readonly string[];
    expected: readonly ExpectedFact[];
  }>[];
}>;

/** A part of the answer that the checks found unusable. */
type UnusablePart = Extract<CheckedPart, Readonly<{ kind: 'unusable' }>>;

/** What the check of one article found, and the lines that say it. */
type ArticleCheck = Readonly<{ isMatch: boolean; lines: readonly string[] }>;

const SAMPLES: readonly Sample[] = samples;

// The deadline of one classification: a model answers one article well within it.
const CALL_TIMEOUT_MS = 120_000;

// The parameters at their registry defaults, which hold before the owner changes any.
const PARAMETERS = {
  maxDescriptionLength: storedValueOf('events.maxDescriptionLength', undefined),
  groupingWindowHours: storedValueOf('detection.groupingWindowHours', undefined),
};
const ATTEMPTS = storedValueOf('detection.classificationAttempts', undefined);
const MODELS: ModelChoice = {
  primaryModel: storedValueOf('languageModel.primaryModel', undefined),
  fallbackModel: storedValueOf('languageModel.fallbackModel', undefined),
};

// The parameter that chooses the model of each provider (DET-08).
const MODEL_PARAMETER: Readonly<Record<ProviderName, string>> = {
  workersAi: 'languageModel.primaryModel',
  groq: 'languageModel.fallbackModel',
};

// A sheet's coverage threshold, when the seed gives both of its values, as the stored
// sheet holds it (CL-TAX-14).
function coverageThresholdOf(
  outlets: number | undefined,
  days: number | undefined,
): ClassificationTypeSheet['coverageThreshold'] {
  return outlets === undefined || days === undefined ? null : { outlets, days };
}

// The candidate sheets taken as validated, each with its coverage threshold, which the
// request appends to its dating rule (CL-TAX-14); the calendar-derived ones go as
// calendar-handled types, which the request leaves out of the validated types (ADR 0015,
// CL-DET-22).
const VALIDATED_TYPES: readonly ClassificationTypeSheet[] = candidateSheets.map((sheet) => ({
  id: sheet.id,
  name: sheet.name,
  definition: sheet.definition,
  inclusionCriteria: sheet.inclusionCriteria,
  exclusionCriteria: sheet.exclusionCriteria,
  datingRule: sheet.datingRule,
  knownInAdvance: sheet.knownInAdvance,
  isCalendarDerived: sheet.calendarDerivation !== null,
  coverageThreshold: coverageThresholdOf(
    sheet.coverageThresholdOutlets,
    sheet.coverageThresholdDays,
  ),
  genericExample: sheet.genericExample,
}));
const CALENDAR_TYPES: readonly ClassificationListEntry[] = VALIDATED_TYPES.filter(
  (sheet) => sheet.isCalendarDerived,
).map(({ id, name, definition }) => ({ id, name, definition }));

// The check is no part of the app's quota: every call goes through.
const UNGUARDED: Budget = async (_provider, call) => ok(await call());

function articleInput(sample: Sample): ClassificationArticleInput {
  return {
    id: sample.id,
    title: sample.title,
    excerpt: sample.excerpt,
    outletName: sample.outlet,
    retainedPublishedAt: sample.publishedAt,
    outletOffsetMinutes: sample.outletOffsetMinutes,
    retainedPublishedAtPrecision: 'exact',
    players: sample.players.map(({ id, displayName, variants }) => ({
      id,
      displayName,
      variants,
      events: [],
    })),
  };
}

// The port's request: the instructions, then the one article, whose text is the whole
// request of detection.md section 5.1, the validated sheets and the lists included.
function portRequestOf(request: ClassificationRequest, articleId: string): PortRequest {
  return {
    staticPart: {
      instructions: classificationInstructions(PARAMETERS),
      typeSheets: '',
      doNotRepropose: '',
    },
    articles: [{ id: articleId, text: classificationRequestText(request) }],
    schema: CLASSIFICATION_ANSWER_SCHEMA,
  };
}

// The checks of the answer: usable when none of its parts is unusable.
function validatorFor(
  request: ClassificationRequest,
): (answer: ModelAnswer) => Result<readonly CheckedPart[], readonly UnusablePart[]> {
  return (answer) => {
    const parts = checkAnswer(answer.raw, request, PARAMETERS);
    const unusable = parts.filter((part): part is UnusablePart => part.kind === 'unusable');
    return unusable.length === 0 ? ok(parts) : err(unusable);
  };
}

async function classify(
  model: LanguageModel,
  sample: Sample,
): Promise<Classification<readonly CheckedPart[], readonly UnusablePart[]>> {
  const request = buildClassificationRequest({
    validatedTypes: VALIDATED_TYPES,
    doNotRepropose: [],
    calendarHandledTypes: CALENDAR_TYPES,
    articles: [articleInput(sample)],
    groupingWindowHours: PARAMETERS.groupingWindowHours,
  });
  const ctx = {
    deadline: toEpochMs(now() + CALL_TIMEOUT_MS),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  };
  return model.classify(ctx, portRequestOf(request, sample.id), {
    budget: UNGUARDED,
    validate: validatorFor(request),
    attempts: ATTEMPTS,
  });
}

const factText = (fact: CheckedFact): string =>
  fact.kind === 'validated_type' ? `${fact.eventTypeId} (${fact.novelty})` : fact.kind;

const factsText = (facts: readonly string[]): string =>
  facts.length === 0 ? 'no fact' : facts.join(', ');

function answeredCheck(
  sample: Sample,
  parts: readonly CheckedPart[],
  answer: ModelAnswer,
): ArticleCheck {
  const obtainedOf = new Map(
    parts.map((part) => [
      part.playerId,
      part.kind === 'facts' ? part.facts.map((fact) => factText(fact)) : [],
    ]),
  );
  const players = sample.players.map((player) => {
    const expected = factsText(player.expected.map((fact) => `${fact.type} (${fact.novelty})`));
    const obtained = factsText(obtainedOf.get(player.id) ?? []);
    return { id: player.id, expected, obtained, isMatch: expected === obtained };
  });
  const isMatch = players.every((player) => player.isMatch);
  return {
    isMatch,
    lines: [
      `  answered by ${answer.provider}, model ${answer.model}`,
      ...players.flatMap(({ id, expected, obtained }) => [
        `  ${id} expected: ${expected}`,
        `  ${id} obtained: ${obtained}`,
      ]),
      isMatch ? '  ✔ as expected' : '  ✖ not as expected',
    ],
  };
}

// Why a part is unusable, with the place in the answer when the reason has one.
function unusableText({ playerId, reason }: UnusablePart): string {
  const place = 'path' in reason ? ` at ${reason.path.join('.')}` : '';
  return `${playerId} ${reason.kind}${place}`;
}

function stepText(step: ChainStep<readonly UnusablePart[]>): string {
  const who = `  ${step.provider}, model ${step.model}: ${step.kind}`;
  if (step.kind === 'unusable') {
    return `${who}, ${step.reason.map((part) => unusableText(part)).join(', ')}`;
  }
  return step.kind === 'failed' ? `${who}, ${step.error.kind}` : who;
}

async function checkArticle(model: LanguageModel, sample: Sample): Promise<ArticleCheck> {
  const classification = await classify(model, sample);
  const check = classification.ok
    ? answeredCheck(sample, classification.value, classification.answer)
    : {
        isMatch: false,
        lines: [
          `  ✖ no usable answer (${classification.error.kind})`,
          ...classification.error.steps.map((step) => stepText(step)),
        ],
      };
  return { ...check, lines: [`${sample.id}: ${sample.title}`, ...check.lines] };
}

/**
 * Sends each sample article, one after the other, through `model` and compares the facts
 * obtained with the facts expected (CA-DET-11, DET-19), printing with `print`, per article,
 * who answered, what was expected and what was obtained, or why no answer was usable, then
 * the articles that failed. Its exit code is 0 when every article got a usable answer with
 * exactly its expected facts, each validated-type fact by its type and its novelty, and 1
 * otherwise.
 */
export async function checkDetectionModel(
  model: LanguageModel,
  print: (line: string) => void,
): Promise<number> {
  const failed: string[] = [];
  for (const sample of SAMPLES) {
    // One call at a time, within the providers' minute limits.
    const check = await checkArticle(model, sample);
    for (const line of check.lines) {
      print(line);
    }
    if (!check.isMatch) {
      failed.push(sample.id);
    }
  }
  if (failed.length === 0) {
    print(
      `✔ check-detection-model: the ${String(SAMPLES.length)} sample articles were classified as expected.`,
    );
    return 0;
  }
  print(
    `✖ check-detection-model: ${String(failed.length)} of ${String(SAMPLES.length)} sample articles were not classified as expected: ${failed.join(', ')}.`,
  );
  return 1;
}

/**
 * What the owner reads when the port serves no language model (DET-08): the keys to
 * enter when it is not configured, and the parameter whose registry default to change when a
 * provider does not know its model, since entering keys would not help then: the script
 * reads no stored value, so only that default chooses the model it sends.
 */
export function accessFailureText(error: LanguageModelAccessError): string {
  return error.kind === 'not_configured'
    ? '✖ check-detection-model: the language model is not configured: enter CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN, and GROQ_API_KEY for the fallback, then run it again.'
    : `✖ check-detection-model: the ${error.provider} adapter does not know the model ${error.model}: this script sends the registry default of ${MODEL_PARAMETER[error.provider]}, so change that default to a model that it lists, then run it again.`;
}

async function main(): Promise<number> {
  const access = languageModel(MODELS);
  if (!access.ok) {
    console.error(accessFailureText(access.error));
    return 1;
  }
  return checkDetectionModel(access.model, (line) => {
    console.info(line);
  });
}

if (import.meta.main) {
  process.exitCode = await main();
}
