import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { decisionStanding, isPostTipOff, isPostTipOffDecision } from './decisions';

import type { EpochMs } from '../types';
import type {
  DecisionStanding,
  DecisionStandingInput,
  PostTipOffDecisionEffect,
  TipOffGames,
  TrackedCaseDecision,
} from './decisions';

// Instants in milliseconds: an expected game at 1,000 and, once established, a measured game
// at 5,000, the tip-off that counts then.
const EXPECTED_START = 1000;
const MEASURED_START = 5000;
const GAMES: TipOffGames = {
  measuredGameStartAt: MEASURED_START,
  expectedGameStartAt: EXPECTED_START,
};
// A case whose measured game at 10,000 was replaced, by a change decided at 15,000, by a
// measured game at 20,000, the case's current game.
const REPLACED_START = 10_000;
const CHANGED_AT = 15_000;
const NEW_START = 20_000;
const NEW_GAMES: TipOffGames = { measuredGameStartAt: NEW_START, expectedGameStartAt: null };

function decision(
  effect: PostTipOffDecisionEffect,
  decidedAt: EpochMs,
  replacedGameStartAt: EpochMs | null = null,
): TrackedCaseDecision {
  return { effect, decidedAt, replacedGameStartAt };
}

// The measured-game change decided after the replaced game started, before the new one.
const CHANGE = decision('measured_game_change', CHANGED_AT, REPLACED_START);
// The same change, decided before the replaced game, then at 16,000, started.
const EARLY_CHANGE = decision('measured_game_change', CHANGED_AT, CHANGED_AT + 1000);

function standingOf(input: Partial<DecisionStandingInput>): DecisionStanding {
  return decisionStanding({ ...GAMES, decisions: [], allEventsDismissedAt: null, ...input });
}

function changedStandingOf(input: Partial<DecisionStandingInput>): DecisionStanding {
  return standingOf({ ...NEW_GAMES, ...input });
}

const effect = fc.constantFrom<PostTipOffDecisionEffect>('exit', 'entry', 'measured_game_change');
// Instants around the measured game's start, so that decisions often share one.
const instant = fc.integer({ min: MEASURED_START - 4, max: MEASURED_START + 4 });
const maybeInstant = fc.option(instant, { nil: null });
// One run in twenty-one draws an untouched case whose replaced starts touch it and whose first
// and last decisions differ: 300 runs all miss it with a chance below 1e-6.
const REPLACED_START_RUNS = 300;

/** Some items in their recording order, with the last one drawn apart, null for an empty list. */
type Drawn<T> = Readonly<{ list: readonly T[]; last: T | null }>;

/**
 * Draws a list of at most six items, the empty one included, with its last item drawn apart, so
 * that an oracle reads that item without reading the list given to the code.
 */
function drawnList<T>(item: fc.Arbitrary<T>): fc.Arbitrary<Drawn<T>> {
  return fc
    .option(fc.tuple(fc.array(item, { maxLength: 5 }), item), { nil: null })
    .map((drawn) =>
      drawn === null ? { list: [], last: null } : { list: [...drawn[0], drawn[1]], last: drawn[1] },
    );
}

/** Whether a decision of the list is after the measured game's start, or after the game it replaced. */
function isTouched(decisions: readonly TrackedCaseDecision[]): boolean {
  return decisions.some(
    (item) =>
      item.decidedAt >= MEASURED_START ||
      (item.effect === 'measured_game_change' &&
        item.replacedGameStartAt !== null &&
        item.decidedAt >= item.replacedGameStartAt),
  );
}

/** The standing that a case of GAMES takes, written apart from the code under test. */
function expectedStanding(
  { list: decisions, last }: Drawn<TrackedCaseDecision>,
  allEventsDismissedAt: EpochMs | null,
): DecisionStanding {
  const wasTouched = isTouched(decisions);
  if (allEventsDismissedAt !== null) {
    return wasTouched || allEventsDismissedAt >= MEASURED_START ? 'exit' : 'removed';
  }
  return wasTouched ? (last?.effect ?? 'untouched') : 'untouched';
}

/** The standings that adding replaced starts may turn a standing into. */
function standingsAfterReplacedStarts(
  before: DecisionStanding,
  latest: TrackedCaseDecision | null,
): readonly DecisionStanding[] {
  if (before === 'untouched') {
    return ['untouched', latest?.effect ?? 'untouched'];
  }
  return before === 'removed' ? ['removed', 'exit'] : [before];
}

