import { asc, eq, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, trackedCaseDecisions, trackedCases } from '@/lib/db';
import { setParam } from '@/lib/params';
import { decisionStanding, isPostTipOffDecision } from '@/lib/stats-engine';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertCalendarCase,
  insertDetectedEvent,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { recordDecision } from './decisions';

import type { DecisionInput } from './decisions';
import type { Database } from '@/lib/db';
import type { TipOffGames, TrackedCaseDecision } from '@/lib/stats-engine';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// His case was detected at 17:00 in New York on 10 November 2026, before his game at 19:30.
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 10, 22, 0));
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const BEFORE = toEpochMs(TIP_OFF - HOUR_MS);
const AFTER = toEpochMs(TIP_OFF + HOUR_MS);
// The games a decision is placed against: his expected game, and none.
const EXPECTED: TipOffGames = { measuredGameStartAt: null, expectedGameStartAt: TIP_OFF };
const NO_GAME: TipOffGames = { measuredGameStartAt: null, expectedGameStartAt: null };
const RECORDED = { ok: true, value: undefined } as const;

/** The decisions recorded on the tracked case of case `caseId`, in their recording order, as `DecisionInput`s with the start they keep. */
async function decisionsOf(db: Database, caseId: number) {
  const rows = await db
    .select({ decision: trackedCaseDecisions })
    .from(trackedCaseDecisions)
    .innerJoin(trackedCases, eq(trackedCases.id, trackedCaseDecisions.trackedCaseId))
    .where(eq(trackedCases.caseId, caseId))
    .orderBy(asc(trackedCaseDecisions.id));
  return rows.map(({ decision }) => ({
    kind: decision.kind,
    effect: decision.effect,
    eventId: decision.playerEventId,
    decidedAt: toEpochMs(decision.decidedAt.getTime()),
    replacedGameStartAt:
      decision.replacedGameStartAt === null
        ? null
        : toEpochMs(decision.replacedGameStartAt.getTime()),
  }));
}

/** A decision as `decisionsOf` reads it back: an exit or an entry keeps no replaced start. */
function stored(decision: DecisionInput) {
  return {
    kind: decision.kind,
    effect: decision.effect,
    eventId: decision.eventId,
    decidedAt: decision.decidedAt,
    replacedGameStartAt:
      decision.effect === 'measured_game_change' ? decision.replacedGameStartAt : null,
  };
}

