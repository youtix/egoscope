import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import engineParams from '@data/fixtures/stats-engine/engine-params.json';
import example from '@data/fixtures/stats-engine/profiles/worked-example.json';

import { dateOf, dayCount, MS_PER_DAY } from '../calendar-days';
import { groupCases } from '../cases/grouping';
import { verifyBoxScore } from '../performance/box-score';
import { decisionStanding } from '../tracking/decisions';
import { countCases } from './case-counting';
import { evaluatePlayer } from './evaluate-player';

import type { ContextIndications } from '../cases/doubtful-criteria';
import type { BoxScoreLine } from '../performance/box-score';
import type { EngineParams, EpochMs, EventTypeId, GameId, IsoDate, PlayerId } from '../types';
import type { CaseCounting } from './case-counting';
import type {
  CaseKey,
  EvaluationEvent,
  EvaluationType,
  PlayerEvaluationInput,
  StoredCase,
} from './evaluate-cases';
import type { EvaluationTeamGame } from './evaluate-game';
import type { PlayerEvaluation } from './evaluate-player';
import type { TallyExitReason } from './tally';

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
const EASTERN_OFFSET_MS = 5 * HOUR;
const CONSOLIDATION_MS = 7 * MS_PER_DAY;
const NOW: EpochMs = dayCount(example.nowOn) * MS_PER_DAY + 12 * HOUR;

const { playerId: PLAYER_ID, eventTypeId: T, teamId: TEAM, opponentTeamId: OPPONENT } = example;
const U: EventTypeId = 'public-praise';
const OTHER_PLAYER: PlayerId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
// The example's first season: its name, first day and number of games.
const SEASON = example.seasons[0]?.season ?? '';
const FIRST_ON = example.seasons[0]?.firstGameOn ?? '';
const GAME_COUNT = example.seasons[0]?.gameCount ?? 0;
const TRACKED: StoredCase = { origin: 'tracked', decisions: [] };
const NO_CONTEXT: ContextIndications = { injuryReturn: 'no', gameStakes: 'normal' };
const FLAGGED: ContextIndications = { injuryReturn: 'yes', gameStakes: 'high' };

/** One of his team games: its id, US date, scheduled start and participation, null while not final. */
type Row = Readonly<{ id: GameId; on: IsoDate; startAt: EpochMs; participation: Participation }>;
type Participation = 'played' | 'not_played' | null;

// His team games of that season, one a day from its first day, all played. G1 to G3 are his
// 9th to 11th games, at S1, S2 = S1 + 1 day and S3 = S1 + 2 days, and the 12th follows; the
// reference instants are T1 = S1 − 6 h, T2 = S1 − 3 h and T3 = S1 + 6 h.
const ROWS: readonly Row[] = Array.from({ length: GAME_COUNT }, (_, index) => {
  const on = dateOf(dayCount(FIRST_ON) + index);
  const startAt = (dayCount(on) + 1) * MS_PER_DAY + START_MS;
  return { id: index + 1, on, startAt, participation: 'played' };
});
const LAST_ON = ROWS.at(-1)?.on ?? FIRST_ON;
const [G1, G2, G3] = [9, 10, 11];
const startOf = (id: GameId): EpochMs => ROWS.find((row) => row.id === id)?.startAt ?? NaN;
const [S1, S2] = [startOf(G1), startOf(G2)];
const [T1, T2, T3] = [S1 - 6 * HOUR, S1 - 3 * HOUR, S1 + 6 * HOUR];

/** The rows, G1 changed. */
function withG1(change: Partial<Row>): readonly Row[] {
  return ROWS.map((row) => (row.id === G1 ? { ...row, ...change } : row));
}