describe('isPostTipOff', () => {
  it('[SUI-17] [CL-DET-15] places an instant against the measured game once established, at its start included', () => {
    expect(isPostTipOff(MEASURED_START, GAMES)).toBe(true);
    expect(isPostTipOff(MEASURED_START - 1, GAMES)).toBe(false);
    // The expected game's start no longer counts once the measured game is established.
    expect(isPostTipOff(EXPECTED_START, GAMES)).toBe(false);
  });

  it('[SUI-17] [CL-DET-15] places an instant against the expected game while no measured game is established', () => {
    const games: TipOffGames = { measuredGameStartAt: null, expectedGameStartAt: EXPECTED_START };
    expect(isPostTipOff(EXPECTED_START, games)).toBe(true);
    expect(isPostTipOff(EXPECTED_START - 1, games)).toBe(false);
  });

  it('[SUI-16] [CL-DET-15] places every instant before tip-off while no game is known', () => {
    const games: TipOffGames = { measuredGameStartAt: null, expectedGameStartAt: null };
    fc.assert(
      fc.property(fc.integer(), (at) => {
        expect(isPostTipOff(at, games)).toBe(false);
      }),
    );
  });
});

describe('isPostTipOffDecision', () => {
  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] counts a measured-game change made after the replaced game started, before the new one', () => {
    expect(isPostTipOffDecision(CHANGE, NEW_GAMES)).toBe(true);
    expect(isPostTipOffDecision(EARLY_CHANGE, NEW_GAMES)).toBe(false);
  });

  it('[SUI-17] [CL-DET-15] [CL-SUI-19] judges an exit or an entry against the current game alone, whatever replaced start it carries', () => {
    expect(isPostTipOffDecision(decision('exit', CHANGED_AT, REPLACED_START), NEW_GAMES)).toBe(
      false,
    );
    expect(isPostTipOffDecision(decision('entry', CHANGED_AT, REPLACED_START), NEW_GAMES)).toBe(
      false,
    );
    expect(isPostTipOffDecision(decision('entry', NEW_START, REPLACED_START), NEW_GAMES)).toBe(
      true,
    );
  });
});

