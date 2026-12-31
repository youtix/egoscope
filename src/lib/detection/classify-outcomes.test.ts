import { describe, expect, it } from 'vitest';

import { createChain } from '@/lib/language-model';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import { attemptsLeft, collectAnswers, judgeFacts, stopOf } from './classify-outcomes';

import type {
  ClosedFact,
  JudgedFacts,
  PartOutcome,
  StopReason,
  SubmittedPart,
  TaxonomyFact,
} from './classify-outcomes';
import type { ModelFact } from './grouping-create';
import type {
  CheckedFact,
  CheckedValidatedTypeFact,
  ClassificationRequest,
} from '@/lib/ai-exchange';
import type {
  Budget,
  CallMetadata,
  ChainStep,
  LanguageModelError,
  LanguageModelProvider,
  ProviderName,
  ProviderOutcome,
} from '@/lib/language-model';

const ARTICLE_ID = 1024;
const WEXLEY = '3f1c9a2e-7b4d-4e8a-9c61-2d5f8e0b7a14';
const MARLOWE = '8d2e4c6a-1b3f-4a5d-9e7c-0f2a4b6c8d1e';
const MAX_ATTEMPTS = 2;
const LIMITS = { maxAttempts: MAX_ATTEMPTS, maxDescriptionLength: 200 } as const;
const MODELS = { workersAi: '@cf/zai-org/glm-4.7-flash', groq: 'openai/gpt-oss-120b' } as const;
const WORKERS_AI_ID = 'workersAi/@cf/zai-org/glm-4.7-flash';
const GROQ_ID = 'groq/openai/gpt-oss-120b';

const REQUEST: ClassificationRequest = {
  instructionsVersion: '1.0',
  validatedTypes: [
    {
      id: 'public-humiliation',
      name: 'Public humiliation',
      definition: 'A public belittling.',
      inclusionCriteria: 'An identified author.',
      exclusionCriteria: 'A private remark.',
      datingRule: 'The day of the remark.',
      knownInAdvance: false,
      genericExample: 'A coach mocks a player.',
    },
  ],
  doNotRepropose: [{ id: 'trade-rumor', name: 'Trade rumor', definition: 'A rumored trade.' }],
  calendarTypes: [],
  articles: [
    {
      articleId: String(ARTICLE_ID),
      title: 'A coach doubts two guards of the Harbor City Gulls',
      excerpt: null,
      outlet: 'The Lakeside Ledger',
      publishedAt: '2026-11-24T14:30:00-05:00',
      publishedPrecision: 'exact',
      players: [
        { playerId: WEXLEY, names: ['Darian Wexley'], events: [] },
        { playerId: MARLOWE, names: ['Tobin Marlowe'], events: [] },
      ],
    },
  ],
};

const partOf = (id: number, playerId: string, cycleAttempts = 0): SubmittedPart => ({
  id,
  articleId: ARTICLE_ID,
  playerId,
  cycleAttempts,
  queuedAt: new Date(Date.UTC(2026, 10, 24, 20)),
});
const WEXLEY_PART = partOf(1, WEXLEY);
const MARLOWE_PART = partOf(2, MARLOWE);

/** The facts that a scripted answer gives a player: one of this type and description each. */
type Told = Readonly<{ type: string; description: string }>;
const told = (description: string): readonly Told[] => [
  { type: 'public-humiliation', description },
];
// A proposed type given as validated, which makes its part unusable (DET-15, CA-DET-09).
const PROPOSED_AS_VALIDATED: readonly Told[] = [{ type: 'trade-rumor', description: 'A rumor.' }];