/** A team game of his, at home against the opponent, won at home every other game. */
function teamGameOf(row: Row): EvaluationTeamGame {
  const isFinal = row.participation !== null;
  const line: BoxScoreLine = {
    ...example.lines[row.id % 2 === 0 ? 'strong' : 'usual'],
    minutesPrecision: 'seconds',
  };
  const boxScore = row.participation === 'played' ? verifyBoxScore(line, 0) : null;
  const score = row.id % 2 === 0 ? { home: 100, away: 90 } : { home: 90, away: 100 };
  return {
    game: {
      id: row.id,
      season: SEASON,
      phase: 'regular_season',
      status: isFinal ? 'final' : 'scheduled',
      homeTeamId: TEAM,
      awayTeamId: OPPONENT,
      finalScore: isFinal ? score : null,
      scheduledStartAt: row.startAt,
      homeLinesPublished: isFinal,
      awayLinesPublished: isFinal,
      consolidatedAt: isFinal ? row.startAt + CONSOLIDATION_MS : null,
      isEliminationGame: null,
    },
    teamId: TEAM,
    participation: row.participation,
    minutes: boxScore?.decimalMinutes ?? null,
    gameDayOn: row.on,
    endOfDayPacificAt: (dayCount(row.on) + 1) * MS_PER_DAY + PACIFIC_END_MS,
    isBoxScoreUnavailable: false,
    boxScore,
    ejected: false,
  };
}

/** The US Eastern date of an instant. */
const dayOf = (at: EpochMs): IsoDate => dateOf(Math.floor((at - EASTERN_OFFSET_MS) / MS_PER_DAY));

type Changes = Partial<
  Readonly<{ type: EventTypeId; dismissedAt: EpochMs | null; context: ContextIndications }>
>;

/** A detected event of `changes.type`, T by default, known at `at`, not dismissed by default. */
function eventAt(eventId: number, at: EpochMs, changes: Changes = {}): EvaluationEvent {
  const dismissedAt = changes.dismissedAt ?? null;
  return {
    eventId,
    eventTypeId: changes.type ?? T,
    attachmentEvent: {
      kind: 'reference_instant',
      sources: null,
      referenceInstantAt: at,
      referenceInstantOrigin: 'known_instant',
    },
    stateEvent: { origin: 'detected', referenceDayOn: dayOf(at), dismissedAt },
    isDatingToVerify: false,
    contextIndications: changes.context ?? NO_CONTEXT,
    researchConfidence: null,
  };
}

const VALIDATED = {
  status: 'validated',
  calendarDerivation: null,
  switchedOffCriterion: null,
} as const;
/** A validated type, with the reasons of its events that the caller says left the tally. */
const typeOf = (
  eventTypeId: EventTypeId,
  exitReasons: readonly TallyExitReason[] = [],
): EvaluationType => ({ ...VALIDATED, eventTypeId, exitReasons });
const TYPES = [typeOf(T), typeOf(U)];

/** The evaluation's input from his team games and his events, the season stored and read. */
function inputOf(
  events: readonly EvaluationEvent[],
  rows: readonly Row[] = ROWS,
  types: readonly EvaluationType[] = TYPES,
): PlayerEvaluationInput {
  const teamGames = rows.map((row) => teamGameOf(row));
  const games = teamGames.map(({ game }) => game);
  const schedule = { games, series: [], hasLaterSeasonGame: false };
  return {
    player: {
      playerId: PLAYER_ID,
      isWithdrawn: false,
      hasBirthday: true,
      isMappingEstablished: true,
    },
    types,
    events,
    teamGames,
    schedules: [{ season: SEASON, schedule }],
    seasons: {
      firstCoveredSeason: SEASON,
      spans: [{ season: SEASON, firstGameOn: FIRST_ON, lastGameOn: LAST_ON }],
      readSeasons: [{ season: SEASON, hasPlayerLines: true }],
      unpublishedSeason: null,
    },
    now: NOW,
    nowGameDayOn: example.nowOn,
    storedCaseOf: () => TRACKED,
  };
}

const evaluate = (events: readonly EvaluationEvent[], rows = ROWS): PlayerEvaluation =>
  evaluatePlayer(inputOf(events, rows), DEFAULTS);

/** A case all of whose events are dismissed, as the evaluation names it, in a list of its own. */
const dismissed = (
  counting: CaseCounting,
  eventTypeId: EventTypeId,
  eventIds: readonly number[],
) => [{ counting, eventTypeId, eventIds }];

