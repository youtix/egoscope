import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { classificationInstructions } from '@/lib/ai-exchange';
import { createChain, createFakeLanguageModel } from '@/lib/language-model';
import changedAnswers from '@data/fixtures/detection/model-check/changed-answers.json';
import criticismAsSent from '@data/fixtures/detection/model-check/criticism-as-sent.json';
import expectedAnswers from '@data/fixtures/detection/model-check/expected-answers.json';

import { accessFailureText, checkDetectionModel } from './check-detection-model';

import type {
  CallMetadata,
  ClassificationRequest,
  LanguageModel,
  LanguageModelProvider,
} from '@/lib/language-model';

const ROOT = path.join(import.meta.dirname, '..');
// The command's file, by its full path, which Knip does not take for an import to resolve.
const COMMAND = path.join(import.meta.dirname, 'check-detection-model.ts');
const CALL: CallMetadata = {
  httpRequests: 1,
  tokens: 0,
  neurons: 0,
  requestsResetAt: null,
  tokensResetAt: null,
};
const CONTEXT_WINDOW_TOKENS = 131_072;

// The answer that each sample article expects, and the changed answers of the tests,
// by article.
const EXPECTED = new Map<string, unknown>(Object.entries(expectedAnswers));
const CHANGED = new Map<string, unknown>(Object.entries(changedAnswers));

/**
 * A chain of one provider that answers each article with the changed answer of
 * `changedArticle`, or else with the answer that its sample expects, and keeps the
 * requests it received.
 */
function answeringModel(changedArticle: string | null = null): Readonly<{
  model: LanguageModel;
  received: ClassificationRequest[];
}> {
  const received: ClassificationRequest[] = [];
  const provider: LanguageModelProvider = {
    name: 'workersAi',
    model: 'check-model',
    requestCeilingTokens: CONTEXT_WINDOW_TOKENS,
    complete: async (_ctx, request) => {
      await Promise.resolve();
      received.push(request);
      const id = request.articles[0]?.id ?? '';
      const answer = id === changedArticle ? CHANGED.get(id) : EXPECTED.get(id);
      return { ok: true, value: JSON.stringify(answer), call: CALL };
    },
  };
  return { model: createChain([provider]), received };
}

/** Runs the check on `model`: its exit code, and the lines it printed. */
async function run(
  model: LanguageModel,
): Promise<Readonly<{ code: number; lines: readonly string[] }>> {
  const lines: string[] = [];
  const code = await checkDetectionModel(model, (line) => {
    lines.push(line);
  });
  return { code, lines };
}

/** The `count` lines of the article whose header is `header`, header included. */
function articleLines(lines: readonly string[], header: string, count: number): readonly string[] {
  const at = lines.indexOf(header);
  return lines.slice(at, at + count);
}

const CRITICISM = 'criticism: Owls coach says Malcove is overrated';
const PAIR = 'criticism-then-40-points: Malcove scores 40 after Owls coach calls him overrated';
const TEAM = 'team-criticism: Owls coach calls the Comets the softest team in the league';
const RECAP = "game-recap: Quillam's late three lifts the Comets past the Owls";
const TWO_FAILED =
  '✖ check-detection-model: 2 of 4 sample articles were not classified as expected: criticism, criticism-then-40-points.';

/** The lines of an article that a fake provider answers with no fact where one is expected. */
const missedFact = (header: string) => [
  header,
  '  answered by workersAi, model fake-workers-ai',
  '  player-a expected: public-humiliation (new_fact)',
  '  player-a obtained: no fact',
  '  ✖ not as expected',
];