const factJson = ({ type, description }: Told): object => ({
  eventType: type,
  detectionConfidence: 86,
  description,
  novelty: 'new_fact',
  playerEventId: null,
  timingHint: null,
  context: { injuryReturn: 'unknown', gameStakes: 'high' },
  justification: 'It meets the inclusion criterion.',
});
// A key of the answer, written in camel case here and in snake case by the model.
const KEY = /"[A-Za-z]+":/gu;
/** The raw answer of a model that gives each player of `players` those facts. */
const answerOf = (players: Readonly<Record<string, readonly Told[]>>): string =>
  JSON.stringify({
    results: [
      {
        articleId: String(ARTICLE_ID),
        players: Object.entries(players).map(([playerId, facts]) => ({
          playerId,
          validatedTypeFacts: facts.map((fact) => factJson(fact)),
          knownEntryFacts: [],
          newTypeFacts: [],
          calendarFacts: [],
        })),
      },
    ],
  }).replaceAll(KEY, (key) => key.replaceAll(/[A-Z]/gu, (capital) => `_${capital.toLowerCase()}`));
const checkedFact = (description: string): CheckedValidatedTypeFact => ({
  kind: 'validated_type',
  eventTypeId: 'public-humiliation',
  detectionConfidence: 86,
  description: { kept: true, text: description },
  novelty: 'new_fact',
  playerEventId: null,
  timingHintOn: null,
  context: { injuryReturn: 'unknown', gameStakes: 'high' },
  justification: { kept: true, text: 'It meets the inclusion criterion.' },
});

/** The outcome of a part that the submission `attemptNumber` of its cycle served with one fact. */
const servedBy = (
  modelId: string,
  attemptNumber: number,
  [part, description]: readonly [SubmittedPart, string],
): PartOutcome => ({
  part,
  kind: 'answered',
  facts: [checkedFact(description)],
  modelId,
  attemptNumber,
});

const CALL: CallMetadata = {
  httpRequests: 1,
  tokens: 1,
  neurons: 0,
  requestsResetAt: null,
  tokensResetAt: null,
};
const answered = (value: string): ProviderOutcome => ({ ok: true, value, call: CALL });
const quotaRefused = (retryAfterMs: number | null): LanguageModelError => ({
  kind: 'quota_refused',
  retryAfterMs,
});
const rateLimited = (retryAfterMs: number | null): LanguageModelError => ({
  kind: 'rate_limited',
  retryAfterMs,
});
const failed = (error: LanguageModelError): ProviderOutcome => ({ ok: false, error, call: CALL });

/** What a scripted call meets: the outcome of its provider, or the deferral of its budget. */
type Scripted = ProviderOutcome | 'deferred';

/**
 * Runs the real chain on two providers, which give `script` in turn, with a collector for
 * `parts`; gives the outcome of each part, how the classification ended and who was called.
 */
async function classify(
  parts: readonly SubmittedPart[],
  script: readonly Scripted[],
  maxAttempts: number = MAX_ATTEMPTS,
): Promise<
  Readonly<{ outcomes: readonly PartOutcome[]; end: string; called: readonly ProviderName[] }>
> {
  const called: ProviderName[] = [];
  let next = 0;
  const provider = (name: ProviderName): LanguageModelProvider => ({
    name,
    model: MODELS[name],
    requestCeilingTokens: 7000,
    complete: async () => {
      called.push(name);
      const scripted = script[next - 1];
      if (scripted === undefined || scripted === 'deferred') {
        throw new Error('The script has no outcome for this call.');
      }
      await Promise.resolve();
      return scripted;
    },
  });
  const collector = collectAnswers(REQUEST, parts, { ...LIMITS, maxAttempts });
  const budget: Budget = async (_name, call) => {
    next += 1;
    if (script[next - 1] === 'deferred') {
      return err({ kind: 'deferred', availableAt: null });
    }
    const outcome = await call();
    collector.observe(outcome);
    return ok(outcome);
  };
  const result = await createChain([provider('workersAi'), provider('groq')]).classify(
    { deadline: toEpochMs(now() + 60_000), signal: new AbortController().signal },
    {
      staticPart: { instructions: '', typeSheets: '', doNotRepropose: '' },
      articles: [],
      schema: { name: 'classification', schema: {} },
    },
    { budget, validate: collector.validate, attempts: attemptsLeft(parts, maxAttempts) },
  );
  return { outcomes: collector.settle(), end: result.ok ? 'ok' : result.error.kind, called };
}

