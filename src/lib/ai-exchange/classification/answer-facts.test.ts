import { describe, expect, it } from 'vitest';

import { checkAnswer } from './answer';

import type { CheckedPart } from './answer';
import type { CheckedValidatedTypeFact } from './answer-facts';
import type { ClassificationRequest, ClassificationRequestArticle } from './request';

const PLAYER_A = '3f1c9a2e-7b4d-4e8a-9c61-2d5f8e0b7a14';
const PUBLISHED_AT = '2026-11-24T14:30:00-05:00';
const DESCRIPTION =
  "At a press conference, team X's coach questioned player A's ability to decide a game.";
const JUSTIFICATION = 'An identified coach publicly belittled the player at a press conference.';

const article = (articleId: string, publishedAt: string): ClassificationRequestArticle => ({
  articleId,
  title: 'A coach doubts the guard of the Harbor City Gulls',
  excerpt: null,
  outlet: 'The Lakeside Ledger',
  publishedAt,
  publishedPrecision: 'exact',
  players: [
    {
      playerId: PLAYER_A,
      names: ['Darian Wexley'],
      events: [
        {
          playerEventId: '501',
          eventType: 'public-humiliation',
          referenceDate: '2026-11-23T20:00:00-05:00',
          description: 'An opponent mocks the player on social media.',
        },
      ],
    },
  ],
});
const request = (...articles: readonly ClassificationRequestArticle[]): ClassificationRequest => ({
  instructionsVersion: '1.0',
  validatedTypes: [
    {
      id: 'public-humiliation',
      name: 'public-humiliation',
      definition: 'The definition of public-humiliation.',
      inclusionCriteria: 'Its inclusion criteria.',
      exclusionCriteria: 'Its exclusion criteria.',
      datingRule: 'Its dating rule.',
      knownInAdvance: false,
      genericExample: 'Its example.',
    },
  ],
  doNotRepropose: [],
  calendarTypes: [],
  articles,
});

const result = (articleId: string, timingHint: unknown): unknown => ({
  articleId,
  players: [
    {
      playerId: PLAYER_A,
      validatedTypeFacts: [
        {
          eventType: 'public-humiliation',
          detectionConfidence: 86,
          description: DESCRIPTION,
          novelty: 'new_fact',
          playerEventId: null,
          timingHint,
          context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
          justification: JUSTIFICATION,
        },
      ],
      knownEntryFacts: [],
      newTypeFacts: [],
      calendarFacts: [],
    },
  ],
});
// The answer is written in camel case here and sent in snake case: `timingHint` is `timing_hint`.
const CAPITAL = /[A-Z]/gu;
const snakeKey = (key: string): string =>
  key.replaceAll(CAPITAL, (capital) => `_${capital.toLowerCase()}`);
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const snakeMembers = (member: Readonly<Record<string, unknown>>): unknown =>
  Object.fromEntries(Object.entries(member).map(([key, inner]) => [snakeKey(key), inner]));
const answer = (...results: readonly unknown[]): string =>
  JSON.stringify({ results }, (_key, member: unknown) =>
    isRecord(member) ? snakeMembers(member) : member,
  );
const check = (text: string, sent: ClassificationRequest): readonly CheckedPart[] =>
  checkAnswer(text, sent, { maxDescriptionLength: 200 });

const CHECKED: CheckedValidatedTypeFact = {
  kind: 'validated_type',
  eventTypeId: 'public-humiliation',
  detectionConfidence: 86,
  description: { kept: true, text: DESCRIPTION },
  novelty: 'new_fact',
  playerEventId: null,
  timingHintOn: null,
  context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
  justification: { kept: true, text: JUSTIFICATION },
};
const usable = (articleId: string, timingHintOn: string | null): CheckedPart => ({
  articleId,
  playerId: PLAYER_A,
  kind: 'facts',
  facts: [{ ...CHECKED, timingHintOn }],
});

describe('checkAnswer, timing hints', () => {
  it.each(['2026-11-22T10:00+01:00', '2026-02-30', 'Sunday'])(
    '[CL-DET-02] makes the timing hint %s, not a day, unusable',
    (value) => {
      const path = ['results', 0, 'players', 0, 'validated_type_facts', 0, 'timing_hint'];
      const parts = check(answer(result('1024', value)), request(article('1024', PUBLISHED_AT)));
      expect(parts).toStrictEqual([
        {
          articleId: '1024',
          playerId: PLAYER_A,
          kind: 'unusable',
          reason: { kind: 'invalid_date', path, value },
        },
      ]);
    },
  );

  // The publication day itself is kept, whether the date sent is an instant or a day alone.
  it.each([
    ['2026-11-25', '2026-11-24T14:30:00-05:00', null],
    ['2026-11-24', '2026-11-24T14:30:00-05:00', '2026-11-24'],
    ['2026-11-23', '2026-11-24T14:30:00-05:00', '2026-11-23'],
    ['2026-11-25', '2026-11-24', null],
    ['2026-11-24', '2026-11-24', '2026-11-24'],
  ])(
    '[CL-DET-02] [CL-DET-06] reads the timing hint %s of an article published %s as %s',
    (hint, publishedAt, read) => {
      const parts = check(answer(result('1024', hint)), request(article('1024', publishedAt)));
      expect(parts).toStrictEqual([usable('1024', read)]);
    },
  );

  it('[CL-DET-02] [CL-DET-06] compares each timing hint with the publication date of its own article', () => {
    const sent = request(
      article('1024', '2026-11-24T14:30:00-05:00'),
      article('1025', '2026-11-26T14:30:00-05:00'),
    );
    const parts = check(answer(result('1024', '2026-11-25'), result('1025', '2026-11-25')), sent);
    expect(parts).toStrictEqual([usable('1024', null), usable('1025', '2026-11-25')]);
  });
});