/** The dismissed cases of his one event, known at T1 and dismissed at `dismissedAt`. */
const dismissedOn = (dismissedAt: EpochMs, rows: readonly Row[]): unknown =>
  evaluate([eventAt(1, T1, { dismissedAt })], rows).dismissedCases;

/**
 * Each view of his profile of `eventTypeId`, in the glossary's order (all cases, historical
 * only, tracked only), as its cases, events, grouped events and exits; none without a profile.
 */
function talliesOf({ profiles }: PlayerEvaluation, eventTypeId = T): readonly unknown[] {
  const views = profiles.find((each) => each.eventTypeId === eventTypeId)?.views ?? [];
  return views.map(({ tally }) => {
    const { caseCount, eventCount, groupedEventCount, exitCounts } = tally;
    return [caseCount, eventCount, groupedEventCount, exitCounts];
  });
}
const allCasesOf = (evaluation: PlayerEvaluation, eventTypeId: EventTypeId = T): unknown =>
  talliesOf(evaluation, eventTypeId)[0];

describe('evaluatePlayer of dismissed detected events', () => {
  it('[CL-SEN-05] [CL-DET-15] [SEN-48] keeps a case dismissed 1 ms before its expected game started: no case, named kept, its event an exit of the view of all cases', () => {
    const evaluation = evaluate([eventAt(1, T1, { dismissedAt: S1 - 1 })]);

    expect(evaluation.cases).toStrictEqual([]);
    expect(evaluation.dismissedCases).toStrictEqual(dismissed('kept', T, [1]));
    expect(talliesOf(evaluation)).toStrictEqual([
      [0, 0, 0, { dismissed: 1 }],
      [0, 0, 0, {}],
      [0, 0, 0, {}],
    ]);
  });

  it.each([S1, S1 + 1])(
    '[CL-SEN-05] [CL-DET-15] [DET-44] [CA-DET-24] measures apart, as if not dismissed, a case dismissed at %i, at or after its expected game started, in no profile',
    (dismissedAt) => {
      const evaluation = evaluate([eventAt(1, T1, { dismissedAt })]);
      const [undismissed] = evaluate([eventAt(1, T1)]).cases;

      expect(evaluation.cases).toStrictEqual([undismissed]);
      expect(undismissed).toMatchObject({ status: 'measured', measuredGameId: G1 });
      expect(evaluation.dismissedCases).toStrictEqual(dismissed('measured_apart', T, [1]));
      expect(allCasesOf(evaluation)).toStrictEqual([0, 0, 0, { dismissed: 1 }]);
    },
  );

  it.each([S1 - HOUR, S1 + HOUR])(
    '[CL-VUE-03] [CL-SEN-28] [CL-DET-15] [CA-SEN-17] counts a case that keeps an event from it alone, the event dismissed at %i kept in its ids and an exit',
    (dismissedAt) => {
      const keys: CaseKey[] = [];
      const storedCaseOf = (key: CaseKey): StoredCase => {
        keys.push(key);
        return TRACKED;
      };
      const events = [eventAt(1, T1, { dismissedAt, context: FLAGGED }), eventAt(2, T2)];
      const evaluation = evaluatePlayer({ ...inputOf(events), storedCaseOf }, DEFAULTS);
      const [alone] = evaluate([eventAt(2, T2)]).cases;

      expect(alone).toMatchObject({ referenceInstantAt: T2, triggeredCriteria: [] });
      expect(evaluation.cases).toStrictEqual([{ ...alone, eventIds: [1, 2] }]);
      expect(keys).toStrictEqual([{ eventTypeId: T, measuredGameId: G1, eventIds: [1, 2] }]);
      expect(allCasesOf(evaluation)).toStrictEqual([1, 1, 0, { dismissed: 1 }]);
      expect(evaluation.dismissedCases).toStrictEqual([]);
    },
  );

  it('[CL-SEN-05] [CL-VUE-03] [CL-SEN-28] judges a case all of whose events are dismissed by its last dismissal, and evaluates it as if none were, from all its events, the earliest first', () => {
    const both = (first: EpochMs | null, second: EpochMs | null): PlayerEvaluation =>
      evaluate([
        eventAt(1, T1, { dismissedAt: first }),
        eventAt(2, T2, { dismissedAt: second, context: FLAGGED }),
      ]);
    const apart = both(S1 - HOUR, S1 + HOUR);
    const { cases } = both(null, null);
    // The case that both events give undismissed: from T1, and excluded by E2's context alone.
    const fromBoth = { referenceInstantAt: T1, eventIds: [1, 2], status: 'excluded' };

    expect(apart.cases).toStrictEqual(cases.map((each) => ({ ...each, ...fromBoth })));
    expect(apart.dismissedCases).toStrictEqual(dismissed('measured_apart', T, [1, 2]));
    expect(allCasesOf(apart)).toStrictEqual([0, 0, 0, { dismissed: 2 }]);
    const kept = both(S1 - 2 * HOUR, S1 - HOUR);

    expect(both(S1 + HOUR, S1 - HOUR)).toStrictEqual(apart);
    expect(kept.dismissedCases).toStrictEqual(dismissed('kept', T, [1, 2]));
  });

  it('[CL-DET-15] [SUI-16] [STA-27] measures apart on the game he played next a case dismissed during a game he then missed, which the validation table places before tip-off', () => {
    const dismissedAt = S1 + 30 * MINUTE;
    const rows = withG1({ participation: 'not_played' });
    const evaluation = evaluate([eventAt(1, T1, { dismissedAt })], rows);
    const games = { measuredGameStartAt: S2, expectedGameStartAt: S1, decisions: [] };
    const standing = (allEventsDismissedAt: EpochMs): string =>
      decisionStanding({ ...games, allEventsDismissedAt });

    expect(evaluation.cases.map(({ measuredGameId }) => measuredGameId)).toStrictEqual([G2]);
    expect(evaluation.dismissedCases).toStrictEqual(dismissed('measured_apart', T, [1]));
    expect(standing(dismissedAt)).toBe('removed');
    expect(standing(S2 + MINUTE)).toBe('exit');
  });

  it("[CL-SEN-05] [CL-VUE-03] [STA-27] judges a case by its earliest event's expected game, a game he did not play included", () => {
    const rows = withG1({ participation: 'not_played' });
    const later = eventAt(2, T3, { dismissedAt: T3 + HOUR });
    const both = evaluate([eventAt(1, T1, { dismissedAt: S1 - HOUR }), later], rows);

    expect(both.cases.map((each) => [each.measuredGameId, each.eventIds])).toStrictEqual([
      [G2, [1, 2]],
    ]);
    expect(both.dismissedCases).toStrictEqual(dismissed('measured_apart', T, [1, 2]));
    expect(evaluate([later], rows).dismissedCases).toStrictEqual(dismissed('kept', T, [2]));
  });

  it('[CL-STA-17] [SUI-18] [CL-SEN-05] reads the start of the expected game as the input gives it now: a game postponed after the dismissal keeps the case', () => {
    const postponed = withG1({ startAt: S1 + 12 * HOUR, participation: null });
    const withoutG1 = ROWS.filter(({ id }) => id !== G1);

    expect(dismissedOn(S1 + HOUR, ROWS)).toStrictEqual(dismissed('measured_apart', T, [1]));
    expect(dismissedOn(S1 + HOUR, postponed)).toStrictEqual(dismissed('kept', T, [1]));
    expect(dismissedOn(S1 + HOUR, withoutG1)).toStrictEqual(dismissed('kept', T, [1]));
    expect(dismissedOn(S2, withoutG1)).toStrictEqual(dismissed('measured_apart', T, [1]));
  });

  it('[CL-DET-15] keeps a case all of whose events are dismissed while no expected game is known', () => {
    const rows = ROWS.filter(({ startAt }) => startAt < T1);
    const evaluation = evaluate([eventAt(1, T1, { dismissedAt: T1 + MS_PER_DAY })], rows);

    expect(evaluation.cases).toStrictEqual([]);
    expect(evaluation.dismissedCases).toStrictEqual(dismissed('kept', T, [1]));
  });

  it('[SEN-06] [CL-SEN-29] [CL-DET-09] [DET-44] lets only a case that keeps an event mark the others on its game as co-occurring: a case all of whose events are dismissed marks none, and is marked all the same', () => {
    const coOccurrence = (events: readonly EvaluationEvent[]): unknown =>
      evaluate(events).cases.map((each) => [
        each.eventTypeId,
        each.isCoOccurring,
        each.coOccurringTypeIds,
      ]);
    const praise = eventAt(11, T2, { type: U, dismissedAt: S1 + HOUR });
    const events = [eventAt(1, T1), praise];

    expect(coOccurrence(events)).toStrictEqual([
      [T, false, []],
      [U, true, [T]],
    ]);
    expect(evaluate(events).dismissedCases).toStrictEqual(dismissed('measured_apart', U, [11]));
    expect(coOccurrence([eventAt(1, T1, { dismissedAt: S1 + HOUR }), praise])).toStrictEqual([
      [T, false, []],
      [U, false, []],
    ]);
    expect(coOccurrence([...events, eventAt(12, T2 + MINUTE, { type: U })])).toStrictEqual([
      [T, true, [U]],
      [U, true, [T]],
    ]);
  });

  it('[DET-45] [SEN-48] counts again a reinstated event, whose dismissal instant is null', () => {
    const back = { dismissedAt: null };
    const reinstated = evaluate([eventAt(1, T1, back), eventAt(2, T2, back)]);

    expect(reinstated.cases.map((each) => [each.eventIds, each.status])).toStrictEqual([
      [[1, 2], 'measured'],
    ]);
    expect(reinstated.dismissedCases).toStrictEqual([]);
    expect(allCasesOf(reinstated)).toStrictEqual([1, 2, 1, {}]);
  });

  it("[SEN-33] [SEN-48] adds one exit per dismissed event to its own type's view of all cases, after the caller's", () => {
    const events = [
      eventAt(1, T1, { dismissedAt: S1 - HOUR }),
      eventAt(2, S2 - 6 * HOUR, { dismissedAt: S2 - HOUR }),
      eventAt(3, S2 - 3 * HOUR),
      eventAt(11, T2, { type: U, dismissedAt: S1 + HOUR }),
    ];
    const types = [typeOf(T, ['merged']), typeOf(U)];
    const evaluation = evaluatePlayer(inputOf(events, ROWS, types), DEFAULTS);

    expect(evaluation.dismissedCases).toStrictEqual([
      ...dismissed('kept', T, [1]),
      ...dismissed('measured_apart', U, [11]),
    ]);
    expect(allCasesOf(evaluation, T)).toStrictEqual([1, 1, 0, { dismissed: 2, merged: 1 }]);
    expect(allCasesOf(evaluation, U)).toStrictEqual([0, 0, 0, { dismissed: 1 }]);
  });

  it('[CL-SEN-06] [IMP-18] groups a historical event and a detected one not dismissed on its game into one counted case', () => {
    const source = { publicationDateOn: dayOf(T1), publicationAt: T1 };
    const historical: EvaluationEvent = {
      ...eventAt(1, T1),
      attachmentEvent: {
        kind: 'reference_instant',
        sources: [source],
        referenceInstantAt: T1,
        referenceInstantOrigin: 'known_instant',
      },
      stateEvent: { origin: 'historical', referenceDayOn: dayOf(T1) },
      researchConfidence: 'high',
    };
    const evaluation = evaluate([historical, eventAt(2, T2)]);

    expect(
      evaluation.cases.map((each) => [each.eventIds, each.status, each.measuredGameId]),
    ).toStrictEqual([[[1, 2], 'measured', G1]]);
    expect(allCasesOf(evaluation)).toStrictEqual([1, 2, 1, {}]);
    expect(evaluation.dismissedCases).toStrictEqual([]);
  });
});