describe('attemptsLeft', () => {
  it.each([
    { used: [0], max: 2, left: 2 },
    { used: [1, 1], max: 2, left: 1 },
    { used: [1, 0], max: 2, left: 2 },
    { used: [2, 2], max: 1, left: 0 },
    { used: [], max: 2, left: 0 },
  ])(
    '[DET-22] [CL-DET-03] leaves $left submissions of $max to parts that used $used',
    ({ used, max, left }) => {
      const parts = used.map((cycleAttempts, index) => partOf(index, WEXLEY, cycleAttempts));

      expect(attemptsLeft(parts, max)).toBe(left);
    },
  );
});

describe('collectAnswers', () => {
  it('[DET-22] [CL-DET-03] keeps the usable part of the first answer and takes the other from the second', async () => {
    const first = answerOf({ [WEXLEY]: told('First.'), [MARLOWE]: PROPOSED_AS_VALIDATED });
    const second = answerOf({ [WEXLEY]: told('Second.'), [MARLOWE]: told('Other.') });
    const run = await classify([WEXLEY_PART, MARLOWE_PART], [answered(first), answered(second)]);

    expect(run).toStrictEqual({
      outcomes: [
        servedBy(WORKERS_AI_ID, 1, [WEXLEY_PART, 'First.']),
        servedBy(GROQ_ID, 2, [MARLOWE_PART, 'Other.']),
      ],
      end: 'ok',
      called: ['workersAi', 'groq'],
    });
  });

  it('[DET-22] [CL-DET-03] fails a part whose answers all give a proposed type as validated', async () => {
    const unusable = answered(answerOf({ [WEXLEY]: PROPOSED_AS_VALIDATED }));
    const { outcomes, called } = await classify([WEXLEY_PART], [unusable, unusable]);

    expect(outcomes).toStrictEqual([{ part: WEXLEY_PART, kind: 'failed', attempts: 2 }]);
    expect(called).toStrictEqual(['workersAi', 'groq']);
  });

  it.each(['schema_not_met', 'malformed'] as const)(
    '[DET-22] [CL-DET-03] counts a %s failure as the first submission of an answer without facts',
    async (kind) => {
      const { outcomes } = await classify(
        [WEXLEY_PART],
        [failed({ kind }), answered(answerOf({ [WEXLEY]: [] }))],
      );

      expect(outcomes).toStrictEqual([
        { part: WEXLEY_PART, kind: 'answered', facts: [], modelId: GROQ_ID, attemptNumber: 2 },
      ]);
    },
  );

  it.each<readonly [string, readonly Scripted[]]>([
    ['a refusal for quota and a deferral', [failed(quotaRefused(null)), 'deferred']],
    ['a rate limit and no answer', [failed(rateLimited(null)), failed({ kind: 'timeout' })]],
  ])('[DET-08] [CL-DET-03] uses no attempt for %s', async (_why, script) => {
    const parts = [partOf(1, WEXLEY, 1), MARLOWE_PART];
    const { outcomes, end } = await classify(parts, script);

    expect(outcomes).toStrictEqual([
      { part: parts[0], kind: 'waiting', attempts: 1 },
      { part: parts[1], kind: 'waiting', attempts: 0 },
    ]);
    expect(end).toBe('unanswered');
  });

  it('[DET-08] [DET-22] gives the usable part of an answer although the chain is then deferred', async () => {
    const first = answered(answerOf({ [WEXLEY]: told('First.') }));
    const { outcomes, end } = await classify(
      [WEXLEY_PART, MARLOWE_PART],
      [first, 'deferred', 'deferred'],
    );

    expect(outcomes).toStrictEqual([
      servedBy(WORKERS_AI_ID, 1, [WEXLEY_PART, 'First.']),
      { part: MARLOWE_PART, kind: 'waiting', attempts: 1 },
    ]);
    expect(end).toBe('unanswered');
  });

  it('[DET-22] [CL-DET-03] fails the part whose cycle had used an attempt before the new one beside it', async () => {
    const parts = [partOf(1, WEXLEY, 1), MARLOWE_PART];
    const { outcomes } = await classify(parts, [answered('No JSON.'), 'deferred', 'deferred']);

    expect(outcomes).toStrictEqual([
      { part: parts[0], kind: 'failed', attempts: 2 },
      { part: parts[1], kind: 'waiting', attempts: 1 },
    ]);
  });

  it('[DET-22] [CL-DET-03] numbers one answer by the submissions of the cycle of each part it serves', async () => {
    const parts = [partOf(1, WEXLEY, 1), MARLOWE_PART] as const;
    const usable = answerOf({ [WEXLEY]: told('First.'), [MARLOWE]: told('Other.') });
    const run = await classify(parts, [answered(usable)]);

    expect(run).toStrictEqual({
      outcomes: [
        servedBy(WORKERS_AI_ID, 2, [parts[0], 'First.']),
        servedBy(WORKERS_AI_ID, 1, [parts[1], 'Other.']),
      ],
      end: 'ok',
      called: ['workersAi'],
    });
  });

  it('[DET-22] [CL-DET-03] submits nothing more once the part without an answer has used its own submissions', async () => {
    const parts = [partOf(1, WEXLEY, 1), MARLOWE_PART];
    const usable = answered(answerOf({ [MARLOWE]: told('Other.') }));
    const { outcomes, end, called } = await classify(parts, [usable, usable]);

    expect(outcomes).toMatchObject([
      { part: parts[0], kind: 'failed', attempts: 2 },
      { part: parts[1], kind: 'answered', attemptNumber: 1 },
    ]);
    expect(end).toBe('ok');
    expect(called).toStrictEqual(['workersAi']);
  });

  it('[DET-22] [CL-DET-03] gives a part no answer that comes after its own submissions', async () => {
    const parts = [partOf(1, WEXLEY, 1), MARLOWE_PART];
    const usable = answered(answerOf({ [WEXLEY]: told('Late.'), [MARLOWE]: told('Other.') }));
    const { outcomes } = await classify(parts, [answered('No JSON.'), usable]);

    expect(outcomes).toMatchObject([
      { part: parts[0], kind: 'failed', attempts: 2 },
      { part: parts[1], kind: 'answered', attemptNumber: 2 },
    ]);
  });

  it('[DET-22] [CL-DET-03] fails without a call a part that used more attempts than a lowered maximum', async () => {
    const part = partOf(1, WEXLEY, 2);

    await expect(classify([part], [], 1)).resolves.toStrictEqual({
      outcomes: [{ part, kind: 'failed', attempts: 2 }],
      end: 'attempts_exhausted',
      called: [],
    });
  });

  it('[DET-22] submits nothing more for a player of the article whose part was not submitted', async () => {
    const usable = answered(answerOf({ [MARLOWE]: told('Other.') }));
    const { outcomes, called } = await classify([MARLOWE_PART], [usable, usable]);

    expect(outcomes).toMatchObject([{ part: MARLOWE_PART, kind: 'answered', attemptNumber: 1 }]);
    expect(called).toStrictEqual(['workersAi']);
  });

  it('[DET-22] gives a part nothing of the answer about another article', async () => {
    const part = { ...WEXLEY_PART, articleId: ARTICLE_ID + 1 };
    const usable = answered(answerOf({ [WEXLEY]: told('First.') }));
    const { outcomes } = await classify([part], [usable, usable]);

    expect(outcomes).toStrictEqual([{ part, kind: 'failed', attempts: 2 }]);
  });

  it('[CL-DET-18] keeps a description of the maximum length and not one character more', async () => {
    const { maxDescriptionLength } = LIMITS;
    const facts = [maxDescriptionLength, maxDescriptionLength + 1].flatMap((length) =>
      told('a'.repeat(length)),
    );
    const { outcomes } = await classify([WEXLEY_PART], [answered(answerOf({ [WEXLEY]: facts }))]);
    const [longest, tooLong] = [{ kept: true }, { kept: false }];

    expect(outcomes).toMatchObject([
      { facts: [{ description: longest }, { description: tooLong }] },
    ]);
  });
});

