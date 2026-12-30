import { describe, expect, it, onTestFinished } from 'vitest';

import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';
import exampleAnswer from '@data/fixtures/ai-exchange/classification/example-answer.json';

import { createFakeLanguageModel, createFakeProvider } from './fake';

import type { FakeProviderOptions, ScriptedFact } from './fake';
import type { CallContext, ClassificationRequest, ProviderOutcome } from './types';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 10, 15, 30));
const NEXT_MINUTE = toEpochMs(Date.UTC(2026, 10, 25, 10, 16));
const NEXT_DAY = toEpochMs(Date.UTC(2026, 10, 26));
const DEADLINE_MS = 10_000;
const SLOW_MS = 30;
const OVER_LONG = 'A long description. '.repeat(100);
const FACT: ScriptedFact = {
  player: 'player-7',
  type: 'public_dispute',
  confidence: 85,
  description: 'He argued with his coach after the game.',
  justification: 'The article quotes the exchange.',
  event: null,
};
const OPTIONS: FakeProviderOptions = {
  name: 'groq',
  model: 'fake-groq',
  requestCeilingTokens: 7000,
  requestsPerMinute: 2,
  requestsPerDay: 3,
  neuronRates: null,
  reportsResets: true,
};
const ids = ['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', 'a-7', 'a-8', 'a-9', 'a-10'];
const REQUEST: ClassificationRequest = {
  staticPart: { instructions: 'Instructions.', typeSheets: 'Sheets.', doNotRepropose: 'None.' },
  articles: ids.map((id) => ({ id, text: `Text of ${id}.` })),
  schema: { name: 'classification', schema: { type: 'object' } },
};

const context = (deadlineMs = DEADLINE_MS): CallContext => ({
  deadline: toEpochMs(now() + deadlineMs),
  signal: new AbortController().signal,
});

// An object of a request or of an answer, its members given as pairs, since its keys are in
// snake case.
const objectOf = (members: readonly (readonly [string, unknown])[]): Record<string, unknown> =>
  Object.fromEntries(members);

const ARTICLE_ID = 'article_id';
const PLAYER_ID = 'player_id';

// A request of the port that holds one classification request (detection.md section 5.1),
// each article with its identifier, its title and the identifiers of its players.
const sent = (
  ...articles: readonly (readonly [id: string, title: string, players: readonly string[]])[]
): ClassificationRequest => {
  const written = articles.map(([id, title, players]) => {
    const playerList = players.map((player) => ({ [PLAYER_ID]: player }));
    return { [ARTICLE_ID]: id, title, players: playerList };
  });
  return { ...REQUEST, articles: [{ id: 'port-1', text: JSON.stringify({ articles: written }) }] };
};

// The objects of an answer (detection.md section 5.2), a fact with the members of `changes`
// in place of its own.
const factFor = (...changes: readonly (readonly [string, unknown])[]) =>
  objectOf([
    ['event_type', FACT.type],
    ['detection_confidence', FACT.confidence],
    ['description', FACT.description],
    ['novelty', 'new_fact'],
    ['player_event_id', null],
    ['timing_hint', null],
    ['context', JSON.parse('{"injury_return":"unknown","game_stakes":"unknown"}')],
    ['justification', FACT.justification],
    ...changes,
  ]);
const without = (object: Record<string, unknown>, key: string) =>
  objectOf(Object.entries(object).filter(([name]) => name !== key));
const partFor = (player: string, facts: readonly object[] = [], newTypes: readonly object[] = []) =>
  objectOf([
    ['player_id', player],
    ['validated_type_facts', facts],
    ['known_entry_facts', []],
    ['new_type_facts', newTypes],
    ['calendar_facts', []],
  ]);
const resultFor = (article: string, ...players: readonly object[]) => ({
  [ARTICLE_ID]: article,
  players,
});
const FACT_PART = partFor('player-7', [factFor()]);
const PROPOSAL = {
  kind: 'proposal',
  player: 'player-7',
  name: 'Bench outburst',
  definition: 'An outburst on the bench.',
} as const;
const PROPOSED = objectOf([
  ['suggested_name', 'Bench outburst'],
  ['suggested_definition', 'An outburst on the bench.'],
  ['justification', 'No validated type covers what the article reports.'],
]);

function answerOf(outcome: ProviderOutcome) {
  return outcome.ok ? outcome.value : outcome.error.kind;
}

async function answered(
  provider: ReturnType<typeof createFakeProvider>,
  request: ClassificationRequest,
): Promise<unknown> {
  const outcome = await provider.complete(context(), request);
  return outcome.ok ? JSON.parse(outcome.value) : outcome.error;
}