describe('decisionStanding', () => {
  it('[SUI-16] [CL-DET-09] removes a case whose last undismissed event was dismissed before tip-off', () => {
    expect(standingOf({ allEventsDismissedAt: MEASURED_START - 1 })).toBe('removed');
  });

  it('[SUI-16] [CL-DET-15] judges the dismissal that left no event against the measured game, else the expected one', () => {
    // Dismissed after the expected game's start, but before the later measured game's: a
    // dismissal before tip-off once the measured game is established.
    expect(standingOf({ allEventsDismissedAt: EXPECTED_START + 1 })).toBe('removed');
    expect(
      standingOf({ measuredGameStartAt: null, allEventsDismissedAt: EXPECTED_START + 1 }),
    ).toBe('exit');
    expect(
      standingOf({
        measuredGameStartAt: null,
        expectedGameStartAt: null,
        allEventsDismissedAt: EXPECTED_START + 1,
      }),
    ).toBe('removed');
  });

  it('[SUI-16] [CL-DET-09] shows a case whose last undismissed event was dismissed at or after tip-off as an exit, whatever its decisions', () => {
    expect(standingOf({ allEventsDismissedAt: MEASURED_START })).toBe('exit');
    expect(
      standingOf({
        allEventsDismissedAt: MEASURED_START + 1,
        decisions: [decision('entry', MEASURED_START + 2)],
      }),
    ).toBe('exit');
  });

  it('[SUI-17] [CL-DET-09] [CL-SUI-19] shows a case all of whose events were dismissed before tip-off as an exit once a decision after tip-off touched it', () => {
    expect(
      standingOf({
        allEventsDismissedAt: MEASURED_START - 1,
        decisions: [decision('entry', MEASURED_START + 1)],
      }),
    ).toBe('exit');
  });

  it('[SUI-17] leaves a case without a decision, or with decisions before tip-off only, untouched', () => {
    expect(standingOf({})).toBe('untouched');
    expect(
      standingOf({
        decisions: [decision('exit', EXPECTED_START), decision('entry', MEASURED_START - 1)],
      }),
    ).toBe('untouched');
  });

  it.each(['exit', 'entry', 'measured_game_change'] as const)(
    '[SUI-17] [CL-SUI-10] stands a case by the effect %s of a decision at tip-off',
    (decisionEffect) => {
      expect(standingOf({ decisions: [decision(decisionEffect, MEASURED_START)] })).toBe(
        decisionEffect,
      );
    },
  );

  it('[SUI-17] [CL-SUI-10] [CA-SUI-14] stands a case dismissed before tip-off and reinstated after it as an entry', () => {
    expect(
      standingOf({
        decisions: [decision('exit', MEASURED_START - 1), decision('entry', MEASURED_START + 1)],
      }),
    ).toBe('entry');
  });

  it('[SUI-17] [CL-SUI-10] stands a case touched several times by the last decision given, whatever the instants', () => {
    const decisions = [
      decision('entry', MEASURED_START + 3),
      decision('measured_game_change', MEASURED_START + 9),
      decision('exit', MEASURED_START + 5),
    ];
    expect(standingOf({ decisions })).toBe('exit');
    expect(standingOf({ decisions: decisions.toReversed() })).toBe('entry');
  });

  it('[SUI-17] [CL-SUI-10] stands two decisions at one instant by the one given last, with no precedence of an effect', () => {
    const at = MEASURED_START + 1;
    const pairs = [
      ['entry', 'exit'],
      ['exit', 'entry'],
      ['measured_game_change', 'entry'],
      ['entry', 'measured_game_change'],
    ] as const;
    expect(
      pairs.map((effects) => standingOf({ decisions: effects.map((item) => decision(item, at)) })),
    ).toStrictEqual(['exit', 'entry', 'entry', 'measured_game_change']);
  });

  it('[SUI-17] [CL-SUI-10] stands a case by the decision recorded last, even when its instant is the earlier one', () => {
    expect(
      standingOf({
        decisions: [decision('exit', MEASURED_START + 5), decision('entry', MEASURED_START + 3)],
      }),
    ).toBe('entry');
    // Touched by the entry, then moved to a case whose game starts later: the exit that was
    // recorded last stands the case although its instant is before tip-off.
    expect(
      standingOf({
        decisions: [decision('entry', MEASURED_START), decision('exit', MEASURED_START - 1)],
      }),
    ).toBe('exit');
  });

  it('[SUI-17] [CL-DET-15] reclassifies a decision when a later measured game is established', () => {
    const decisions = [decision('exit', EXPECTED_START + 1)];
    expect(standingOf({ measuredGameStartAt: null, decisions })).toBe('exit');
    expect(standingOf({ decisions })).toBe('untouched');
  });

  it('[SUI-17] [CL-SUI-10] stands any list of decisions without a replaced start by the last one given when one is after tip-off, untouched otherwise', () => {
    const plain = fc.record({
      effect,
      decidedAt: fc.integer({ min: 0, max: 10_000 }),
      replacedGameStartAt: fc.constant(null),
    });
    const earlierAndLast = fc.tuple(fc.array(plain, { size: 'medium' }), plain);
    fc.assert(
      fc.property(earlierAndLast, ([earlier, last]) => {
        const decisions = [...earlier, last];
        const isTouchedCase = decisions.some(({ decidedAt }) => decidedAt >= MEASURED_START);
        expect(standingOf({ decisions })).toBe(isTouchedCase ? last.effect : 'untouched');
      }),
    );
  });
});