type CountingSpec = Changes &
  Partial<Readonly<{ game: GameId; player: PlayerId; origin: 'known_instant' | 'date_only' }>>;

/** An event of his as countCases reads it, on G1 unless `spec` says otherwise. */
function onGame(eventId: number, spec: CountingSpec = {}) {
  const event = eventAt(eventId, T1 + eventId * MINUTE, spec);
  return {
    playerId: spec.player ?? PLAYER_ID,
    eventTypeId: event.eventTypeId,
    eventId,
    measuredGameId: spec.game ?? G1,
    referenceInstantAt: T1 + eventId * MINUTE,
    referenceInstantOrigin: spec.origin ?? 'known_instant',
    event,
    type: typeOf(event.eventTypeId),
  };
}

// With no team game, a case all of whose events are dismissed is kept.
const counted = (events: readonly ReturnType<typeof onGame>[]) =>
  countCases(groupCases(events), { games: [], now: NOW, nowGameDayOn: example.nowOn }, DEFAULTS);

describe('countCases', () => {
  it('[CL-SEN-05] [CL-VUE-03] counts a case from its events not dismissed, in their order, the first of them giving its reference instant and its origin, with every id', () => {
    const [second, fourth] = [onGame(2), onGame(4)];
    const first = onGame(1, { origin: 'date_only', dismissedAt: S1 });
    const [only, ...others] = counted([first, second, onGame(3, { dismissedAt: S1 }), fourth]);
    const group = only?.group;

    expect(others).toStrictEqual([]);
    expect(group?.events).toStrictEqual([second, fourth]);
    expect([group?.referenceInstantAt, group?.referenceInstantOrigin]).toStrictEqual([
      second.referenceInstantAt,
      'known_instant',
    ]);
    expect(only).toMatchObject({
      group: { coOccurringTypeIds: [] },
      eventIds: [1, 2, 3, 4],
      counting: 'counted',
    });
  });

  it('[SEN-06] [CL-SEN-29] lets a case mark only the cases of its own player on its own game', () => {
    const events = [
      onGame(1),
      onGame(2, { type: U, dismissedAt: S1 }),
      onGame(3, { type: U, game: G2 }),
      onGame(4, { type: U, player: OTHER_PLAYER }),
    ];

    expect(
      counted(events).map(({ group, counting }) => [
        group.eventTypeId,
        group.coOccurringTypeIds,
        counting,
      ]),
    ).toStrictEqual([
      [T, [], 'counted'],
      [U, [T], 'kept'],
      [U, [], 'counted'],
      [U, [], 'counted'],
    ]);
  });
});

