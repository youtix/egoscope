import fc from 'fast-check';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import { callHooks, casesChange, inOrder } from './fetch-changes';

import type { UnitChanges } from './fetch-changes';
import type { CasesChange, FetchQueueHooks } from './types';

const FIRST = '00000000-0000-4000-8000-000000000001';
const SECOND = '00000000-0000-4000-8000-000000000002';
const CAUSES = ['stats_correction', 'new_cases', 'baseline_updated'] as const;

const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

const scopeOf = (playerIds: readonly string[], gameIds: readonly number[]) => ({
  kind: 'statistics_update' as const,
  playerIds,
  gameIds,
});

/** A change drawn by the property: a cause, and players and games that may repeat or be missing. */
type Drawn = Readonly<{
  cause: (typeof CAUSES)[number];
  playerIds: readonly string[];
  gameIds: readonly number[];
}>;

/** What `inOrder` must give for the drawn changes: per cause in order, its players and games once each, sorted. */
function expectedOf(drawn: readonly Drawn[]): readonly CasesChange[] {
  const expected: CasesChange[] = [];
  for (const cause of CAUSES) {
    const own = drawn.filter((item) => item.cause === cause);
    const playerIds = [...new Set(own.flatMap((item) => item.playerIds))].toSorted(byCodeUnits);
    const gameIds = [...new Set(own.flatMap((item) => item.gameIds))].toSorted((a, b) => a - b);
    if (playerIds.length > 0 && gameIds.length > 0) {
      expected.push({ cause, scope: scopeOf(playerIds, gameIds) });
    }
  }
  return expected;
}

describe('the changes of cases of a fetch unit', () => {
  it('[CL-SEN-16] gives no change for a scope without a player or without a game', () => {
    expect(casesChange('new_cases', { playerIds: [], gameIds: [3] })).toBeNull();
    expect(casesChange('new_cases', { playerIds: [FIRST], gameIds: [] })).toBeNull();
    expect(casesChange('new_cases', { playerIds: [FIRST], gameIds: [3] })).toStrictEqual({
      cause: 'new_cases',
      scope: scopeOf([FIRST], [3]),
    });
  });

  it('[CL-SEN-17] merges each cause into one item, in the order correction, new cases, baseline', () => {
    const changes: CasesChange[] = [
      { cause: 'baseline_updated', scope: scopeOf([SECOND], [12, 4]) },
      { cause: 'new_cases', scope: scopeOf([SECOND], [7]) },
      { cause: 'stats_correction', scope: scopeOf([FIRST], [9]) },
      { cause: 'new_cases', scope: scopeOf([FIRST, SECOND], [7, 2]) },
      { cause: 'baseline_updated', scope: scopeOf([FIRST], [4]) },
    ];

    expect(inOrder(changes)).toStrictEqual([
      { cause: 'stats_correction', scope: scopeOf([FIRST], [9]) },
      { cause: 'new_cases', scope: scopeOf([FIRST, SECOND], [2, 7]) },
      { cause: 'baseline_updated', scope: scopeOf([FIRST, SECOND], [4, 12]) },
    ]);
  });

  it.each([
    { causes: [], expected: null },
    { causes: ['stats_correction'], expected: ['stats_correction'] },
    { causes: ['new_cases'], expected: ['new_cases'] },
    { causes: ['baseline_updated'], expected: ['baseline_updated'] },
    {
      causes: ['baseline_updated', 'stats_correction'],
      expected: ['stats_correction', 'baseline_updated'],
    },
    { causes: ['new_cases', 'stats_correction'], expected: ['stats_correction', 'new_cases'] },
    { causes: ['baseline_updated', 'new_cases'], expected: ['new_cases', 'baseline_updated'] },
    {
      causes: ['baseline_updated', 'new_cases', 'stats_correction'],
      expected: ['stats_correction', 'new_cases', 'baseline_updated'],
    },
  ] as const)('[CL-SEN-17] lists the causes $causes as $expected', ({ causes, expected }) => {
    const changes = causes.map((cause) => ({ cause, scope: scopeOf([FIRST], [1]) }));
    const listed = inOrder(changes);

    expect(listed === null ? null : listed.map((change) => change.cause)).toStrictEqual(expected);
  });

  it('[CL-SEN-16] [CL-SEN-17] keeps every player and game of a cause once, and none of another', () => {
    const change = fc.record({
      cause: fc.constantFrom(...CAUSES),
      playerIds: fc.array(fc.constantFrom(FIRST, SECOND), { maxLength: 3 }),
      gameIds: fc.array(fc.integer({ min: 1, max: 20 }), { maxLength: 4 }),
    });
    fc.assert(
      fc.property(fc.array(change, { maxLength: 8 }), (drawn) => {
        const listed = inOrder(
          drawn.map(({ cause, playerIds, gameIds }) => ({
            cause,
            scope: scopeOf(playerIds, gameIds),
          })),
        );
        expect(listed ?? []).toStrictEqual(expectedOf(drawn));
      }),
    );
  });
});

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}

/** Hooks that note each call in `calls` and accept it. */
const noting = (calls: string[]): FetchQueueHooks => ({
  onCasesChanged: async (_tx, changes) => {
    calls.push(`cases ${changes.map(({ cause }) => cause).join(' ')}`);
    return accepted();
  },
  onTeamHistoryChanged: async (_tx, playerId) => {
    calls.push(`team ${playerId}`);
    return accepted();
  },
  onHistoryStored: async (_tx, playerId) => {
    calls.push(`history ${playerId}`);
    return accepted();
  },
});

describe('the hooks of a fetch unit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-17] [CL-JOU-03] [CL-STA-25] calls the cases hook once in order, then each team and history hook once per player', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const called = async (changes: UnitChanges) => {
      const calls: string[] = [];
      const done = await database.db.transaction(async (tx) =>
        callHooks(tx, changes, noting(calls)),
      );
      return { done, calls };
    };

    await expect(
      called({
        cases: [
          { cause: 'new_cases', scope: scopeOf([FIRST], [2]) },
          { cause: 'stats_correction', scope: scopeOf([SECOND], [1]) },
        ],
        teamHistory: [SECOND, FIRST, SECOND],
        historyStored: [FIRST, FIRST],
      }),
    ).resolves.toStrictEqual({
      done: ok(undefined),
      calls: [
        'cases stats_correction new_cases',
        `team ${SECOND}`,
        `team ${FIRST}`,
        `history ${FIRST}`,
      ],
    });
    await expect(
      called({ cases: [], teamHistory: [FIRST], historyStored: [] }),
    ).resolves.toStrictEqual({ done: ok(undefined), calls: [`team ${FIRST}`] });
  });

  it('[TRV-30] [CL-SEN-16] answers the refusal of a team hook, and calls no hook after it', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const calls: string[] = [];
    const refusing: FetchQueueHooks<string> = {
      ...noting(calls),
      onTeamHistoryChanged: async (_tx, playerId) => {
        calls.push(`team ${playerId}`);
        await Promise.resolve();
        return err('refused');
      },
    };
    const changes = { cases: [], teamHistory: [FIRST, SECOND], historyStored: [FIRST] };

    await expect(
      database.db.transaction(async (tx) => callHooks(tx, changes, refusing)),
    ).resolves.toStrictEqual(err('refused'));
    expect(calls).toStrictEqual([`team ${FIRST}`]);
  });
});