describe('decisionStanding of a case whose measured game was changed', () => {
  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] stands a case changed after the replaced game started as a measured-game change, before the new game starts', () => {
    expect(changedStandingOf({ decisions: [CHANGE] })).toBe('measured_game_change');
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] leaves a case changed before the replaced game started untouched', () => {
    expect(changedStandingOf({ decisions: [EARLY_CHANGE] })).toBe('untouched');
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] counts a change made at the replaced game start, not one made just before it', () => {
    const atStart = decision('measured_game_change', REPLACED_START, REPLACED_START);
    const justBefore = decision('measured_game_change', REPLACED_START - 1, REPLACED_START);
    expect(changedStandingOf({ decisions: [atStart] })).toBe('measured_game_change');
    expect(changedStandingOf({ decisions: [justBefore] })).toBe('untouched');
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] leaves a change that replaced no known game untouched before the new game starts', () => {
    const noGame = decision('measured_game_change', CHANGED_AT, null);
    expect(changedStandingOf({ decisions: [noGame] })).toBe('untouched');
  });

  it('[SUI-17] [CL-DET-15] [CL-SUI-19] leaves a case untouched by an exit or an entry before the new game, whatever replaced start it carries', () => {
    expect(changedStandingOf({ decisions: [decision('exit', CHANGED_AT, REPLACED_START)] })).toBe(
      'untouched',
    );
    expect(changedStandingOf({ decisions: [decision('entry', CHANGED_AT, REPLACED_START)] })).toBe(
      'untouched',
    );
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] judges the replaced start whichever game is current, the expected one included', () => {
    const expectedOnly: TipOffGames = { measuredGameStartAt: null, expectedGameStartAt: NEW_START };
    expect(standingOf({ ...expectedOnly, decisions: [CHANGE] })).toBe('measured_game_change');
  });

  it('[SUI-17] [CL-SUI-10] stands a changed case by a later decision after the new game started', () => {
    const entered = [CHANGE, decision('entry', NEW_START)];
    expect(changedStandingOf({ decisions: entered })).toBe('entry');
    expect(changedStandingOf({ decisions: [...entered, decision('exit', NEW_START + 1000)] })).toBe(
      'exit',
    );
  });

  it('[SUI-17] [CL-SUI-10] [CL-SUI-19] stands a changed case by its latest decision even before the new game starts', () => {
    const exited = [CHANGE, decision('exit', CHANGED_AT + 2000)];
    expect(changedStandingOf({ decisions: exited })).toBe('exit');
    expect(
      changedStandingOf({ decisions: [...exited, decision('entry', CHANGED_AT + 3000)] }),
    ).toBe('entry');
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] shows a changed case all of whose events were then dismissed before the new game as an exit', () => {
    const dismissedAt = CHANGED_AT + 2000;
    expect(changedStandingOf({ decisions: [CHANGE], allEventsDismissedAt: dismissedAt })).toBe(
      'exit',
    );
  });

  it('[SUI-16] [CL-DET-09] [CL-DET-15] [CL-SUI-19] removes an untouched case all of whose events were dismissed before the new game', () => {
    const dismissedAt = CHANGED_AT + 2000;
    expect(
      changedStandingOf({ decisions: [EARLY_CHANGE], allEventsDismissedAt: dismissedAt }),
    ).toBe('removed');
    expect(changedStandingOf({ allEventsDismissedAt: dismissedAt })).toBe('removed');
  });

  it('[SUI-16] [CL-DET-09] shows a case all of whose events were dismissed after the new game started as an exit, whatever its decisions', () => {
    const decisionSets = [[], [CHANGE], [EARLY_CHANGE]];
    expect(
      decisionSets.map((decisions) =>
        changedStandingOf({ decisions, allEventsDismissedAt: NEW_START }),
      ),
    ).toStrictEqual(['exit', 'exit', 'exit']);
  });

  it('[SUI-16] [SUI-17] [CL-SUI-03] [CL-SUI-19] [CL-SUI-10] [CL-DET-09] [CL-DET-15] stands any case by whether a decision touched it, its latest decision and its dismissal', () => {
    const anyDecision = fc.record({
      effect,
      decidedAt: instant,
      replacedGameStartAt: maybeInstant,
    });
    fc.assert(
      fc.property(drawnList(anyDecision), maybeInstant, (drawn, allEventsDismissedAt) => {
        expect(standingOf({ decisions: drawn.list, allEventsDismissedAt })).toBe(
          expectedStanding(drawn, allEventsDismissedAt),
        );
      }),
    );
  });

  it('[SUI-17] [CL-SUI-03] [CL-SUI-19] changes, by replaced starts, only an untouched standing into the latest effect and a removed one into an exit, and nothing by those of exits and entries', () => {
    // Decisions at tip-off or before it, so that most cases are untouched until their changes
    // get replaced starts, each start within 4 ms of its decision's instant, so that about half
    // of the changes then touch; every other dismissal is null.
    const decidedAt = fc.integer({ min: MEASURED_START - 4, max: MEASURED_START });
    const plain = fc.record({ effect, decidedAt, replacedGameStartAt: fc.constant(null) });
    const startOffset = fc.option(fc.integer({ min: -4, max: 4 }), { nil: null });
    const pairsArbitrary = drawnList(fc.tuple(plain, startOffset));
    const dismissal = fc.option(instant, { nil: null, freq: 2 });
    fc.assert(
      fc.property(pairsArbitrary, dismissal, ({ list: pairs, last }, allEventsDismissedAt) => {
        const decisions = pairs.map(([item]) => item);
        const before = standingOf({ decisions, allEventsDismissedAt });
        const withStarts = pairs.map(([item, offset]) => ({
          ...item,
          replacedGameStartAt: offset === null ? null : item.decidedAt + offset,
        }));
        const onExitsAndEntries = withStarts.map((item) =>
          item.effect === 'measured_game_change' ? { ...item, replacedGameStartAt: null } : item,
        );
        expect(standingsAfterReplacedStarts(before, last?.[0] ?? null)).toContain(
          standingOf({ decisions: withStarts, allEventsDismissedAt }),
        );
        expect(standingOf({ decisions: onExitsAndEntries, allEventsDismissedAt })).toBe(before);
      }),
      { numRuns: REPLACED_START_RUNS },
    );
  });
});