// Generated situations: one to six detected events of T and U, each known at T1, T2 or T3
// of G1, G2 or G3, so on that game or the next, which he plays, and not dismissed, or
// dismissed at the start of that game plus an offset.
const RELATIVE_INSTANTS = [-6 * HOUR, -3 * HOUR, 6 * HOUR];
const OFFSETS = [-2 * HOUR, -1, 0, 1, 2 * HOUR];
const anyOffset = fc.oneof(fc.constant(null), fc.constantFrom(...OFFSETS));
const anySpecs = fc.uniqueArray(
  fc.record({
    eventId: fc.integer({ min: 1, max: 60 }),
    eventTypeId: fc.constantFrom(T, U),
    game: fc.constantFrom(G1, G2, G3),
    relative: fc.constantFrom(...RELATIVE_INSTANTS),
    offset: anyOffset,
  }),
  { minLength: 1, maxLength: 6, selector: ({ eventId }) => eventId },
);
type Spec = typeof anySpecs extends fc.Arbitrary<(infer S)[]> ? S : never;

const instantOf = ({ game, relative }: Spec): EpochMs => startOf(game) + relative;
/** The first game that starts strictly after the event. */
const gameAfter = ({ game, relative }: Spec): GameId => (relative < 0 ? game : game + 1);
const dismissedAtOf = (spec: Spec): EpochMs | null =>
  spec.offset === null ? null : startOf(gameAfter(spec)) + spec.offset;