const AT = toEpochMs(Date.UTC(2026, 10, 24, 20));
const PRIMARY = { provider: 'workersAi', model: MODELS.workersAi } as const;
const FALLBACK = { provider: 'groq', model: MODELS.groq } as const;
type Provider = typeof PRIMARY | typeof FALLBACK;
/** A deferral that lasts `delayMs` after `AT`, or without an instant. */
const deferral = (delayMs: number | null, provider: Provider = PRIMARY): ChainStep<string> => ({
  ...provider,
  kind: 'deferred',
  availableAt: delayMs === null ? null : toEpochMs(AT + delayMs),
});
const failure = (error: LanguageModelError, provider: Provider = PRIMARY): ChainStep<string> => ({
  ...provider,
  kind: 'failed',
  error,
});
const UNUSABLE: ChainStep<string> = {
  ...PRIMARY,
  kind: 'unusable',
  answer: { raw: '', ...PRIMARY, call: CALL },
  reason: 'parts_unusable',
};
const A_DAY_MS = 86_400_000;

describe('stopOf', () => {
  it.each<readonly [string, StopReason | null, readonly ChainStep<string>[]]>([
    ['a deferral of 60 seconds', 'minute_limit', [deferral(60_000)]],
    ['a deferral just past 60 seconds', 'limit_reached', [deferral(60_001)]],
    ['a deferral without an instant', 'limit_reached', [deferral(null)]],
    ['a rate limit of 60 seconds', 'minute_limit', [failure(rateLimited(60_000))]],
    ['a rate limit past 60 seconds', 'refused_before_limit', [failure(rateLimited(60_001))]],
    ['a rate limit without a delay', 'refused_before_limit', [failure(rateLimited(null))]],
    ['a quota refusal of 10 seconds', 'refused_before_limit', [failure(quotaRefused(10_000))]],
    [
      'a daily limit beside a provider held for 20 seconds',
      'minute_limit',
      [deferral(A_DAY_MS), deferral(20_000, FALLBACK)],
    ],
    [
      'a daily limit, then a quota refusal',
      'limit_reached',
      [deferral(A_DAY_MS), failure(quotaRefused(null), FALLBACK)],
    ],
    [
      'a quota refusal, then a daily limit',
      'refused_before_limit',
      [failure(quotaRefused(null)), deferral(A_DAY_MS, FALLBACK)],
    ],
    [
      'an unavailable provider beside a daily limit',
      'limit_reached',
      [failure({ kind: 'unavailable' }), deferral(A_DAY_MS, FALLBACK)],
    ],
    ['an unavailable provider', 'not_answering', [failure({ kind: 'unavailable' })]],
    [
      'an unusable answer, then no answer in time',
      'not_answering',
      [UNUSABLE, failure({ kind: 'timeout' }, FALLBACK)],
    ],
    [
      'answers alone',
      null,
      [UNUSABLE, failure({ kind: 'schema_not_met' }), failure({ kind: 'malformed' })],
    ],
    ['no step', null, []],
  ])('[DET-08] [CL-DET-04] [TRV-06] reads %s as %s', (_why, stop, steps) => {
    expect(stopOf(steps, AT)).toBe(stop);
  });
});

