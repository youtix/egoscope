import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  checkAnswer,
  CLASSIFICATION_ANSWER_SCHEMA,
  classificationRequestText,
} from '@/lib/ai-exchange';
import { fakeLanguageModel } from '@/lib/language-model';
import { fakePressFeeds } from '@/lib/press-feeds';
import { fakeTelegram } from '@/lib/telegram';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import request from '@data/fixtures/testing/classification-contract-request.json';

import { fakeControls, scriptFake } from './fake-controls';

import type { CheckedPart, ClassificationRequest } from '@/lib/ai-exchange';
import type { ScriptedFact, ScriptedPart } from '@/lib/language-model';

const AT = toEpochMs(Date.UTC(2026, 10, 26, 8));
const AN_HOUR_MS = 3_600_000;
const CONTEXT = { deadline: toEpochMs(AT + AN_HOUR_MS), signal: new AbortController().signal };
const FAKES = [
  'egoscope.press-feeds.fake',
  'egoscope.language-model.fake',
  'egoscope.telegram.fake',
];

// Invented feeds and articles.
const FEED = 'https://news.test/courtside.xml';
const NEW_ADDRESS = 'https://news.test/courtside/feed.xml';
const STORY = {
  identifier: 'story-1',
  link: 'https://news.test/story-1',
  title: 'A late comeback',
  published: '2026-11-25',
};
const STORY_ITEM = {
  identifier: 'story-1',
  link: 'https://news.test/story-1',
  title: 'A late comeback',
  publishedAt: { kind: 'date', on: '2026-11-25' },
  updatedAt: null,
  language: null,
  originOutlet: null,
  excerpt: null,
};

const FACT = {
  player: 'player-7',
  type: 'media-storm',
  confidence: 82,
  description: 'Questions about a missed practice.',
  justification: 'The article quotes the coach.',
  event: null,
};
const REQUEST = {
  staticPart: { instructions: 'Classify.', typeSheets: 'Sheets.', doNotRepropose: 'None.' },
  articles: [
    { id: 'article-1', text: 'A forward missed practice.' },
    { id: 'article-2', text: 'A guard started a podcast.' },
  ],
  schema: { name: 'classification', schema: {} },
};
// The classification request of the contract between the fake and the checks of its answers
// (detection.md sections 5.1 and 5.2): one article, two players, an event of the first one, a
// validated type and an entry of the do-not-repropose list.
const CLASSIFICATION: ClassificationRequest = {
  ...request,
  articles: request.articles.map((each) => ({ ...each, publishedPrecision: 'exact' })),
};
const PORT_REQUEST = {
  staticPart: { instructions: 'Classify.', typeSheets: '', doNotRepropose: '' },
  articles: [{ id: 'article-7', text: classificationRequestText(CLASSIFICATION) }],
  schema: CLASSIFICATION_ANSWER_SCHEMA,
};

type Reason = Extract<CheckedPart, { kind: 'unusable' }>['reason'];

// The two players' parts, the second without a fact unless said otherwise.
const NO_FACT = { kind: 'no_fact' };
const parts = (first: object, second: object = NO_FACT) => [
  { articleId: 'article-7', playerId: 'player-7', ...first },
  { articleId: 'article-7', playerId: 'player-9', ...second },
];
const withFact = (fact: object) => parts({ kind: 'facts', facts: [fact] });
const faulty = (reason: Reason) => parts({ kind: 'unusable', reason });
const bothFaulty = (reason: Reason) =>
  parts({ kind: 'unusable', reason }, { kind: 'unusable', reason });
const atFact = (key: string) => ['results', 0, 'players', 0, 'validated_type_facts', 0, key];
const unknown = (key: string, value: string) =>
  faulty({ kind: 'unknown_identifier', path: atFact(key), value });