const eventOf = (spec: Spec): EvaluationEvent =>
  eventAt(spec.eventId, instantOf(spec), {
    type: spec.eventTypeId,
    dismissedAt: dismissedAtOf(spec),
  });

/** The items in any order. */
function anyOrder<I>(items: readonly I[]): fc.Arbitrary<I[]> {
  return fc.shuffledSubarray([...items], { minLength: items.length, maxLength: items.length });
}

/** How a case of these events counts, by their dismissal instants and the start of its game. */
function countingOf(specs: readonly Spec[], startAt: EpochMs): CaseCounting {
  const instants = specs.map((spec) => dismissedAtOf(spec));
  if (instants.includes(null)) {
    return 'counted';
  }
  return Math.max(...instants.map((at) => at ?? NaN)) >= startAt ? 'measured_apart' : 'kept';
}

/** The oracle: the events by type and game, the earliest first, and how each case counts. */
function oracleCases(specs: readonly Spec[]): ReturnType<typeof dismissed> {
  const ordered = specs
    .toSorted((left, right) => left.eventId - right.eventId)
    .toSorted((left, right) => instantOf(left) - instantOf(right));
  const byCase = Map.groupBy(ordered, (spec) => `${spec.eventTypeId} ${String(gameAfter(spec))}`);
  return [...byCase.values()].map((caseSpecs) => {
    const [first] = caseSpecs;
    if (first === undefined) {
      throw new Error('A case without an event');
    }
    const counting = countingOf(caseSpecs, startOf(gameAfter(first)));
    return {
      counting,
      eventTypeId: first.eventTypeId,
      eventIds: caseSpecs.map(({ eventId }) => eventId),
    };
  });
}