const THRESHOLD = 70;
const FACT = checkedFact('A coach mocked the guard.');
const COLUMNS: ModelFact = {
  eventTypeId: 'public-humiliation',
  detectionConfidence: 86,
  description: 'A coach mocked the guard.',
  novelty: 'new_fact',
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: 'unknown',
  gameStakes: 'high',
  justification: 'It meets the inclusion criterion.',
};
const NOTHING: JudgedFacts = { closed: [], toGroup: [], toTaxonomy: [], descriptionsReplaced: 0 };
const NOT_KEPT = { kept: false } as const;
const DESCRIPTION_NOT_KEPT = { kept: false, mark: 'description_to_review' } as const;

describe('judgeFacts', () => {
  it('[DET-24] closes a fact strictly under the threshold with its columns, and passes one that reaches it', () => {
    const facts = [65, 70].map((detectionConfidence) => ({ ...FACT, detectionConfidence }));

    expect(judgeFacts(facts, THRESHOLD)).toStrictEqual({
      ...NOTHING,
      closed: [{ reason: 'below_threshold', columns: { ...COLUMNS, detectionConfidence: 65 } }],
      toGroup: [{ ...COLUMNS, detectionConfidence: 70 }],
    });
  });

  it('[DET-20] [DET-24] closes an old fact as old, unless it is under the threshold', () => {
    const facts = [90, 65].map((detectionConfidence): CheckedFact => ({
      ...FACT,
      novelty: 'old_fact',
      detectionConfidence,
    }));
    const old = { ...COLUMNS, novelty: 'old_fact' } as const;
    const closed: readonly ClosedFact[] = [
      { reason: 'old_fact', columns: { ...old, detectionConfidence: 90 } },
      { reason: 'below_threshold', columns: { ...old, detectionConfidence: 65 } },
    ];

    expect(judgeFacts(facts, THRESHOLD)).toStrictEqual({ ...NOTHING, closed });
  });

  it('[DET-20] hands a fact of a known event to grouping with the number of that event', () => {
    const known = { novelty: 'known_event', timingHintOn: '2026-11-22' } as const;
    const context = { injuryReturn: 'yes', gameStakes: 'normal' } as const;
    const facts = [{ ...FACT, ...known, playerEventId: '501', context }];
    const toGroup = [{ ...COLUMNS, ...known, ...context, designatedEventId: 501 }];

    expect(judgeFacts(facts, THRESHOLD)).toStrictEqual({ ...NOTHING, toGroup });
  });

  it('[CL-DET-18] [CL-DET-25] nulls the texts not kept, counts the descriptions among them and still groups the fact', () => {
    const unkept: CheckedFact = {
      ...FACT,
      description: DESCRIPTION_NOT_KEPT,
      justification: NOT_KEPT,
    };
    const columns = { ...COLUMNS, description: null, justification: null };

    expect(
      judgeFacts([unkept, FACT, { ...unkept, detectionConfidence: 65 }], THRESHOLD),
    ).toStrictEqual({
      ...NOTHING,
      closed: [{ reason: 'below_threshold', columns: { ...columns, detectionConfidence: 65 } }],
      toGroup: [columns, COLUMNS],
      descriptionsReplaced: 2,
    });
  });

  it('[CL-DET-18] hands new types and known entries to the taxonomy, their texts not kept null and uncounted', () => {
    const facts: readonly CheckedFact[] = [
      {
        kind: 'new_type',
        suggestedTypeName: { kept: true, text: 'Public snub' },
        suggestedTypeDefinition: { kept: true, text: 'A coach ignores the player.' },
        justification: { kept: true, text: 'No type covers a snub.' },
      },
      {
        kind: 'known_entry',
        eventTypeId: 'trade-rumor',
        justification: { kept: true, text: 'It matches the entry.' },
      },
      {
        kind: 'new_type',
        suggestedTypeName: NOT_KEPT,
        suggestedTypeDefinition: NOT_KEPT,
        justification: NOT_KEPT,
      },
    ];
    const toTaxonomy: readonly TaxonomyFact[] = [
      {
        kind: 'new_type',
        suggestedTypeName: 'Public snub',
        suggestedTypeDefinition: 'A coach ignores the player.',
        justification: 'No type covers a snub.',
      },
      { kind: 'known_entry', eventTypeId: 'trade-rumor', justification: 'It matches the entry.' },
      {
        kind: 'new_type',
        suggestedTypeName: null,
        suggestedTypeDefinition: null,
        justification: null,
      },
    ];

    expect(judgeFacts(facts, THRESHOLD)).toStrictEqual({ ...NOTHING, toTaxonomy });
  });
});