const kept = (text: string) => ({ kept: true, text });
const STORM = {
  kind: 'validated_type',
  eventTypeId: 'media-storm',
  detectionConfidence: 82,
  description: kept(FACT.description),
  novelty: 'new_fact',
  playerEventId: null,
  timingHintOn: null,
  context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
  justification: kept(FACT.justification),
};
const KNOWN_EVENT = { ...STORM, novelty: 'known_event', playerEventId: 'event-12' };
const DROPPED = { ...STORM, description: { kept: false, mark: 'description_to_review' } };
const LISTED_TYPE = faulty({
  kind: 'type_not_validated',
  path: atFact('event_type'),
  value: 'side-project',
});
const UNSENT_PLAYER = bothFaulty({ kind: 'unknown_player', playerId: 'p' });
const UNREADABLE = bothFaulty({ kind: 'unreadable_answer', cause: 'cut' });
const PROPOSED = withFact({
  kind: 'new_type',
  suggestedTypeName: kept('Podcast'),
  suggestedTypeDefinition: kept('A venture.'),
  justification: kept('No validated type covers what the article reports.'),
});
const facts = (changes: Partial<ScriptedFact> = {}): ScriptedPart => ({
  kind: 'facts',
  facts: [{ ...FACT, ...changes }],
});
const described = (description: string) => facts({ description });
const PROPOSAL: ScriptedPart = {
  kind: 'proposal',
  player: 'player-7',
  name: 'Podcast',
  definition: 'A venture.',
};

// What each kind of script gives through the checks. A kind added to `ScriptedPart` without
// a row fails the type check.
type Provider = 'primary' | 'fallback';
type Row = [name: string, part: ScriptedPart, expected: readonly object[], provider?: Provider];
type ContractRow = readonly ['read' | 'refused', ...Row];
const MISSING_FIELD = 'missing_field';
const SCHEMA_BREAKING = 'schema_breaking';
const missing = (field: keyof typeof FACT, key: string | null): ContractRow => [
  'refused',
  `a fact without its ${field}`,
  { kind: MISSING_FIELD, fact: FACT, field },
  key === null
    ? bothFaulty({ kind: 'missing_part' })
    : faulty({ kind: 'missing_key', path: atFact(key) }),
];
const CONTRACT: Readonly<Record<ScriptedPart['kind'], readonly ContractRow[]>> = {
  facts: [
    ['read', 'a new fact', facts(), withFact(STORM)],
    ['read', 'a fact of a sent event', facts({ event: 'event-12' }), withFact(KNOWN_EVENT)],
    ['read', 'an over-long description', described('A word. '.repeat(40)), withFact(DROPPED)],
    ['read', 'a quoting description', described('He said "no".'), withFact(DROPPED)],
    ['refused', 'a listed type', facts({ type: 'side-project' }), LISTED_TYPE],
    ['refused', 'an unknown type', facts({ type: 'x' }), unknown('event_type', 'x')],
    ['refused', 'an unsent event', facts({ event: 'e' }), unknown('player_event_id', 'e')],
    ['refused', 'an unsent player', facts({ player: 'p' }), UNSENT_PLAYER],
  ],
  proposal: [['read', 'a proposal, on the fallback', PROPOSAL, PROPOSED, 'fallback']],
  [MISSING_FIELD]: [
    missing('type', 'event_type'),
    missing('confidence', 'detection_confidence'),
    missing('description', 'description'),
    missing('justification', 'justification'),
    missing('event', 'player_event_id'),
    missing('player', null),
  ],
  [SCHEMA_BREAKING]: [['refused', 'a broken schema', { kind: SCHEMA_BREAKING }, UNREADABLE]],
};
const rowsOf = (outcome: ContractRow[0]) =>
  Object.values(CONTRACT)
    .flat()
    .filter(([each]) => each === outcome)
    .map(([, ...row]) => row);

/** What the checks read in the answer of the language model's `provider` to the contract's request. */
async function checkedBy(provider: Provider) {
  const outcome = await fakeLanguageModel()[provider].complete(CONTEXT, PORT_REQUEST);
  if (!outcome.ok) {
    throw new Error(`The fake refused the call: ${outcome.error.kind}.`);
  }
  return checkAnswer(outcome.value, CLASSIFICATION, { maxDescriptionLength: 200 });
}