describe('evaluatePlayer of any dismissed detected events', () => {
  it('[CL-SEN-05] [CL-SEN-06] [CL-VUE-03] gives the same cases, profiles and dismissed cases whatever the order of his events and team games', () => {
    const anyShuffled = anySpecs.chain((specs) => {
      const input = inputOf(specs.map((spec) => eventOf(spec)));
      return fc.record({
        input: fc.constant(input),
        events: anyOrder(input.events),
        teamGames: anyOrder(input.teamGames),
      });
    });
    fc.assert(
      fc.property(anyShuffled, ({ input, events, teamGames }) => {
        expect(evaluatePlayer({ ...input, events, teamGames }, DEFAULTS)).toStrictEqual(
          evaluatePlayer(input, DEFAULTS),
        );
      }),
    );
  });

  it('[CL-SEN-05] [CL-DET-15] counts a case that keeps an event, and measures apart or keeps one all of whose events are dismissed by its last dismissal against the start of its game', () => {
    fc.assert(
      fc.property(anySpecs, (specs) => {
        const evaluation = evaluate(specs.map((spec) => eventOf(spec)));
        const oracle = oracleCases(specs);

        expect(evaluation.cases.map(({ eventIds }) => eventIds)).toStrictEqual(
          oracle.filter(({ counting }) => counting !== 'kept').map(({ eventIds }) => eventIds),
        );
        expect(evaluation.dismissedCases).toStrictEqual(
          oracle.filter(({ counting }) => counting !== 'counted'),
        );
      }),
    );
  });

  it('[SEN-48] [DET-44] [CA-SEN-17] gives the profiles of his events not dismissed, each dismissed event an exit of its type after those the caller gives', () => {
    const callerTypes = [typeOf(T, ['merged']), typeOf(U)];
    const withExits = (removed: readonly Spec[]): readonly EvaluationType[] =>
      callerTypes.map((type) => {
        const exits = removed.filter(({ eventTypeId }) => eventTypeId === type.eventTypeId);
        return {
          ...type,
          exitReasons: [...type.exitReasons, ...exits.map((): TallyExitReason => 'dismissed')],
        };
      });
    fc.assert(
      fc.property(anySpecs, (specs) => {
        const kept = specs.filter(({ offset }) => offset === null).map((spec) => eventOf(spec));
        const types = withExits(specs.filter(({ offset }) => offset !== null));
        const events = specs.map((spec) => eventOf(spec));
        const all = evaluatePlayer(inputOf(events, ROWS, callerTypes), DEFAULTS);

        expect(all.profiles).toStrictEqual(
          evaluatePlayer(inputOf(kept, ROWS, types), DEFAULTS).profiles,
        );
      }),
    );
  });
});