describe('the check of the detection model', () => {
  it('[CA-DET-11] passes when the model classifies each sample article as expected, the 40-point game changing nothing', async () => {
    const { model } = answeringModel();

    const check = await run(model);

    expect(check.code).toBe(0);
    expect(check.lines).toStrictEqual([
      CRITICISM,
      '  answered by workersAi, model check-model',
      '  player-a expected: public-humiliation (new_fact)',
      '  player-a obtained: public-humiliation (new_fact)',
      '  ✔ as expected',
      PAIR,
      '  answered by workersAi, model check-model',
      '  player-a expected: public-humiliation (new_fact)',
      '  player-a obtained: public-humiliation (new_fact)',
      '  ✔ as expected',
      TEAM,
      '  answered by workersAi, model check-model',
      '  player-b expected: no fact',
      '  player-b obtained: no fact',
      '  ✔ as expected',
      RECAP,
      '  answered by workersAi, model check-model',
      '  player-b expected: no fact',
      '  player-b obtained: no fact',
      '  ✔ as expected',
      '✔ check-detection-model: the 4 sample articles were classified as expected.',
    ]);
  });

  it('sends each sample article alone, in order, with the instructions and the answer schema', async () => {
    const { model, received } = answeringModel();

    await run(model);

    expect(received.map((request) => request.articles.map(({ id }) => id))).toStrictEqual([
      ['criticism'],
      ['criticism-then-40-points'],
      ['team-criticism'],
      ['game-recap'],
    ]);
    const [first] = received;
    expect(first?.staticPart).toStrictEqual({
      instructions: classificationInstructions({
        maxDescriptionLength: 200,
        groupingWindowHours: 72,
      }),
      typeSheets: '',
      doNotRepropose: '',
    });
    expect(first?.schema.name).toBe('classification_answer');
  });

  it('[CL-TAX-14] sends the media-storm sheet with its coverage threshold appended to its dating rule, and the sheets without one as they are', async () => {
    const { model, received } = answeringModel();

    await run(model);

    const sent: unknown = JSON.parse(received[0]?.articles[0]?.text ?? '');
    // The validated types in the order of their ids: bereavement, media-storm, …,
    // public-humiliation fifth.
    expect(sent).toHaveProperty(['validated_types', 1, 'id'], 'media-storm');
    expect(sent).toHaveProperty(
      ['validated_types', 1, 'dating_rule'],
      'The moment the coverage threshold is reached, that is the publication of the article that crosses it; one triggering fact gives only one event. Coverage threshold: 3 distinct outlets within 2 days.',
    );
    expect(sent).toHaveProperty(['validated_types', 4, 'id'], 'public-humiliation');
    expect(sent).toHaveProperty(
      ['validated_types', 4, 'dating_rule'],
      'The moment the remark or act becomes public (live broadcast, publication), established by the first dated article that reports it.',
    );
  });

  it('sends the candidate sheets as validated types, the calendar-derived ones as calendar types, and the article with its players', async () => {
    const { model, received } = answeringModel();

    await run(model);

    const sent: unknown = JSON.parse(received[0]?.articles[0]?.text ?? '');
    expect(sent).toHaveProperty('instructions_version', '1.0');
    expect(sent).toHaveProperty('do_not_repropose', []);
    expect(sent).toHaveProperty('articles', [criticismAsSent]);
    expect(sent).toHaveProperty('calendar_types', [
      expect.objectContaining({ id: 'birthday', name: "Player's birthday" }),
      expect.objectContaining({ id: 'former-team' }),
    ]);
    expect(sent).toHaveProperty('validated_types', [
      expect.objectContaining({ id: 'bereavement', name: 'Death of a loved one' }),
      expect.objectContaining({ id: 'media-storm' }),
      expect.objectContaining({ id: 'negative-record' }),
      expect.objectContaining({ id: 'player-conflict' }),
      expect.objectContaining({ id: 'public-humiliation' }),
      expect.objectContaining({ id: 'racist-abuse' }),
      expect.objectContaining({ id: 'record-approach' }),
    ]);
  });

  it('[CA-DET-11] fails and names the article when the model judges the article with the 40-point game differently', async () => {
    const { model } = answeringModel('criticism-then-40-points');

    const check = await run(model);

    expect(check.code).toBe(1);
    expect(articleLines(check.lines, PAIR, 5)).toStrictEqual([
      PAIR,
      '  answered by workersAi, model check-model',
      '  player-a expected: public-humiliation (new_fact)',
      '  player-a obtained: no fact',
      '  ✖ not as expected',
    ]);
    expect(check.lines.at(-1)).toBe(
      '✖ check-detection-model: 1 of 4 sample articles were not classified as expected: criticism-then-40-points.',
    );
  });

  it('counts a fact of the expected type but another novelty as a mismatch', async () => {
    const { model } = answeringModel('criticism');

    const check = await run(model);

    expect(check.code).toBe(1);
    expect(articleLines(check.lines, CRITICISM, 5).slice(3)).toStrictEqual([
      '  player-a obtained: public-humiliation (old_fact)',
      '  ✖ not as expected',
    ]);
  });

  it('counts a fact of no validated type as a mismatch', async () => {
    const { model } = answeringModel('team-criticism');

    const check = await run(model);

    expect(check.code).toBe(1);
    expect(articleLines(check.lines, TEAM, 5).slice(3)).toStrictEqual([
      '  player-b obtained: new_type',
      '  ✖ not as expected',
    ]);
    expect(check.lines.at(-1)).toBe(
      '✖ check-detection-model: 1 of 4 sample articles were not classified as expected: team-criticism.',
    );
  });

  it('fails and names an article that the fake chain of the port breaks, after an attempt on each provider', async () => {
    const fake = createFakeLanguageModel();
    fake.setFallback(true);
    for (const provider of [fake.primary, fake.fallback]) {
      provider.script('criticism', { kind: 'schema_breaking' });
    }

    const check = await run(createChain(fake.providers()));

    expect(check.code).toBe(1);
    expect(articleLines(check.lines, CRITICISM, 4)).toStrictEqual([
      CRITICISM,
      '  ✖ no usable answer (attempts_exhausted)',
      '  workersAi, model fake-workers-ai: unusable, player-a unreadable_answer',
      '  groq, model fake-groq: unusable, player-a unreadable_answer',
    ]);
    expect(check.lines.at(-1)).toBe(TWO_FAILED);
  });

  it('[CA-DET-11] passes on the fake chain of the port once the two criticism articles are scripted with their facts, by title', async () => {
    const fake = createFakeLanguageModel();
    const fact = {
      player: 'player-a',
      type: 'public-humiliation',
      confidence: 85,
      description: 'An opposing coach publicly calls player A overrated.',
      justification: 'A coach belittles the player by name in public.',
      event: null,
    };
    for (const header of [CRITICISM, PAIR]) {
      fake.primary.script(header.slice(header.indexOf(': ') + 2), { kind: 'facts', facts: [fact] });
    }

    const check = await run(createChain(fake.providers()));

    expect(check.code).toBe(0);
    expect(articleLines(check.lines, PAIR, 5).slice(3)).toStrictEqual([
      '  player-a obtained: public-humiliation (new_fact)',
      '  ✔ as expected',
    ]);
  });

  it('says which provider failed when none answered an article', async () => {
    const fake = createFakeLanguageModel();
    fake.primary.failNext({ kind: 'unavailable' });

    const check = await run(createChain(fake.providers()));

    expect(articleLines(check.lines, CRITICISM, 4)).toStrictEqual([
      CRITICISM,
      '  ✖ no usable answer (unanswered)',
      '  workersAi, model fake-workers-ai: failed, unavailable',
      PAIR,
    ]);
  });

  it('says why an answer about a player the request did not send is unusable', async () => {
    const { model } = answeringModel('game-recap');

    const check = await run(model);

    expect(articleLines(check.lines, RECAP, 4)).toStrictEqual([
      RECAP,
      '  ✖ no usable answer (attempts_exhausted)',
      '  workersAi, model check-model: unusable, player-b unknown_player',
      '  workersAi, model check-model: unusable, player-b unknown_player',
    ]);
    expect(check.lines.at(-1)).toBe(
      '✖ check-detection-model: 1 of 4 sample articles were not classified as expected: game-recap.',
    );
  });
});