/** Scripts `part` by the article's title, then reads that provider's answer and the other's. */
async function readings(part: ScriptedPart, provider: Provider = 'primary') {
  const article = CLASSIFICATION.articles[0]?.title;
  scriptFake({ control: 'language-model.script', provider, article, part });

  const other = provider === 'primary' ? 'fallback' : 'primary';
  return [await checkedBy(provider), await checkedBy(other)];
}

const ONE_REQUEST = {
  httpRequests: 1,
  tokens: 0,
  neurons: 0,
  requestsResetAt: null,
  tokensResetAt: null,
};

const OWNER = { id: 4242, type: 'private' } as const;
const TELEGRAM_CALL = { httpRequests: 1, messages: 0 };
// The Bot API's names of the fields of an update, and its date, in seconds.
const UPDATE_ID = 'update_id';
const MESSAGE_ID = 'message_id';
const MY_CHAT_MEMBER = 'my_chat_member';
const NEW_CHAT_MEMBER = 'new_chat_member';
const SENT_AT_SECONDS = AT / 1000;

/** What a read of the feed finds, the reader knowing the version `knownVersion`. */
const read = async (knownVersion: string | null = null) =>
  fakePressFeeds().readFeed(CONTEXT, { url: FEED, knownVersion });

/** The items that a read of the feed finds, or why it finds none. */
async function feedItems() {
  const outcome = await read();
  if (!outcome.ok) {
    return outcome.error;
  }
  return outcome.value.kind === 'read' ? outcome.value.feed.items : outcome.value;
}

/** What the language model's `provider` answers for each article of the request, or why it does not. */
async function answerOf(provider: 'primary' | 'fallback', context = CONTEXT) {
  const outcome = await fakeLanguageModel()[provider].complete(context, REQUEST);
  if (!outcome.ok) {
    return outcome;
  }
  const answer: unknown = JSON.parse(outcome.value);
  return answer;
}

/** Runs `command`, which must be a valid command, and gives what the fake answered. */
function answered(command: unknown): unknown {
  const scripted = scriptFake(command);
  if (!scripted.ok) {
    throw new Error(`An invalid command: ${scripted.error.issues.join('; ')}`);
  }
  return scripted.value.answer;
}

/** Sends `text` to `chat` as the bot does, and gives the message's identifier. */
async function sendToChat(chat: number, text: string): Promise<number> {
  const sent = await fakeTelegram().sendMessage(CONTEXT, { chat, text });
  if (!sent.ok) {
    throw new Error(`The fake refused to send to ${String(chat)}.`);
  }
  return sent.value.messageId;
}