describe('createFakeProvider', () => {
  it('[DET-12] writes the example answer of the format for its article, scripted with its fact', async () => {
    const provider = createFakeProvider(OPTIONS);
    const scripted = exampleAnswer.results
      .flatMap(({ players }) => players)
      .flatMap(({ player_id: player, validated_type_facts: facts }) =>
        facts.map((fact) => ({
          player,
          type: fact.event_type,
          confidence: fact.detection_confidence,
          description: fact.description,
          justification: fact.justification,
          event: null,
        })),
      );
    provider.script('1024', { kind: 'facts', facts: scripted });
    const players = scripted.map(({ player }) => player);

    await expect(
      answered(provider, sent(['1024', 'Coach questions player A', players])),
    ).resolves.toStrictEqual(exampleAnswer);
  });

  it('[DET-12] gives each article one result, in order, matching its title exactly, its identifier winning', async () => {
    const provider = createFakeProvider(OPTIONS);
    for (const article of ['Coach speaks', 'A quiet night out', 'Bench row']) {
      provider.script(article, { kind: 'facts', facts: [FACT] });
    }
    provider.script('a-3', PROPOSAL);
    const request = sent(
      ['a-2', 'Coach speaks', ['player-7']],
      ['a-1', 'A quiet night', ['player-7']],
      ['a-3', 'Bench row', ['player-7']],
    );

    const results = [
      resultFor('a-2', FACT_PART),
      resultFor('a-1', partFor('player-7')),
      resultFor('a-3', partFor('player-7', [], [PROPOSED])),
    ];
    await expect(answered(provider, request)).resolves.toStrictEqual({ results });
  });

  it('[DET-12] [DET-22] writes each kind of script as the format does, keeping the scripted values', async () => {
    const provider = createFakeProvider(OPTIONS);
    const quoted = 'He said "never again" and « basta ».';
    provider.script('a-1', { kind: 'facts', facts: [{ ...FACT, event: 'event-12' }] });
    provider.script('a-2', PROPOSAL);
    provider.script('a-3', { kind: 'missing_field', fact: FACT, field: 'confidence' });
    provider.script('a-4', { kind: 'missing_field', fact: FACT, field: 'event' });
    provider.script('a-5', {
      kind: 'facts',
      facts: [
        { ...FACT, confidence: 40, description: OVER_LONG, justification: quoted },
        { ...FACT, type: 'proposed_type' },
      ],
    });
    const request = sent(
      ...ids.slice(0, 5).map((id) => [id, `Title of ${id}`, ['player-7']] as const),
    );
    const known = factFor(['novelty', 'known_event'], ['player_event_id', 'event-12']);
    const long = factFor(
      ['detection_confidence', 40],
      ['description', OVER_LONG],
      ['justification', quoted],
    );
    const unlisted = factFor(['event_type', 'proposed_type']);
    const noConfidence = without(factFor(), 'detection_confidence');
    const noEvent = without(factFor(), 'player_event_id');
    const results = [
      resultFor('a-1', partFor('player-7', [known])),
      resultFor('a-2', partFor('player-7', [], [PROPOSED])),
      resultFor('a-3', partFor('player-7', [noConfidence])),
      resultFor('a-4', partFor('player-7', [noEvent])),
      resultFor('a-5', partFor('player-7', [long, unlisted])),
    ];

    await expect(answered(provider, request)).resolves.toStrictEqual({ results });
  });

  it('[DET-12] gives an empty part to each player that the script does not name', async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.script('a-1', { kind: 'facts', facts: [{ ...FACT, player: 'player-8' }] });

    const request = sent(['a-1', 'Two players', ['player-7', 'player-8']]);
    const named = partFor('player-8', [factFor()]);
    const results = [resultFor('a-1', partFor('player-7'), named)];

    await expect(answered(provider, request)).resolves.toStrictEqual({ results });
  });

  it('[DET-22] writes only the parts that the script names when one names a player who was not sent', async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.script('a-1', {
      kind: 'facts',
      facts: [FACT, { ...FACT, player: 'player-99' }],
    });
    provider.script('a-2', { kind: 'missing_field', fact: FACT, field: 'player' });
    const request = sent(
      ['a-1', 'Two players', ['player-7', 'player-8']],
      ['a-2', 'Two more players', ['player-7', 'player-8']],
    );
    const nameless = without(partFor('', [factFor()]), 'player_id');
    const stranger = partFor('player-99', [factFor()]);
    const results = [resultFor('a-1', FACT_PART, stranger), resultFor('a-2', nameless)];

    await expect(answered(provider, request)).resolves.toStrictEqual({ results });
  });

  it("[DET-12] takes a text that is not a request as one article under the port's identifier, with the parts its script names", async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.script('a-1', { kind: 'facts', facts: [FACT] });
    provider.script('a-3', { kind: 'facts', facts: [] });
    const request = {
      ...REQUEST,
      articles: [
        { id: 'a-1', text: 'A plain text.' },
        { id: 'a-2', text: 'Another plain text.' },
        { id: 'a-3', text: '{"articles":[{}]}' },
      ],
    };

    const results = [resultFor('a-1', FACT_PART), resultFor('a-2'), resultFor('a-3')];
    await expect(answered(provider, request)).resolves.toStrictEqual({ results });
  });

  it('[DET-22] breaks the whole answer when one article is scripted to break the schema', async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.script('a-1', { kind: 'schema_breaking' });
    const alone = await provider.complete(context(), {
      ...REQUEST,
      articles: REQUEST.articles.slice(0, 1),
    });
    const beside = await provider.complete(context(), {
      ...REQUEST,
      articles: REQUEST.articles.slice(0, 2),
    });

    expect([answerOf(alone), answerOf(beside)]).toStrictEqual([
      '{"results":[{"article_id":"a-1","players":[]}',
      '{"results":[{"article_id":"a-1","players":[,{"article_id":"a-2","players":[]}]}',
    ]);
  });

  it('reports its tokens, its refill instants, and refuses the calls above its minute and day limits with the delay to the next window', async () => {
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const provider = createFakeProvider(OPTIONS);
    const request = { ...REQUEST, articles: [] };
    const first = await provider.complete(context(), request);
    await provider.complete(context(), request);
    const third = await provider.complete(context(), request);
    clock.advance(NEXT_MINUTE - AT);
    await provider.complete(context(), request);
    const fifth = await provider.complete(context(), request);

    expect(first).toStrictEqual({
      ok: true,
      value: '{"results":[]}',
      call: {
        httpRequests: 1,
        tokens: 16,
        neurons: 0,
        requestsResetAt: NEXT_DAY,
        tokensResetAt: NEXT_MINUTE,
      },
    });
    expect(third).toMatchObject({
      ok: false,
      error: { kind: 'rate_limited', retryAfterMs: NEXT_MINUTE - AT },
    });
    expect(fifth).toMatchObject({
      ok: false,
      error: { kind: 'rate_limited', retryAfterMs: NEXT_DAY - NEXT_MINUTE },
    });
  });

  it('[TRV-06] meets the failures injected, a refusal for quota before any limit among them, then answers again', async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.failNext({ kind: 'quota_refused', retryAfterMs: null });
    provider.failNext({ kind: 'schema_not_met' });
    const answers = [
      await provider.complete(context(), REQUEST),
      await provider.complete(context(), REQUEST),
      await provider.complete(context(), REQUEST),
    ].map((outcome) => outcome.ok);

    expect(answers).toStrictEqual([false, false, true]);
    expect(provider.received()).toHaveLength(3);
  });

  it('answers a slow call late, and times out at its deadline when the answer would come after it', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const provider = createFakeProvider(OPTIONS);
    provider.slowNext(SLOW_MS);
    provider.slowNext(SLOW_MS);
    const late = await provider.complete(context(), REQUEST);
    const tooLate = await provider.complete(context(SLOW_MS), REQUEST);

    expect(late.ok).toBe(true);
    expect(answerOf(tooLate)).toBe('timeout');
  });

  it('ends a slow call at once as timeout when its signal cancels it, and sends nothing for a call cancelled before it began', async () => {
    const provider = createFakeProvider(OPTIONS);
    provider.slowNext(DEADLINE_MS);
    const during = new AbortController();
    const before = new AbortController();
    before.abort();
    const startedAt = now();
    const pending = provider.complete({ ...context(), signal: during.signal }, REQUEST);
    during.abort();
    const cancelled = await pending;
    const endedAt = now();
    const neverSent = await provider.complete({ ...context(), signal: before.signal }, REQUEST);

    expect(answerOf(cancelled)).toBe('timeout');
    expect(endedAt - startedAt).toBeLessThan(DEADLINE_MS);
    expect(neverSent).toStrictEqual({
      ok: false,
      error: { kind: 'timeout' },
      call: { httpRequests: 0, tokens: 0, neurons: 0, requestsResetAt: null, tokensResetAt: null },
    });
    expect(provider.received()).toHaveLength(1);
  });

  it('answers timeout and sends nothing for a call that begins at its deadline or after it', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const provider = createFakeProvider(OPTIONS);
    provider.slowNext(SLOW_MS);
    const atDeadline = await provider.complete(context(0), REQUEST);
    const afterDeadline = await provider.complete(context(-1), REQUEST);

    const notSent: ProviderOutcome = {
      ok: false,
      error: { kind: 'timeout' },
      call: { httpRequests: 0, tokens: 0, neurons: 0, requestsResetAt: null, tokensResetAt: null },
    };
    expect([atDeadline, afterDeadline]).toStrictEqual([notSent, notSent]);
    expect(provider.received()).toStrictEqual([]);
  });
});

describe('createFakeLanguageModel', () => {
  it("[DET-08] chains the primary alone until the fallback is configured, and counts the primary's neurons", async () => {
    const fakes = createFakeLanguageModel();
    const alone = fakes.providers().map(({ name }) => name);
    fakes.setFallback(true);
    const outcome = await fakes.primary.complete(context(), REQUEST);

    expect(alone).toStrictEqual(['workersAi']);
    expect(
      fakes.providers().map(({ name, requestCeilingTokens }) => [name, requestCeilingTokens]),
    ).toStrictEqual([
      ['workersAi', 131_072],
      ['groq', 7000],
    ]);
    expect(outcome).toMatchObject({
      ok: true,
      call: { neurons: 4, requestsResetAt: null, tokensResetAt: null },
    });
  });
});
