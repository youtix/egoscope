import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import engineParams from '@data/fixtures/stats-engine/engine-params.json';
import example from '@data/fixtures/stats-engine/profiles/worked-example.json';

import { dateOf, dayCount, MS_PER_DAY } from '../calendar-days';
import { attachToMeasuredGame } from '../measured-game/attachment';
import { verifyBoxScore } from '../performance/box-score';
import { evaluatePlayer } from '../profiles/evaluate-player';
import { isDecidedBeforeWalk } from './case-state';
import { eventPrecedence, precedenceEntries } from './event-precedence';

import type { Attachment } from '../measured-game/attachment';
import type { Precedence, PrecedenceSource } from '../measured-game/precedence';
import type { BoxScoreLine } from '../performance/box-score';
import type {
  EvaluationEvent,
  EvaluationType,
  PlayerEvaluationInput,
} from '../profiles/evaluate-cases';
import type { EvaluationTeamGame } from '../profiles/evaluate-game';
import type { EngineParams, EpochMs, EventTypeId, GameId, IsoDate } from '../types';
import type { CaseSeasons, CaseStateInput } from './case-state';

// The registry's defaults. JSON gives the baseline phase as a string, which the comparison
// narrows to a BaselinePhase (types.test.ts).
const DEFAULTS: EngineParams = {
  ...engineParams,
  games: {
    ...engineParams.games,
    postseasonBaseline:
      engineParams.games.postseasonBaseline === 'regular_season' ? 'regular_season' : 'postseason',
  },
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// A game starts at 19:30 US Eastern, taken as UTC-5 all year: 00:30 UTC the next day. Its
// day ends at 08:00 UTC the next day in the Pacific time zone, and it is consolidated a week
// later. The evaluation runs at noon UTC of the example's day, years after every game.
const START_MS = 30 * MINUTE;
const PACIFIC_END_MS = 8 * HOUR;
const CONSOLIDATION_MS = 7 * MS_PER_DAY;
const NOW: EpochMs = dayCount(example.nowOn) * MS_PER_DAY + 12 * HOUR;

const { playerId: PLAYER_ID, eventTypeId: T, teamId: TEAM, opponentTeamId: OPPONENT } = example;
const U: EventTypeId = 'public-praise';
// The example's first two seasons: their names, first days and numbers of games.
const [FIRST, LATER] = example.seasons;
const SEASON = FIRST?.season ?? '';
const LATER_SEASON = LATER?.season ?? '';

/** One of his team games: its id, season, US date and participation, null while not final. */
type Row = Readonly<{ id: GameId; season: string; on: IsoDate; participation: Participation }>;
type Participation = 'played' | 'not_played' | null;

/** His team games of a season, one a day from its first day, all played, ids from `firstId`. */
function seasonRows(spec: typeof FIRST, firstId: number): readonly Row[] {
  const firstOn = spec?.firstGameOn ?? '';
  return Array.from({ length: spec?.gameCount ?? 0 }, (_, index) => ({
    id: firstId + index,
    season: spec?.season ?? '',
    on: dateOf(dayCount(firstOn) + index),
    participation: 'played',
  }));
}

// G1 to G12 of the first season, G_n on the US date D_n = D_1 + (n − 1) days, at K_n.
const ROWS = seasonRows(FIRST, 1);
const LATER_ROWS = seasonRows(LATER, 101);
const dayOn = (id: GameId): IsoDate => dateOf(dayCount(FIRST?.firstGameOn ?? '') + id - 1);
const startOf = (id: GameId): EpochMs => (dayCount(dayOn(id)) + 1) * MS_PER_DAY + START_MS;
/** The end of a US date in Pacific time, as time.endOfDayPacific gives it. */
const pacificEndOf = (on: IsoDate): EpochMs => (dayCount(on) + 1) * MS_PER_DAY + PACIFIC_END_MS;

/** The rows, the game `id` not final. */
const withPending = (id: GameId): readonly Row[] =>
  ROWS.map((row) => (row.id === id ? { ...row, participation: null } : row));

/** A team game of his, at home against the opponent, won at home every other game. */
function teamGameOf(row: Row): EvaluationTeamGame {
  const isFinal = row.participation !== null;
  const line: BoxScoreLine = {
    ...example.lines[row.id % 2 === 0 ? 'strong' : 'usual'],
    minutesPrecision: 'seconds',
  };
  const boxScore = row.participation === 'played' ? verifyBoxScore(line, 0) : null;
  const score = row.id % 2 === 0 ? { home: 100, away: 90 } : { home: 90, away: 100 };
  const scheduledStartAt = (dayCount(row.on) + 1) * MS_PER_DAY + START_MS;
  return {
    game: {
      id: row.id,
      season: row.season,
      phase: 'regular_season',
      status: isFinal ? 'final' : 'scheduled',
      homeTeamId: TEAM,
      awayTeamId: OPPONENT,
      finalScore: isFinal ? score : null,
      scheduledStartAt,
      homeLinesPublished: isFinal,
      awayLinesPublished: isFinal,
      consolidatedAt: isFinal ? scheduledStartAt + CONSOLIDATION_MS : null,
      isEliminationGame: null,
    },
    teamId: TEAM,
    participation: row.participation,
    minutes: boxScore?.decimalMinutes ?? null,
    gameDayOn: row.on,
    endOfDayPacificAt: pacificEndOf(row.on),
    isBoxScoreUnavailable: false,
    boxScore,
    ejected: false,
  };
}

const NO_CONTEXT = { injuryReturn: 'no', gameStakes: 'normal' } as const;

/** A date-only source dated `on`, and a source at `at`, with its US date. */
const dated = (on: IsoDate): PrecedenceSource => ({ publicationDateOn: on, publicationAt: null });
const timed = (at: EpochMs, on: IsoDate): PrecedenceSource => ({
  publicationDateOn: on,
  publicationAt: at,
});

/**
 * A historical event of T, public at the end of the date `publicOn` in Pacific time,
 * date-only, with its `sources`.
 */
function historical(
  eventId: number,
  publicOn: IsoDate,
  sources: readonly PrecedenceSource[],
): EvaluationEvent {
  return {
    eventId,
    eventTypeId: T,
    attachmentEvent: {
      kind: 'reference_instant',
      sources,
      referenceInstantAt: pacificEndOf(publicOn),
      referenceInstantOrigin: 'date_only',
    },
    stateEvent: { origin: 'historical', referenceDayOn: publicOn },
    isDatingToVerify: false,
    contextIndications: NO_CONTEXT,
    researchConfidence: 'high',
  };
}

/** A historical event of U, public at `publicAt`, on the US date `publicOn`, with its `sources`. */
function timedOfU(publicAt: EpochMs, publicOn: IsoDate, sources: readonly PrecedenceSource[]) {
  const event = historical(5, publicOn, sources);
  const attachmentEvent: EvaluationEvent['attachmentEvent'] = {
    kind: 'reference_instant',
    sources,
    referenceInstantAt: publicAt,
    referenceInstantOrigin: 'known_instant',
  };
  return { ...event, eventTypeId: U, attachmentEvent };
}

/** A detected event of T, known at `at`, its US date `on`, not dismissed. */
function detected(eventId: number, at: EpochMs, on: IsoDate): EvaluationEvent {
  return {
    eventId,
    eventTypeId: T,
    attachmentEvent: {
      kind: 'reference_instant',
      sources: null,
      referenceInstantAt: at,
      referenceInstantOrigin: 'known_instant',
    },
    stateEvent: { origin: 'detected', referenceDayOn: on, dismissedAt: null },
    isDatingToVerify: false,
    contextIndications: NO_CONTEXT,
    researchConfidence: null,
  };
}

/** A calendar-derived event of U on the game of `row`. */
function calendar(eventId: number, row: Row): EvaluationEvent {
  return {
    eventId,
    eventTypeId: U,
    attachmentEvent: { kind: 'calendar_derived', derivedGame: teamGameOf(row) },
    stateEvent: { origin: 'calendar' },
    isDatingToVerify: false,
    contextIndications: NO_CONTEXT,
    researchConfidence: null,
  };
}

const typeOf = (eventTypeId: EventTypeId): EvaluationType => ({
  eventTypeId,
  status: 'validated',
  calendarDerivation: null,
  switchedOffCriterion: null,
  exitReasons: [],
});

// The seasons as a case state reads them: both seasons stored, read and with lines.
const SEASONS: CaseSeasons = {
  firstCoveredSeason: SEASON,
  spans: [FIRST, LATER].map((spec, index) => ({
    season: spec?.season ?? '',
    firstGameOn: spec?.firstGameOn ?? '',
    lastGameOn: (index === 0 ? ROWS : LATER_ROWS).at(-1)?.on ?? '',
  })),
  readSeasons: [
    { season: SEASON, hasPlayerLines: true },
    { season: LATER_SEASON, hasPlayerLines: true },
  ],
  unpublishedSeason: null,
};

// The ways a rule before the walk decides a case (CL-SEN-05 steps 2 to 5).
const BEFORE_WALK_RULES = [
  'its season not covered',
  'his mapping not established',
  'its season not read',
] as const;
type BeforeWalkRule = (typeof BEFORE_WALK_RULES)[number];

/** What each rule before the walk reads. */
const BEFORE_WALK: Readonly<
  Record<BeforeWalkRule, Readonly<{ seasons: CaseSeasons; isMappingEstablished: boolean }>>
> = {
  'its season not covered': {
    seasons: { ...SEASONS, readSeasons: [{ season: SEASON, hasPlayerLines: false }] },
    isMappingEstablished: true,
  },
  'his mapping not established': { seasons: SEASONS, isMappingEstablished: false },
  'its season not read': { seasons: { ...SEASONS, readSeasons: [] }, isMappingEstablished: true },
};
type Situation = BeforeWalkRule | 'none';
const SITUATIONS: readonly Situation[] = ['none', ...BEFORE_WALK_RULES];

/** The evaluation's input from his events and team games, in a `situation` of the seasons. */
function inputOf(
  events: readonly EvaluationEvent[],
  rows: readonly Row[] = ROWS,
  situation: Situation = 'none',
): PlayerEvaluationInput {
  const { seasons, isMappingEstablished } =
    situation === 'none'
      ? { seasons: SEASONS, isMappingEstablished: true }
      : BEFORE_WALK[situation];
  const teamGames = rows.map((row) => teamGameOf(row));
  const games = teamGames.map(({ game }) => game);
  return {
    player: { playerId: PLAYER_ID, isWithdrawn: false, hasBirthday: true, isMappingEstablished },
    types: [typeOf(T), typeOf(U)],
    events,
    teamGames,
    schedules: [SEASON, LATER_SEASON].map((season) => ({
      season,
      schedule: {
        games: games.filter((game) => game.season === season),
        series: [],
        hasLaterSeasonGame: false,
      },
    })),
    seasons,
    now: NOW,
    nowGameDayOn: example.nowOn,
    storedCaseOf: () => ({ origin: 'historical', decisions: [] }),
  };
}

const precedencesOf = (input: PlayerEvaluationInput): ReadonlyMap<number, Precedence> =>
  evaluatePlayer(input, DEFAULTS).precedences;

/** The attachment of `event` over the games of `input`, as the evaluation makes it. */
function attachmentOf(event: EvaluationEvent, input: PlayerEvaluationInput): Attachment {
  const context = { games: input.teamGames, now: input.now, nowGameDayOn: input.nowGameDayOn };
  return attachToMeasuredGame(event.attachmentEvent, context, DEFAULTS);
}

/** The case state's input of `event` in `input`, whose statistics nothing here asks for. */
function stateInputOf(event: EvaluationEvent, input: PlayerEvaluationInput): CaseStateInput {
  return {
    event: event.stateEvent,
    seasons: input.seasons,
    isDatingToVerify: event.isDatingToVerify,
    isMappingEstablished: input.player.isMappingEstablished,
    attachment: attachmentOf(event, input),
    statisticsOf: () => ({ boxScoreStatus: 'incomplete', consolidation: 'consolidated' }),
  };
}

// G9, played, the derived game of a calendar-derived event.
const PLAYED_G9: Row = { id: 9, season: SEASON, on: dayOn(9), participation: 'played' };

// A hand-built attachment to G9 that carries a precedence, which only a historical event's has.
const ATTACHED_WITH_PRECEDENCE: Attachment = {
  status: 'attached',
  measuredGameId: 9,
  referenceInstantAt: null,
  referenceInstantOrigin: 'known_in_advance',
  absences: [],
  precedence: 'established',
};

// G9, at K9 on D9, and the days around it: each event is public at the end of D8, so that
// G9 is the first game after it.
const [D8, D9, D10, K9] = [dayOn(8), dayOn(9), dayOn(10), startOf(9)];

/** Each end of the walk, with the precedence, measured game and origin it gives. */
const WALK_ENDS = [
  {
    // A date-only source the day before the game he played.
    title: 'established by a date-only source',
    event: historical(1, D8, [dated(D8)]),
    rows: ROWS,
    expected: ['established', 9, 'date_only'],
  },
  {
    // A source timed an hour before its tip-off.
    title: 'established by a timed source',
    event: historical(1, D8, [timed(K9 - HOUR, D9)]),
    rows: ROWS,
    expected: ['established', 9, 'date_only'],
  },
  {
    // Every source after the tip-off of the game he played: no measured game.
    title: 'not established, every source after it',
    event: historical(1, D8, [timed(K9 + HOUR, D9), dated(D10)]),
    rows: ROWS,
    expected: ['not_established', null, 'date_only'],
  },
  {
    // After its one shift, the second walk reaches the next game he played.
    title: 'uncertain, then on the next game played',
    event: historical(1, D8, [dated(D9)]),
    rows: ROWS,
    expected: ['uncertain', 10, 'uncertain_precedence_shift'],
  },
  {
    // After its one shift, the second walk stops at a game not final yet.
    title: 'uncertain, then on a game not final',
    event: historical(1, D8, [dated(D9)]),
    rows: withPending(10),
    expected: ['uncertain', 10, 'uncertain_precedence_shift'],
  },
  {
    // The walk stops at a game not final yet, which a source precedes.
    title: 'established by the shortcut',
    event: historical(1, D8, [dated(D8)]),
    rows: withPending(9),
    expected: ['established', 9, 'date_only'],
  },
  {
    // The walk stops at a game not final yet, and no source precedes it.
    title: 'to verify, no source before the game',
    event: historical(1, D8, [dated(D9)]),
    rows: withPending(9),
    expected: ['to_verify', 9, 'date_only'],
  },
];

describe('eventPrecedence', () => {
  it.each(WALK_ENDS)(
    '[IMP-18] [CL-IMP-17] [SEN-44] [CL-SEN-07] is $title',
    ({ event, rows, expected }) => {
      const input = inputOf([event], rows);
      const [evaluated] = evaluatePlayer(input, DEFAULTS).cases;

      expect([
        eventPrecedence(stateInputOf(event, input)),
        evaluated?.measuredGameId,
        evaluated?.referenceInstantOrigin,
      ]).toStrictEqual(expected);
      expect(precedencesOf(input)).toStrictEqual(new Map([[1, expected[0]]]));
    },
  );

  it.each(BEFORE_WALK_RULES)(
    '[IMP-18] [CL-IMP-17] [CL-SEN-05] is to verify when a rule before the walk decides the case: %s',
    (situation) => {
      const event = historical(1, dayOn(8), [dated(dayOn(8))]);
      const input = inputOf([event], ROWS, situation);
      const stateInput = stateInputOf(event, input);

      expect([stateInput.attachment.precedence, isDecidedBeforeWalk(stateInput)]).toStrictEqual([
        'established',
        true,
      ]);
      expect(eventPrecedence(stateInput)).toBe('to_verify');
      expect(precedencesOf(input)).toStrictEqual(new Map([[1, 'to_verify']]));
    },
  );

  it('[IMP-18] [CL-IMP-17] [CL-SEN-05] is to verify for a season not read, though a game of a later season would let the shortcut say established', () => {
    const event = historical(1, dayOn(8), [dated(dayOn(8))]);
    const seasons = { ...SEASONS, readSeasons: [{ season: LATER_SEASON, hasPlayerLines: true }] };
    const input = { ...inputOf([event], LATER_ROWS), seasons };
    const stateInput = stateInputOf(event, input);

    // Its first stored candidate, G101, lies past the window: the shortcut reads it all the same.
    expect([stateInput.attachment.precedence, stateInput.attachment.measuredGameId]).toStrictEqual([
      'established',
      null,
    ]);
    expect(eventPrecedence(stateInput)).toBe('to_verify');
    expect(precedencesOf(input)).toStrictEqual(new Map([[1, 'to_verify']]));
  });

  it('[IMP-18] [CL-IMP-17] is the attachment’s own when no rule before the walk decides', () => {
    const event = historical(1, dayOn(8), [dated(dayOn(8))]);
    const stateInput = stateInputOf(event, inputOf([event]));

    expect(isDecidedBeforeWalk(stateInput)).toBe(false);
    expect(eventPrecedence(stateInput)).toBe('established');
  });

  it('[IMP-18] [CL-IMP-17] gives none for a detected event, his mapping established or not', () => {
    const event = detected(1, startOf(9) - 3 * HOUR, dayOn(9));
    const mapped = inputOf([event]);
    const unmapped = inputOf([event], ROWS, 'his mapping not established');

    expect(
      [mapped, unmapped].map((input) => eventPrecedence(stateInputOf(event, input))),
    ).toStrictEqual([null, null]);
    expect(isDecidedBeforeWalk(stateInputOf(event, unmapped))).toBe(true);
    expect(precedencesOf(unmapped)).toStrictEqual(new Map());
  });

  it('[IMP-18] [CL-IMP-17] gives none for a calendar-derived event, and its attachment’s own were it to carry one', () => {
    const event = calendar(1, PLAYED_G9);
    const input = inputOf([event], ROWS, 'its season not read');
    const handBuilt = { ...stateInputOf(event, input), attachment: ATTACHED_WITH_PRECEDENCE };

    expect(eventPrecedence(stateInputOf(event, input))).toBeNull();
    expect(eventPrecedence(handBuilt)).toBe('established');
    expect(precedencesOf(input)).toStrictEqual(new Map());
  });
});

describe('isDecidedBeforeWalk', () => {
  it('[CL-SEN-05] is false for a calendar-derived event, whatever the seasons and the marks', () => {
    const event = calendar(1, PLAYED_G9);
    const decided = SITUATIONS.map((situation) => {
      const stateInput = stateInputOf(event, inputOf([event], ROWS, situation));
      return isDecidedBeforeWalk({ ...stateInput, isDatingToVerify: true });
    });

    expect(decided).toStrictEqual([false, false, false, false]);
  });

  it('[CL-SEN-05] is true for each rule before the walk, the dating mark included, and false otherwise', () => {
    const event = historical(1, dayOn(8), [dated(dayOn(8))]);
    const decided = SITUATIONS.map((situation) =>
      isDecidedBeforeWalk(stateInputOf(event, inputOf([event], ROWS, situation))),
    );
    const marked = { ...stateInputOf(event, inputOf([event])), isDatingToVerify: true };

    expect(decided).toStrictEqual([false, true, true, true]);
    expect(isDecidedBeforeWalk(marked)).toBe(true);
  });
});

describe('precedenceEntries', () => {
  it('[IMP-18] [CL-IMP-17] drops the events without a precedence and keeps the order of the others', () => {
    const entries = precedenceEntries([
      { eventId: 5, precedence: 'uncertain' },
      { eventId: 2, precedence: null },
      { eventId: 3, precedence: 'to_verify' },
      { eventId: 1, precedence: 'not_established' },
    ]);

    expect(entries).toStrictEqual([
      [5, 'uncertain'],
      [3, 'to_verify'],
      [1, 'not_established'],
    ]);
  });
});

// One event of each class, each the first of its case: established on G3, not established
// at G5, uncertain at G7 then measured on G8, to verify at G10 not final, established at G10
// by the shortcut (of U, so a case of its own), a detected one on G12 and a calendar-derived
// one of U on G11.
const EACH_ROWS = withPending(10);
const EACH_CLASS: readonly EvaluationEvent[] = [
  historical(1, dayOn(2), [dated(dayOn(2))]),
  historical(2, dayOn(4), [timed(startOf(5) + HOUR, dayOn(5)), dated(dayOn(6))]),
  historical(3, dayOn(6), [dated(dayOn(7))]),
  historical(4, dayOn(9), [dated(dayOn(10))]),
  timedOfU(startOf(10) - HOUR, D10, [dated(D9)]),
  detected(6, startOf(12) - 3 * HOUR, dayOn(12)),
  calendar(7, { ...PLAYED_G9, id: 11, on: dayOn(11) }),
];
const EACH_PRECEDENCE: readonly (readonly [number, Precedence])[] = [
  [1, 'established'],
  [2, 'not_established'],
  [3, 'uncertain'],
  [4, 'to_verify'],
  [5, 'established'],
];

describe('evaluatePlayer precedences', () => {
  it('[IMP-18] [CL-IMP-17] gives one entry per historical event, in the order of his cases, and none for the others', () => {
    const evaluation = evaluatePlayer(inputOf(EACH_CLASS, EACH_ROWS), DEFAULTS);

    expect([...evaluation.precedences]).toStrictEqual(EACH_PRECEDENCE);
    expect(
      evaluation.cases.map(({ eventIds, measuredGameId }) => [eventIds, measuredGameId]),
    ).toStrictEqual([
      [[1], 3],
      [[2], null],
      [[3], 8],
      [[4], 10],
      [[5], 10],
      [[6], 12],
      [[7], 11],
    ]);
  });

  it('[IMP-18] [CL-IMP-17] [CL-SEN-06] keeps each event’s own class in a case of two events on one game', () => {
    // Established on G4, a date-only source on D_3; and uncertain on G3, then shifted onto G4.
    const events = [
      historical(1, dayOn(3), [dated(dayOn(3))]),
      historical(2, dayOn(2), [dated(dayOn(3))]),
    ];
    const evaluation = evaluatePlayer(inputOf(events), DEFAULTS);

    expect(
      evaluation.cases.map(({ eventIds, measuredGameId, referenceInstantOrigin }) => [
        eventIds,
        measuredGameId,
        referenceInstantOrigin,
      ]),
    ).toStrictEqual([[[1, 2], 4, 'date_only']]);
    expect([...evaluation.precedences]).toStrictEqual([
      [1, 'established'],
      [2, 'uncertain'],
    ]);
  });

  it('[IMP-18] [SEN-36] gives the same entries whatever the order of his events and team games', () => {
    const shuffled = <V>(values: readonly V[]) =>
      fc.shuffledSubarray([...values], { minLength: values.length, maxLength: values.length });
    fc.assert(
      fc.property(shuffled(EACH_CLASS), shuffled(EACH_ROWS), (events, rows) => {
        expect(precedencesOf(inputOf(events, rows))).toStrictEqual(new Map(EACH_PRECEDENCE));
      }),
      { numRuns: 30 },
    );
  });

  it('[IMP-18] [CL-IMP-17] [CL-SEN-05] gives each historical event its attachment’s class, or to verify when a rule before the walk decides', () => {
    // Its sources, one to three, before D_9, on D_9 timed before or after K_9 or untimed, or after D_9.
    const placements: readonly PrecedenceSource[] = [
      dated(dayOn(7)),
      timed(startOf(9) - HOUR, dayOn(9)),
      dated(dayOn(9)),
      timed(startOf(9) + HOUR, dayOn(9)),
      dated(dayOn(10)),
    ];
    const sources = fc.subarray([...placements], { minLength: 1, maxLength: 3 });
    fc.assert(
      fc.property(
        sources,
        fc.constantFrom(...SITUATIONS),
        fc.boolean(),
        (from, situation, pending) => {
          const event = historical(1, dayOn(8), from);
          const input = inputOf([event], pending ? withPending(9) : ROWS, situation);
          const stateInput = stateInputOf(event, input);
          const expected = isDecidedBeforeWalk(stateInput)
            ? 'to_verify'
            : stateInput.attachment.precedence;

          expect(precedencesOf(input)).toStrictEqual(new Map([[1, expected]]));
        },
      ),
      { numRuns: 60 },
    );
  });
});