describe('the controls of the Lot 2 fakes', () => {
  beforeEach(() => {
    for (const fake of FAKES) {
      vi.stubGlobal(Symbol.for(fake), undefined);
    }
    onTestFinished(installFakeClock(fixedClock(AT)));
  });

  it("gives the process's own Lot 2 fakes, those that the ports serve", () => {
    expect(fakeControls.pressFeeds()).toBe(fakePressFeeds());
    expect(fakeControls.languageModel()).toBe(fakeLanguageModel());
    expect(fakeControls.telegram()).toBe(fakeTelegram());
  });

  describe('the press feeds', () => {
    it('serves the feed published at an address, and answers nothing more than the control it ran', async () => {
      expect(
        scriptFake({ control: 'press-feeds.publish', url: FEED, feed: { items: [STORY] } }),
      ).toStrictEqual({ ok: true, value: { ran: 'press-feeds.publish' } });

      await expect(read()).resolves.toMatchObject({
        ok: true,
        value: { kind: 'read', feed: { language: null, items: [STORY_ITEM] }, movedTo: null },
        call: { httpRequests: 1 },
      });
    });

    it('changes the feed between two reads, dropping the oldest items beyond those it keeps', async () => {
      const older = { title: 'An older story' };
      scriptFake({
        control: 'press-feeds.publish',
        url: FEED,
        feed: { language: 'en', keeps: 2, items: [STORY, older] },
      });
      const first = await read();
      const version = first.ok && first.value.kind === 'read' ? first.value.version : null;
      await expect(read(version)).resolves.toMatchObject({ value: { kind: 'not_modified' } });

      scriptFake({ control: 'press-feeds.post', url: FEED, item: { title: 'Breaking news' } });

      await expect(read(version)).resolves.toMatchObject({
        value: {
          kind: 'read',
          feed: { language: 'en', items: [{ title: 'Breaking news', link: null }, STORY_ITEM] },
        },
      });
    });

    it('moves an address, which the next read follows to the new one', async () => {
      scriptFake({ control: 'press-feeds.publish', url: NEW_ADDRESS, feed: { items: [STORY] } });

      scriptFake({ control: 'press-feeds.move', from: FEED, to: NEW_ADDRESS });

      await expect(read()).resolves.toMatchObject({
        ok: true,
        value: { kind: 'read', movedTo: NEW_ADDRESS, feed: { items: [STORY_ITEM] } },
        call: { httpRequests: 2 },
      });
    });

    it('fails the next reads of an address, one failure each, then serves the feed again', async () => {
      scriptFake({ control: 'press-feeds.publish', url: FEED, feed: { items: [STORY] } });

      scriptFake({
        control: 'press-feeds.fail-next',
        url: FEED,
        errors: [{ kind: 'unreachable' }, { kind: 'http_error', status: 503 }],
      });

      await expect(feedItems()).resolves.toStrictEqual({ kind: 'unreachable' });
      await expect(feedItems()).resolves.toStrictEqual({ kind: 'http_error', status: 503 });
      await expect(feedItems()).resolves.toStrictEqual([STORY_ITEM]);
    });
  });

  describe('the language model', () => {
    it.each(rowsOf('read'))('[DET-16] reads %s', async (...[, part, to, by]: Row) => {
      await expect(readings(part, by)).resolves.toStrictEqual([to, parts(NO_FACT)]);
    });

    it.each(rowsOf('refused'))('[DET-15] [DET-22] refuses %s', async (...[, part, to, by]: Row) => {
      await expect(readings(part, by)).resolves.toStrictEqual([to, parts(NO_FACT)]);
    });

    it('[DET-16] reads an article without a script as no fact for each of its players', async () => {
      await expect(checkedBy('primary')).resolves.toStrictEqual(parts(NO_FACT));
    });

    it.each([
      [
        'a refusal for quota before the declared limit',
        'primary',
        { kind: 'quota_refused', retryAfterMs: null },
      ],
      [
        'a refusal for quota of the tokens a day, until its retry-after',
        'fallback',
        { kind: 'quota_refused', retryAfterMs: 2_950_000 },
      ],
      [
        'the limit of the minute, until the next one',
        'primary',
        { kind: 'rate_limited', retryAfterMs: 15_000 },
      ],
      [
        'the limit of the day, until the next one',
        'fallback',
        { kind: 'rate_limited', retryAfterMs: 57_600_000 },
      ],
    ] as const)('refuses the next call with %s, then answers', async (_case, provider, error) => {
      scriptFake({ control: 'language-model.fail-next', provider, error });

      await expect(answerOf(provider)).resolves.toStrictEqual({
        ok: false,
        error,
        call: ONE_REQUEST,
      });
      await expect(answerOf(provider)).resolves.toHaveProperty('results');
    });

    it('answers the next call late, a timeout when its deadline comes first', async () => {
      const deadline = { ...CONTEXT, deadline: toEpochMs(AT + 10) };
      scriptFake({ control: 'language-model.slow-next', provider: 'primary', delayMs: 50 });

      await expect(answerOf('primary', deadline)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'timeout' },
        call: ONE_REQUEST,
      });
      scriptFake({ control: 'language-model.slow-next', provider: 'primary', delayMs: 5 });
      await expect(answerOf('primary', deadline)).resolves.toHaveProperty('results');
    });

    it('configures the fallback, then leaves it out again, as GROQ_API_KEY does', () => {
      const { primary, fallback } = fakeLanguageModel();

      scriptFake({ control: 'language-model.set-fallback', configured: true });
      expect(fakeLanguageModel().providers()).toStrictEqual([primary, fallback]);

      scriptFake({ control: 'language-model.set-fallback', configured: false });
      expect(fakeLanguageModel().providers()).toStrictEqual([primary]);
    });
  });

  describe('Telegram', () => {
    it.each([
      { from: 'a private chat', chat: OWNER, text: '/start Z2V0LWEtY29kZQ', kind: 'start' },
      { from: 'a group', chat: { id: -100_777, type: 'group' }, text: 'Hello, bot', kind: 'other' },
      {
        from: 'a stranger',
        chat: { id: 9191, type: 'private' },
        text: 'Who are you?',
        kind: 'other',
      },
    ] as const)(
      'delivers an update from $from, answering its body, which polling then reads',
      async ({ chat, text, kind }) => {
        expect(answered({ control: 'telegram.deliver', chat, text })).toStrictEqual({
          [UPDATE_ID]: 2,
          message: { [MESSAGE_ID]: 1, text, chat, date: SENT_AT_SECONDS },
        });

        const updates = await fakeTelegram().getUpdates(CONTEXT, { offset: null });
        expect(updates).toMatchObject({ ok: true, value: [{ kind, updateId: 2, chat }] });
      },
    );

    it('delivers an update again, which polling then reads a second time', async () => {
      const body = answered({ control: 'telegram.deliver', chat: OWNER, text: 'Hi' });

      scriptFake({ control: 'telegram.deliver-again', body });

      const updates = await fakeTelegram().getUpdates(CONTEXT, { offset: null });
      const update = { kind: 'other', updateId: 2, chat: OWNER };
      expect(updates).toStrictEqual({ ok: true, value: [update, update], call: TELEGRAM_CALL });
    });

    it('reads the messages that a chat holds, oldest first, and none of a chat that never wrote', async () => {
      scriptFake({ control: 'telegram.deliver', chat: OWNER, text: 'Hi' });
      const first = await sendToChat(OWNER.id, 'A new alert.');
      const second = await sendToChat(OWNER.id, 'A <b>second</b> alert.');

      expect(scriptFake({ control: 'telegram.inbox', chat: OWNER.id })).toStrictEqual({
        ok: true,
        value: {
          ran: 'telegram.inbox',
          answer: [
            { messageId: first, text: 'A new alert.', sentAt: '2026-11-26T08:00:00.000Z' },
            {
              messageId: second,
              text: 'A <b>second</b> alert.',
              sentAt: '2026-11-26T08:00:00.000Z',
            },
          ],
        },
      });
      expect(answered({ control: 'telegram.inbox', chat: 9191 })).toStrictEqual([]);
    });

    it('blocks the bot from a chat, answering the update, after which every send fails as blocked', async () => {
      scriptFake({ control: 'telegram.deliver', chat: OWNER, text: 'Hi' });

      expect(answered({ control: 'telegram.block', chat: OWNER })).toStrictEqual({
        [UPDATE_ID]: 3,
        [MY_CHAT_MEMBER]: {
          [NEW_CHAT_MEMBER]: { status: 'kicked' },
          chat: OWNER,
          date: SENT_AT_SECONDS,
        },
      });

      const sent = await fakeTelegram().sendMessage(CONTEXT, { chat: OWNER.id, text: 'An alert.' });
      expect(sent).toStrictEqual({ ok: false, error: { kind: 'blocked' }, call: TELEGRAM_CALL });
    });

    it('fails the next calls of an operation, a temporary failure then a permanent one, then sends', async () => {
      scriptFake({ control: 'telegram.deliver', chat: OWNER, text: 'Hi' });

      scriptFake({
        control: 'telegram.fail-next',
        operation: 'sendMessage',
        errors: [{ kind: 'rate_limited', retryAfterMs: 3000 }, { kind: 'chat_not_found' }],
      });

      const send = async () =>
        fakeTelegram().sendMessage(CONTEXT, { chat: OWNER.id, text: 'An alert.' });
      await expect(send()).resolves.toMatchObject({
        error: { kind: 'rate_limited', retryAfterMs: 3000 },
      });
      await expect(send()).resolves.toMatchObject({ error: { kind: 'chat_not_found' } });
      await expect(send()).resolves.toMatchObject({ ok: true });
    });

    it('refuses the next deletion of a message, which the one after deletes', async () => {
      scriptFake({ control: 'telegram.deliver', chat: OWNER, text: 'Hi' });
      const messageId = await sendToChat(OWNER.id, 'A new alert.');

      scriptFake({
        control: 'telegram.fail-next',
        operation: 'deleteMessage',
        errors: [{ kind: 'delete_refused' }],
      });

      const remove = async () =>
        fakeTelegram().deleteMessage(CONTEXT, { chat: OWNER.id, messageId });
      await expect(remove()).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'delete_refused' },
        call: TELEGRAM_CALL,
      });
      await expect(remove()).resolves.toMatchObject({ ok: true, value: { kind: 'deleted' } });
    });

    it('refuses every webhook registration until told otherwise, and reports a failed delivery', async () => {
      const registration = { url: 'https://app.test/api/telegram', secretToken: 'test-secret' };
      const register = async () => fakeTelegram().setWebhook(CONTEXT, registration);

      scriptFake({ control: 'telegram.refuse-webhooks', description: 'Bad Request: bad webhook' });
      await expect(register()).resolves.toMatchObject({
        value: { kind: 'refused', description: 'Bad Request: bad webhook' },
      });
      scriptFake({ control: 'telegram.refuse-webhooks', description: null });
      await expect(register()).resolves.toMatchObject({ value: { kind: 'registered' } });

      scriptFake({ control: 'telegram.fail-webhook-delivery', message: 'Connection refused' });
      await expect(fakeTelegram().getWebhookInfo(CONTEXT)).resolves.toMatchObject({
        value: { lastError: { at: AT, message: 'Connection refused' } },
      });
    });
  });

  it.each([
    [
      { control: 'press-feeds.post', url: FEED, item: { published: 'yesterday' } },
      ['command.item.published: Expected a date as a feed writes it, in RFC 822 or ISO 8601.'],
    ],
    [
      { control: 'press-feeds.publish', url: FEED, feed: { keeps: 0, items: [] } },
      ['command.feed.keeps: Too small: expected number to be >0'],
    ],
    [
      { control: 'press-feeds.fail-next', url: FEED, errors: [] },
      ['command.errors: Too small: expected array to have >=1 items'],
    ],
    [
      { control: 'language-model.set-fallback', configured: 'yes' },
      ['command.configured: Invalid input: expected boolean, received string'],
    ],
    [
      { control: 'language-model.fail-next', provider: 'third', error: { kind: 'timeout' } },
      ['command.provider: Invalid option: expected one of "primary"|"fallback"'],
    ],
    [
      { control: 'language-model.fail-next', provider: 'primary', error: { kind: 'rate_limited' } },
      ['command.error.retryAfterMs: Invalid input: expected number, received undefined'],
    ],
    [
      {
        control: 'language-model.fail-next',
        provider: 'fallback',
        error: { kind: 'quota_refused' },
      },
      ['command.error.retryAfterMs: Invalid input: expected number, received undefined'],
    ],
    [
      { control: 'telegram.deliver', chat: { id: 7, type: 'bot' }, text: 'Hi' },
      [
        'command.chat.type: Invalid option: expected one of "private"|"group"|"supergroup"|"channel"',
      ],
    ],
    [
      { control: 'telegram.fail-next', operation: 'parseUpdate', errors: [{ kind: 'blocked' }] },
      [
        'command.operation: Invalid option: expected one of "checkHealth"|"getMe"|"sendMessage"|"deleteMessage"|"setWebhook"|"getWebhookInfo"|"deleteWebhook"|"getUpdates"',
      ],
    ],
  ])('runs nothing for an invalid command %j, and says what is wrong', async (command, issues) => {
    expect(scriptFake(command)).toStrictEqual({
      ok: false,
      error: { kind: 'invalid_command', issues },
    });
    await expect(feedItems()).resolves.toStrictEqual({ kind: 'unreachable' });
    expect(fakeLanguageModel().providers()).toHaveLength(1);
    await expect(fakeTelegram().getUpdates(CONTEXT, { offset: null })).resolves.toMatchObject({
      value: [],
    });
  });
});
