import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { caseManualDecisions, cases, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertValidCase,
  playerWithEveryStatus,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { possibleDecisionOf } from './decision-state';
import { excludeCase, reinstateCase } from './manual-decisions';

import type { DecisionKind } from './decision-state';
import type { CaseRow } from './types';
import type { Database } from '@/lib/db';
import type { PlayerWithEveryStatus } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9));
const HOUR_MS = 3_600_000;
/** Far above the ids that the identity gives the other decisions of the file. */
const FIRST_DECISION_ID = 9001;
// A second research type, whose case shares the measured game of a case of the media storm.
const OTHER_TYPE = 'transfer-rumor';

/** `value`, which the test expects to be there. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

describe('the decision that a case can take', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: PlayerWithEveryStatus;
  let measured: CaseRow;

  /** The case `caseId` moved to `set`, as a recalculation would store it. */
  async function caseWith(caseId: number, set: Partial<CaseRow>): Promise<CaseRow> {
    const [row] = await db.update(cases).set(set).where(eq(cases.id, caseId)).returning();
    return present(row);
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    const restoreClock = installFakeClock(fixedClock(AT));
    db = database.db;
    world = await playerWithEveryStatus(db, await profiledPlayer(db));
    measured = await caseWith(present(world.profiled.cases[0]).id, { status: 'measured' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The stored row of the case `caseId`. */
  async function stored(caseId: number): Promise<CaseRow> {
    const [row] = await db.select().from(cases).where(eq(cases.id, caseId));
    return present(row);
  }

  /** What `possibleDecisionOf` gives for the stored row of the case `caseId`. */
  const possible = async (caseId: number) => possibleDecisionOf(db, await stored(caseId));

  /** A decision of `kind` on the case, sent with the version that its row holds. */
  async function decide(kind: DecisionKind, caseId: number) {
    const { rowVersion: expectedVersion } = await stored(caseId);
    const input = { comment: null, expectedVersion };
    return db.transaction(async (tx) =>
      kind === 'exclude'
        ? excludeCase(tx, caseId, { ...input, reason: 'playing_time' })
        : reinstateCase(tx, caseId, { ...input, reason: 'incorrect_context_indication' }),
    );
  }

  /** A decision written on the case as `decide` would, at the game and instant given. */
  async function decisionRow(
    values: Readonly<{ kind: DecisionKind; gameId: number; id?: number; decidedAt?: number }>,
  ) {
    const { kind, gameId, id, decidedAt = AT } = values;
    await db
      .insert(caseManualDecisions)
      .overridingSystemValue()
      .values({
        ...(id !== undefined && { id }),
        caseId: measured.id,
        decidedAt: new Date(decidedAt),
        kind,
        ...(kind === 'exclude'
          ? { exclusionReason: 'playing_time', previousStatus: 'measured' }
          : {
              reinstatementReason: 'incorrect_context_indication',
              previousStatus: 'excluded',
            }),
        measuredGameId: gameId,
      });
  }

  /** What a decision of `kind` on the case answers: `done`, or the kind of its refusal. */
  async function outcomeOf(kind: DecisionKind, caseId: number): Promise<string> {
    const result = await decide(kind, caseId);
    return result.ok ? 'done' : result.error.kind;
  }

  /**
   * The decision given for the case, then what each of the two operations answers to it, the
   * one given asked last, since its success changes the case.
   */
  async function answerOf(caseId: number) {
    const given = await possible(caseId);
    const order: readonly [DecisionKind, DecisionKind] =
      given === 'exclude' ? ['reinstate', 'exclude'] : ['exclude', 'reinstate'];
    const [first, second] = order;
    const firstOutcome = await outcomeOf(first, caseId);
    const secondOutcome = await outcomeOf(second, caseId);
    const outcomes = new Map([
      [first, firstOutcome],
      [second, secondOutcome],
    ]);
    return { given, exclude: outcomes.get('exclude'), reinstate: outcomes.get('reinstate') };
  }

  /**
   * A case of each state that a stored row can be in, with the decision it can take: a case
   * measured, one excluded, and four that are neither, two of them with a game.
   */
  async function statesAndDecisions() {
    const { excluded, notMeasurable, profiled } = world;
    const [, second, third, fourth] = profiled.cases;
    const notMeasurableWithGame = await caseWith(present(second).id, {
      status: 'not_measurable',
      statusReason: 'box_score_incomplete',
    });
    const awaitingWithGame = await caseWith(present(third).id, {
      status: 'awaiting_game',
      statusReason: 'statistics_pending',
    });
    const awaitingWithoutGame = await caseWith(present(fourth).id, {
      status: 'awaiting_game',
      statusReason: 'statistics_pending',
      measuredGameId: null,
    });
    return [
      { name: 'measured', row: measured, kind: 'exclude' },
      { name: 'excluded', row: excluded, kind: 'reinstate' },
      { name: 'not measurable, with a game', row: notMeasurableWithGame, kind: null },
      { name: 'not measurable, without a game', row: notMeasurable, kind: null },
      { name: 'awaiting its game, with a game', row: awaitingWithGame, kind: null },
      { name: 'awaiting its game, without a game', row: awaitingWithoutGame, kind: null },
    ] as const;
  }

  it('[SEN-17] [CL-SEN-12] gives exclude for a measured case and reinstate for an excluded one, without a decision', async () => {
    await expect(possible(measured.id)).resolves.toBe('exclude');
    await expect(possible(world.excluded.id)).resolves.toBe('reinstate');
  });

  it('[SEN-17] gives no decision for a case neither measured nor excluded, with a game or without', async () => {
    const states = await statesAndDecisions();

    const given = states.filter(({ kind }) => kind === null);
    const answers = await Promise.all(
      given.map(async ({ name, row }) => ({
        name,
        hasGame: row.measuredGameId !== null,
        kind: await possible(row.id),
      })),
    );
    expect(answers).toStrictEqual([
      { name: 'not measurable, with a game', hasGame: true, kind: null },
      { name: 'not measurable, without a game', hasGame: false, kind: null },
      { name: 'awaiting its game, with a game', hasGame: true, kind: null },
      { name: 'awaiting its game, without a game', hasGame: false, kind: null },
    ]);
  });

  it('[SEN-17] [CL-SEN-12] gives the opposite decision once one is made, before any recalculation', async () => {
    await expect(decide('exclude', measured.id)).resolves.toMatchObject({ ok: true });
    await expect(stored(measured.id)).resolves.toMatchObject({ status: 'measured' });
    await expect(possible(measured.id)).resolves.toBe('reinstate');

    await expect(decide('reinstate', measured.id)).resolves.toMatchObject({ ok: true });
    await expect(possible(measured.id)).resolves.toBe('exclude');
  });

  it('[CL-SEN-12] reads the latest decision on the game by its identifier, not by its instant', async () => {
    const gameId = present(measured.measuredGameId);
    // The exclusion, of the later instant and the lower identifier, is stored first, so that
    // neither an order by instant nor a read without an order gives the reinstatement.
    await decisionRow({ kind: 'exclude', gameId, id: FIRST_DECISION_ID, decidedAt: AT });
    await decisionRow({
      kind: 'reinstate',
      gameId,
      id: FIRST_DECISION_ID + 1,
      decidedAt: AT - HOUR_MS,
    });

    await expect(possible(measured.id)).resolves.toBe('exclude');
  });

  it('[CL-SEN-12] reads the stored status again when the decision was made on another game', async () => {
    const otherGame = present(present(world.profiled.cases[1]).measuredGameId);
    expect(otherGame).not.toBe(measured.measuredGameId);

    await decisionRow({ kind: 'exclude', gameId: otherGame });

    await expect(possible(measured.id)).resolves.toBe('exclude');
  });

  it('[SEN-17] counts no decision made on another case of the same game', async () => {
    const rumor = await insertEventType(db, { id: OTHER_TYPE, name: 'Transfer rumor' });
    const other = await insertValidCase(db, {
      playerId: measured.playerId,
      measuredGameId: present(measured.measuredGameId),
      overrides: { eventTypeId: rumor.id },
    });

    await expect(decide('exclude', other.id)).resolves.toMatchObject({ ok: true });

    await expect(possible(measured.id)).resolves.toBe('exclude');
    await expect(possible(other.id)).resolves.toBe('reinstate');
  });

  it('[SEN-17] [CL-SEN-12] agrees with the operations for a case of every state: they accept the decision it gives and refuse the other', async () => {
    const [fifth, sixth] = world.profiled.cases.slice(4);
    // Two states that a decision leaves before any recalculation runs.
    await expect(decide('exclude', present(fifth).id)).resolves.toMatchObject({ ok: true });
    await expect(decide('exclude', present(sixth).id)).resolves.toMatchObject({ ok: true });
    await expect(decide('reinstate', present(sixth).id)).resolves.toMatchObject({ ok: true });
    const states = [
      ...(await statesAndDecisions()),
      { name: 'excluded by a decision', row: present(fifth), kind: 'reinstate' },
      { name: 'reinstated by a decision', row: present(sixth), kind: 'exclude' },
    ] as const;

    const answers = [];
    for (const { name, row } of states) {
      answers.push({ name, ...(await answerOf(row.id)) });
    }
    expect(answers).toStrictEqual(
      states.map(({ name, kind }) => ({
        name,
        given: kind,
        exclude: kind === 'exclude' ? 'done' : 'status_not_allowed',
        reinstate: kind === 'reinstate' ? 'done' : 'status_not_allowed',
      })),
    );
  });
});