describe('the decisions on a tracked case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  /** `recordDecision` in a transaction of its own. */
  const decide = async (caseId: number, decision: DecisionInput) =>
    db.transaction(async (tx) => recordDecision(tx, caseId, decision));
  /** Records each decision in turn, and gives their results. */
  const decideEach = async (caseId: number, decisions: readonly DecisionInput[]) => {
    const results = [];
    for (const decision of decisions) {
      results.push(await decide(caseId, decision));
    }
    return results;
  };
  /** His media-storm case of origin tracked with its tracked case, and its detected event. */
  const trackedCase = async () => {
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId,
      createdAt: CREATED_AT,
      publishedAt: toEpochMs(CREATED_AT - HOUR_MS),
    });
    await db.insert(trackedCases).values({ caseId: written.case.id });
    return { caseId: written.case.id, eventId: written.event.id };
  };

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    ({ id: playerId } = await insertPlayer(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-17] [CL-SUI-10] stores every kind of decision with its effect, whatever its position, in the order recorded', async () => {
    const { caseId, eventId } = await trackedCase();
    const decisions: readonly DecisionInput[] = [
      { kind: 'event_dismissed', effect: 'exit', eventId, decidedAt: BEFORE },
      { kind: 'event_reinstated', effect: 'entry', eventId, decidedAt: AFTER },
      { kind: 'case_excluded', effect: 'exit', eventId: null, decidedAt: toEpochMs(AFTER + 2) },
      { kind: 'case_reinstated', effect: 'entry', eventId: null, decidedAt: toEpochMs(AFTER + 1) },
      { kind: 'context_corrected', effect: 'exit', eventId, decidedAt: AFTER },
      {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        eventId,
        decidedAt: AFTER,
        replacedGameStartAt: TIP_OFF,
      },
      {
        kind: 'player_corrected',
        effect: 'measured_game_change',
        eventId,
        decidedAt: BEFORE,
        replacedGameStartAt: null,
      },
      { kind: 'type_corrected', effect: 'exit', eventId, decidedAt: AFTER },
      { kind: 'dating_mark_lifted', effect: 'entry', eventId, decidedAt: BEFORE },
    ];

    const results = await decideEach(caseId, decisions);

    expect(results).toStrictEqual(decisions.map(() => RECORDED));
    await expect(decisionsOf(db, caseId)).resolves.toStrictEqual(
      decisions.map((decision) => stored(decision)),
    );
  });

  it('[SUI-17] [CL-DET-15] stores a decision before tip-off and one at it, their position derived on read against the game', async () => {
    const { caseId, eventId } = await trackedCase();
    await decideEach(caseId, [
      { kind: 'event_dismissed', effect: 'exit', eventId, decidedAt: toEpochMs(TIP_OFF - 1) },
      { kind: 'event_reinstated', effect: 'entry', eventId, decidedAt: TIP_OFF },
    ]);

    const decisions = await decisionsOf(db, caseId);

    expect(decisions.map((decision) => decision.effect)).toStrictEqual(['exit', 'entry']);
    expect(decisions.map((decision) => isPostTipOffDecision(decision, EXPECTED))).toStrictEqual([
      false,
      true,
    ]);
    expect(decisions.map((decision) => isPostTipOffDecision(decision, NO_GAME))).toStrictEqual([
      false,
      false,
    ]);
  });

  it('[SUI-17] [CL-SUI-19] keeps the start of the game that a measured-game change replaced, so that a change after it stays touched once the case points to a later game', async () => {
    const { caseId, eventId } = await trackedCase();
    await decide(caseId, {
      kind: 'reference_date_corrected',
      effect: 'measured_game_change',
      eventId,
      decidedAt: AFTER,
      replacedGameStartAt: TIP_OFF,
    });

    const changes = await decisionsOf(db, caseId);

    const laterStart = toEpochMs(TIP_OFF + 3 * DAY_MS);
    const laterGame = { measuredGameStartAt: laterStart, expectedGameStartAt: null };
    expect(changes.map((change) => change.replacedGameStartAt)).toStrictEqual([TIP_OFF]);
    expect(changes.map((change) => isPostTipOffDecision(change, laterGame))).toStrictEqual([true]);
  });

  it('[CL-SUI-19] keeps no replaced start for an exit or an entry, even one built from a measured-game change', async () => {
    const { caseId, eventId } = await trackedCase();
    const change = {
      kind: 'reference_date_corrected',
      effect: 'measured_game_change',
      eventId,
      decidedAt: AFTER,
      replacedGameStartAt: TIP_OFF,
    } as const;
    const exit: DecisionInput = { ...change, kind: 'context_corrected', effect: 'exit' };
    const entry: DecisionInput = { ...change, kind: 'dating_mark_lifted', effect: 'entry' };

    const results = await decideEach(caseId, [exit, entry]);

    expect(results).toStrictEqual([RECORDED, RECORDED]);
    const kept = await decisionsOf(db, caseId);
    expect(kept.map((decision) => decision.replacedGameStartAt)).toStrictEqual([null, null]);
  });

  it('[SUI-17] [CL-SUI-10] makes the decision recorded last the present situation of the case, whatever the instants', async () => {
    const { caseId, eventId } = await trackedCase();
    await decideEach(caseId, [
      { kind: 'event_dismissed', effect: 'exit', eventId, decidedAt: toEpochMs(AFTER + HOUR_MS) },
      { kind: 'event_reinstated', effect: 'entry', eventId, decidedAt: AFTER },
    ]);

    const decisions: readonly TrackedCaseDecision[] = await decisionsOf(db, caseId);

    const standing = decisionStanding({ ...EXPECTED, decisions, allEventsDismissedAt: null });
    expect(standing).toBe('entry');
  });

  it('[SUI-17] records a decision naming a historical event of its case, which stays, the case still touched, once that event is deleted', async () => {
    const { caseId } = await trackedCase();
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    const historical = await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
      overrides: { caseId },
    });
    await decide(caseId, {
      kind: 'context_corrected',
      effect: 'exit',
      eventId: historical.id,
      decidedAt: AFTER,
    });
    await expect(decisionsOf(db, caseId)).resolves.toMatchObject([{ eventId: historical.id }]);

    await db.delete(events).where(eq(events.id, historical.id));

    const kept = await decisionsOf(db, caseId);
    expect(kept).toStrictEqual([
      {
        kind: 'context_corrected',
        effect: 'exit',
        eventId: null,
        decidedAt: AFTER,
        replacedGameStartAt: null,
      },
    ]);
    expect(kept.map((decision) => isPostTipOffDecision(decision, EXPECTED))).toStrictEqual([true]);
  });

  it('[CL-SUI-14] refuses a dismissal and a player, type or date correction of a calendar-derived case, and takes its other decisions and the dismissal of a detected case', async () => {
    const season = await insertLeagueSeason(db, '2026-27');
    const [derivedGameId = 0] = season.values();
    const calendar = await insertCalendarCase(db, {
      playerId,
      derivedGameId,
      createdAt: CREATED_AT,
    });
    const caseId = calendar.case.id;
    const eventId = calendar.event.id;
    await db.insert(trackedCases).values({ caseId });
    const refused: readonly DecisionInput[] = [
      { kind: 'event_dismissed', effect: 'exit', eventId, decidedAt: AFTER },
      { kind: 'player_corrected', effect: 'exit', eventId, decidedAt: AFTER },
      { kind: 'type_corrected', effect: 'exit', eventId, decidedAt: AFTER },
      {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        eventId,
        decidedAt: AFTER,
        replacedGameStartAt: null,
      },
    ];
    const accepted: readonly DecisionInput[] = [
      { kind: 'context_corrected', effect: 'exit', eventId, decidedAt: AFTER },
      { kind: 'case_excluded', effect: 'exit', eventId: null, decidedAt: AFTER },
    ];

    const detected = await trackedCase();
    const dismissal: DecisionInput = {
      kind: 'event_dismissed',
      effect: 'exit',
      eventId: detected.eventId,
      decidedAt: AFTER,
    };

    const refusals = await decideEach(caseId, refused);
    const records = await decideEach(caseId, accepted);
    const detectedRecord = await decide(detected.caseId, dismissal);

    const calendarRefusal = { ok: false, error: { kind: 'calendar_derived_case' } };
    expect(refusals).toStrictEqual(refused.map(() => calendarRefusal));
    expect([...records, detectedRecord]).toStrictEqual(
      [...accepted, dismissal].map(() => RECORDED),
    );
    await expect(decisionsOf(db, caseId)).resolves.toStrictEqual(
      accepted.map((decision) => stored(decision)),
    );
  });

  it('[SUI-17] refuses a case without a tracked case, a historical one', async () => {
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId,
      createdAt: CREATED_AT,
      publishedAt: CREATED_AT,
      overrides: { origin: 'historical' },
    });

    await expect(
      decide(written.case.id, {
        kind: 'case_excluded',
        effect: 'exit',
        eventId: null,
        decidedAt: AFTER,
      }),
    ).resolves.toStrictEqual({ ok: false, error: { kind: 'not_tracked' } });
    await expect(db.select().from(trackedCaseDecisions)).resolves.toStrictEqual([]);
  });

  it('[SUI-17] records the same decision twice once, and one that differs in kind, effect, event, instant or case', async () => {
    const first = await trackedCase();
    const second = await trackedCase();
    const other = await insertDetectedEvent(db, {
      playerId,
      overrides: { caseId: first.caseId },
    });
    const dismissal = {
      kind: 'event_dismissed',
      effect: 'exit',
      eventId: first.eventId,
      decidedAt: AFTER,
    } as const;
    const decisions: readonly DecisionInput[] = [
      dismissal,
      { ...dismissal, kind: 'context_corrected' },
      { ...dismissal, effect: 'entry' },
      { ...dismissal, eventId: other.id },
      { ...dismissal, decidedAt: toEpochMs(AFTER + 1) },
      { kind: 'case_excluded', effect: 'exit', eventId: null, decidedAt: AFTER },
    ];

    const results = await decideEach(first.caseId, [...decisions, ...decisions]);
    await decide(second.caseId, dismissal);

    expect(results).toStrictEqual([...decisions, ...decisions].map(() => RECORDED));
    await expect(decisionsOf(db, first.caseId)).resolves.toStrictEqual(
      decisions.map((decision) => stored(decision)),
    );
    await expect(decisionsOf(db, second.caseId)).resolves.toStrictEqual([stored(dismissal)]);
  });

  it('[SUI-17] writes no decision when the caller rolls its transaction back', async () => {
    const { caseId } = await trackedCase();
    const exclusion = {
      kind: 'case_excluded',
      effect: 'exit',
      eventId: null,
      decidedAt: AFTER,
    } as const;

    const rolledBack = db.transaction(async (tx) => {
      await recordDecision(tx, caseId, exclusion);
      tx.rollback();
    });

    await expect(rolledBack).rejects.toThrow(TransactionRollbackError);
    await expect(decisionsOf(db, caseId)).resolves.toStrictEqual([]);
  });

  it('[CL-SUI-04] records no decision when a calculation parameter changes', async () => {
    const { caseId } = await trackedCase();

    await db.transaction(async (tx) =>
      setParam(tx, { key: 'sensitivity.minValidCases', value: 7, expectedVersion: 0 }),
    );

    await expect(decisionsOf(db, caseId)).resolves.toStrictEqual([]);
  });
});