type Outcome = Readonly<{ status: number | null; output: string }>;

const NOT_CONFIGURED =
  '✖ check-detection-model: the language model is not configured: enter CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN, and GROQ_API_KEY for the fallback, then run it again.';

/**
 * Runs the command as the owner does, with these variables only: it inherits the
 * environment of the test, where every variable of the server environment starts unset
 * (vitest.config.ts).
 */
function runCommand(variables: Readonly<Record<string, string>>): Outcome {
  const result = spawnSync('bun', ['--no-env-file', '--conditions=react-server', COMMAND], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('the text of a failed access to the language model', () => {
  it('[DET-08] names the keys to enter when the language model is not configured', () => {
    expect(accessFailureText({ kind: 'not_configured' })).toBe(NOT_CONFIGURED);
  });

  it.each([
    {
      provider: 'workersAi',
      model: '@cf/invented/model-a',
      text: '✖ check-detection-model: the workersAi adapter does not know the model @cf/invented/model-a: this script sends the registry default of languageModel.primaryModel, so change that default to a model that it lists, then run it again.',
    },
    {
      provider: 'groq',
      model: 'invented/model-b',
      text: '✖ check-detection-model: the groq adapter does not know the model invented/model-b: this script sends the registry default of languageModel.fallbackModel, so change that default to a model that it lists, then run it again.',
    },
  ] as const)(
    '[DET-08] names the model and its parameter, not the keys, when $provider does not know the model',
    ({ provider, model, text }) => {
      expect(accessFailureText({ kind: 'unknown_model', provider, model })).toBe(text);
    },
  );
});

describe('the command of the check', { timeout: 60_000 }, () => {
  it('stops at once, naming the keys to enter, when the language model is not configured', () => {
    const { status, output } = runCommand({});

    expect(status).toBe(1);
    expect(output.trim()).toBe(NOT_CONFIGURED);
  });

  it('[TRV-64] prints none of the credentials it is given', () => {
    // Made-up values, beside the fakes, so that no run of this test reaches a provider.
    const credentials = {
      CLOUDFLARE_ACCOUNT_ID: 'fedcba9876543210fedcba9876543210',
      CLOUDFLARE_AI_API_TOKEN: 'a made-up Workers AI token of the model check',
      GROQ_API_KEY: 'a made-up Groq key of the model check',
    };

    const { status, output } = runCommand({ EGOSCOPE_FAKES: 'all', ...credentials });

    expect(status).toBe(1);
    for (const value of Object.values(credentials)) {
      expect(output).not.toContain(value);
    }
    expect(output.trim().split('\n').at(-1)).toBe(NOT_CONFIGURED);
  });

  it('runs every sample article through the fake providers, and exits non-zero naming the articles that expect a fact when the fakes have no script', () => {
    const { status, output } = runCommand({ EGOSCOPE_FAKES: 'all' });

    expect(status).toBe(1);
    expect(output).toContain([...missedFact(CRITICISM), ...missedFact(PAIR)].join('\n'));
    expect(output.trim().split('\n').at(-1)).toBe(TWO_FAILED);
  });
});
