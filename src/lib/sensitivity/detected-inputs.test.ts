import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  caseHistoryEntries,
  caseManualDecisions,
  cases,
  createTestDatabase,
  events,
  forecastVersions,
  games,
  sensitivityProfiles,
  tallyExits,
  trackedCases,
} from '@/lib/db';
import { setDetectedStatus } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventMark,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { createCaseOfDetectedEvent } from './detected-case';
import { processRecalculationJobs } from './full-recalculation';
import { buildPlayerInput } from './inputs';
import { requestRecalculation } from './recalculate';
import { buildTrendInput } from './trend-inputs';

import type { RecalculationCause, RecalculationScope } from './recalculate';
import type { RegroupingReactions } from './types';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The jobs read the source's first season through the shared fake of the statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season of the games: the clock of every test.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A budget an hour past the clock, so that one call drains a job.
const LATER = toEpochMs(T + 3_600_000);
const HOUR_MS = 3_600_000;
const SEASON = '2024-25';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const CONTRACT = 'contract-signing';
const TRADE_RUMOR = 'trade-rumor';
// 23:00 in New York on Saturday 2 November 2024, already 3 November in UTC.
const LATE_EVENING = toEpochMs(Date.UTC(2024, 10, 3, 3, 0));
const LATE_EVENING_DAY = '2024-11-02';
// The next morning, when the owner dismisses an event.
const NEXT_MORNING = toEpochMs(Date.UTC(2024, 10, 3, 14, 0));
// 07:00 in New York on 3 November, when the detection records the late evening's events (DET-30).
const RECORDED = { createdAt: new Date(Date.UTC(2024, 10, 3, 12, 0)) } as const;
const OF_RUMOR = { eventTypeId: TRADE_RUMOR, sheetEventTypeId: TRADE_RUMOR } as const;
const OF_CONTRACT = { eventTypeId: CONTRACT, sheetEventTypeId: CONTRACT } as const;
// A withdrawn type, whose cases mark no co-occurrence (CL-SEN-29).
const WITHDRAWN = { status: 'withdrawn', withdrawalReasonKind: 'split_into' } as const;

/** A change of an event's status or mark, without the version that `changeAt` reads. */
type Change =
  | Readonly<{ kind: 'dismiss'; dismissal: Readonly<{ reason: 'not_an_event' }> }>
  | Readonly<{ kind: 'reinstate' }>
  | Readonly<{ kind: 'lift_mark'; mark: 'dating_to_verify' }>;

/** The columns of an event to write otherwise. */
type Columns = Partial<typeof events.$inferInsert>;

/** The event that the owner changes, and the instant of the change. */
type Moment = Readonly<{ eventId: number; at: number }>;

const DISMISS: Change = { kind: 'dismiss', dismissal: { reason: 'not_an_event' } };
const REINSTATE: Change = { kind: 'reinstate' };
const LIFT_DATING_MARK: Change = { kind: 'lift_mark', mark: 'dating_to_verify' };

/** A database of the test's own at the clock T: the media storm, the season and p01 with his lines. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  await insertPlayer(db);
  await insertBoxScores(db, { playerId: P01, source: 'p01', season: SEASON });
  return db;
}

/** His games of the season, each with its scheduled start, in order. */
async function gamesOf(db: Database) {
  const rows = await db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, P01), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
  return rows.map(({ id, tipOff }) => ({ id, tipOff: tipOff.getTime() }));
}

/** Writes a detected media storm of p01, recorded and dated at `at`; `overrides` replaces any column. */
async function detected(db: Database, at: number, overrides: Columns = {}) {
  const { playerId = P01, ...columns } = overrides;
  const dated = { referenceAt: new Date(at), createdAt: new Date(at) };
  return insertDetectedEvent(db, { playerId, overrides: { ...dated, ...columns } });
}

/** Writes a detected media storm of p01 at `at` with its own case, as the routing does, and gives the case's id. */
async function routed(db: Database, at: number, overrides: Columns = {}) {
  const event = await detected(db, at, overrides);
  const caseId = await db.transaction(async (tx) => createCaseOfDetectedEvent(tx, event.id));
  return { eventId: event.id, caseId };
}

/** The owner's change of the event's status or mark at the instant `at`, on the version stored. */
async function changeAt(db: Database, { eventId, at }: Moment, change: Change) {
  const restore = installFakeClock(fixedClock(toEpochMs(at)));
  try {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    const expectedVersion = row?.rowVersion ?? 0;
    const saved = await db.transaction(async (tx) =>
      setDetectedStatus(tx, eventId, { ...change, expectedVersion }),
    );
    if (!saved.ok) {
      throw new Error(`The change of event ${String(eventId)} was refused`);
    }
  } finally {
    restore();
  }
}

/** Records a job of p01's media storms with `cause` and runs every job (CL-SEN-16). */
async function recalculate<E = never>(
  db: Database,
  cause: RecalculationCause,
  reactions: readonly RegroupingReactions<E>[] = [],
) {
  const scope: RecalculationScope = {
    kind: 'event_or_case_change',
    playerIds: [P01],
    eventTypeIds: [MEDIA_STORM],
  };
  await db.transaction(async (tx) => requestRecalculation(tx, scope, cause));
  return processRecalculationJobs({ db, budget: { endsAt: LATER } }, reactions);
}

/** The columns of a case that its recalculation computes and the tracking reads. */
async function caseOf(db: Database, caseId: number) {
  const { origin, status, statusReason, measuredGameId, normalizedGap } = cases;
  const computed = { origin, status, statusReason, measuredGameId, normalizedGap };
  const { referenceInstantAt, createdAt } = cases;
  const rows = await db
    .select({ ...computed, referenceInstantAt, createdAt })
    .from(cases)
    .where(eq(cases.id, caseId));
  return rows.map((row) => ({
    ...row,
    referenceInstantAt: row.referenceInstantAt?.getTime(),
    createdAt: row.createdAt.getTime(),
  }));
}

/** The history entries of the case, in their order. */
async function historyOf(db: Database, caseId: number) {
  const { status, statusReason, measuredGameId, cause } = caseHistoryEntries;
  return db
    .select({ status, statusReason, measuredGameId, cause })
    .from(caseHistoryEntries)
    .where(eq(caseHistoryEntries.caseId, caseId))
    .orderBy(asc(caseHistoryEntries.id));
}

/** What p01's profile of the media storm over all cases counts. */
async function profileOf(db: Database) {
  const { playerId, eventTypeId, view, caseCount, awaitingCount } = sensitivityProfiles;
  const { validCount, trackedValidCount, exitCounts } = sensitivityProfiles;
  return db
    .select({ caseCount, awaitingCount, validCount, trackedValidCount, exitCounts })
    .from(sensitivityProfiles)
    .where(and(eq(playerId, P01), eq(eventTypeId, MEDIA_STORM), eq(view, 'all_cases')));
}

/** What a profile counts, nothing but `counted`. */
const counts = (counted: Partial<Awaited<ReturnType<typeof profileOf>>[number]>) => ({
  caseCount: 0,
  awaitingCount: 0,
  validCount: 0,
  trackedValidCount: 0,
  exitCounts: {},
  ...counted,
});
// One valid tracked case, and the exit of one dismissed event (SEN-33).
const VALID = { caseCount: 1, validCount: 1, trackedValidCount: 1 } as const;
const DISMISSED = { dismissed: 1 } as const;

/** The case each event belongs to, and its status, in the order of the events. */
async function linksOf(db: Database, eventIds: readonly number[]) {
  const rows = await db
    .select({ id: events.id, caseId: events.caseId, detectedStatus: events.detectedStatus })
    .from(events)
    .orderBy(asc(events.id));
  return rows.filter(({ id }) => eventIds.includes(id));
}

/** The owner's exclusion of the case `caseId` on the game `measuredGameId`, decided at `at` (SEN-17). */
const exclusionOn = (caseId: number, measuredGameId: number | undefined, at: number) =>
  ({
    caseId,
    kind: 'exclude',
    exclusionReason: 'opponent_strength',
    previousStatus: 'measured',
    measuredGameId: measuredGameId ?? 0,
    decidedAt: new Date(at),
  }) as const;

/** The key of a case of the media storm that holds `eventId` alone, before its walk reaches a game. */
const keyOf = (eventId: number) =>
  ({ eventTypeId: MEDIA_STORM, measuredGameId: null, eventIds: [eventId] }) as const;

describe('the detected events of a player’s input', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-45] [SEN-48] [CL-SEN-02] [CL-SEN-04] [CL-DET-15] gives each detected event with the reference instant it records, its dating mark while set, the instant of its dismissal and its context indications', async () => {
    const db = await database();
    await insertEventType(db, { id: CONTRACT, name: 'Contract signing', knownInAdvance: true });
    const context = {
      injuryReturn: 'yes',
      injuryReturnOrigin: 'classification',
      gameStakes: 'high',
      gameStakesOrigin: 'classification',
    } as const;
    // Each event is recorded the next US Eastern day, after the reference instant it records.
    const recorded = async (overrides: Columns = {}) =>
      detected(db, LATE_EVENING, { ...RECORDED, ...overrides });
    const marked = await recorded(context);
    await insertEventMark(db, { playerEventId: marked.id });
    const lifted = await recorded();
    const liftedMark = { status: 'lifted', resolvedAt: new Date(NEXT_MORNING) } as const;
    await insertEventMark(db, { playerEventId: lifted.id, overrides: liftedMark });
    const otherMark = await recorded();
    const toReview = { mark: 'description_to_review' } as const;
    await insertEventMark(db, { playerEventId: otherMark.id, overrides: toReview });
    const dismissed = await recorded();
    await changeAt(db, { eventId: dismissed.id, at: NEXT_MORNING }, DISMISS);
    const reinstated = await recorded();
    await changeAt(db, { eventId: reinstated.id, at: NEXT_MORNING }, DISMISS);
    await changeAt(db, { eventId: reinstated.id, at: T }, REINSTATE);
    // A contract signing that keeps the media storm's sheet, as a merge may leave it (CL-TAX-08).
    const contract = await recorded({ eventTypeId: CONTRACT });

    const built = await buildPlayerInput(db, { playerId: P01, firstCoveredSeason: SEASON });

    const attachmentEvent = {
      kind: 'reference_instant',
      referenceInstantAt: LATE_EVENING,
      referenceInstantOrigin: 'known_instant',
      sources: null,
    };
    const stateEvent = { origin: 'detected', referenceDayOn: LATE_EVENING_DAY, dismissedAt: null };
    const base = {
      eventTypeId: MEDIA_STORM,
      attachmentEvent,
      stateEvent,
      isDatingToVerify: false,
      contextIndications: { injuryReturn: 'unknown', gameStakes: 'unknown' },
      researchConfidence: null,
    };
    expect(built.ok ? built.value.input.events : []).toStrictEqual([
      {
        ...base,
        eventId: marked.id,
        isDatingToVerify: true,
        contextIndications: { injuryReturn: 'yes', gameStakes: 'high' },
      },
      { ...base, eventId: lifted.id },
      { ...base, eventId: otherMark.id },
      { ...base, eventId: dismissed.id, stateEvent: { ...stateEvent, dismissedAt: NEXT_MORNING } },
      { ...base, eventId: reinstated.id },
      {
        ...base,
        eventId: contract.id,
        eventTypeId: CONTRACT,
        attachmentEvent: { kind: 'known_in_advance', eventOn: LATE_EVENING_DAY, sources: null },
      },
    ]);
  });

  it('[SUI-01] [SEN-17] [CL-VUE-13] gives a detected event its own case with that case’s manual decisions, and a new case of origin tracked', async () => {
    const db = await database();
    const [game] = await gamesOf(db);
    const withCase = await routed(db, LATE_EVENING);
    const decided = await db
      .insert(caseManualDecisions)
      .values(exclusionOn(withCase.caseId, game?.id, NEXT_MORNING))
      .returning({ id: caseManualDecisions.id });
    const without = await detected(db, LATE_EVENING);

    const built = await buildPlayerInput(db, { playerId: P01, firstCoveredSeason: SEASON });

    const storedCaseOf = built.ok ? built.value.input.storedCaseOf : null;
    const kept = storedCaseOf?.(keyOf(withCase.eventId));
    expect({ ...kept, decisions: kept?.decisions.map(({ id }) => ({ id })) }).toStrictEqual({
      origin: 'tracked',
      decisions: decided,
    });
    expect(storedCaseOf?.(keyOf(without.id))).toStrictEqual({ origin: 'tracked', decisions: [] });
  });
});

describe('the dismissed events of a type’s trend', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-33] [SEN-48] [DET-44] gives one dismissed exit per dismissed event of the type, every player’s and whatever its case, after the stored exits', async () => {
    const db = await database();
    await insertPlayer(db, { source: 'p02' });
    await insertEventType(db, { id: TRADE_RUMOR, name: 'Trade rumor' });
    await db
      .insert(tallyExits)
      .values({ playerId: P01, eventTypeId: MEDIA_STORM, exitReason: 'merged' });
    const ofP01 = await routed(db, LATE_EVENING);
    const ofP02 = await detected(db, LATE_EVENING, { playerId: P02 });
    const reinstated = await detected(db, LATE_EVENING);
    // A trade rumor that keeps the media storm's sheet, as a merge may leave it (CL-TAX-08).
    const rumor = await detected(db, LATE_EVENING, { eventTypeId: TRADE_RUMOR });
    await detected(db, LATE_EVENING);
    for (const eventId of [ofP01.eventId, ofP02.id, reinstated.id, rumor.id]) {
      await changeAt(db, { eventId, at: NEXT_MORNING }, DISMISS);
    }
    await changeAt(db, { eventId: reinstated.id, at: T }, REINSTATE);

    const storms = await buildTrendInput(db, MEDIA_STORM);
    const rumors = await buildTrendInput(db, TRADE_RUMOR);

    expect(storms.ok ? storms.value.input.exitReasons : []).toStrictEqual([
      'merged',
      'dismissed',
      'dismissed',
    ]);
    expect(rumors.ok ? rumors.value.input.exitReasons : []).toStrictEqual(['dismissed']);
  });

  it('[SEN-06] [CL-SEN-29] [DET-44] makes a case co-occur with a case of another validated type on its game only when that case keeps an event not dismissed', async () => {
    const db = await database();
    await insertEventType(db, { id: TRADE_RUMOR, name: 'Trade rumor' });
    await insertEventType(db, { id: CONTRACT, name: 'Contract signing', ...WITHDRAWN });
    const [first, second] = await gamesOf(db);
    const onGame = async (eventTypeId: string, measuredGameId = 0) => {
      const values = { eventTypeId, measuredGameId, statusReason: 'baseline_building' } as const;
      const written = await insertAwaitingCase(db, { playerId: P01, overrides: values });
      return written.id;
    };
    const stormOnFirst = await onGame(MEDIA_STORM, first?.id);
    await detected(db, LATE_EVENING, { caseId: stormOnFirst });
    const stormOnSecond = await onGame(MEDIA_STORM, second?.id);
    await detected(db, LATE_EVENING, { caseId: stormOnSecond });
    // On the first game, a rumor whose one event is dismissed; on the second, one that keeps one.
    const rumorOnFirst = await onGame(TRADE_RUMOR, first?.id);
    const alone = await detected(db, LATE_EVENING, { ...OF_RUMOR, caseId: rumorOnFirst });
    const rumorOnSecond = await onGame(TRADE_RUMOR, second?.id);
    const beside = await detected(db, LATE_EVENING, { ...OF_RUMOR, caseId: rumorOnSecond });
    await detected(db, LATE_EVENING, { ...OF_RUMOR, caseId: rumorOnSecond });
    // On the first game also, a case of a withdrawn type that keeps its event not dismissed.
    await detected(db, LATE_EVENING, { ...OF_CONTRACT, caseId: await onGame(CONTRACT, first?.id) });
    await changeAt(db, { eventId: alone.id, at: NEXT_MORNING }, DISMISS);
    await changeAt(db, { eventId: beside.id, at: NEXT_MORNING }, DISMISS);

    const built = await buildTrendInput(db, MEDIA_STORM);

    const coOccurrence = (built.ok ? built.value.input.cases : []).map((each) => [
      each.caseId,
      each.isCoOccurring,
    ]);
    expect(coOccurrence).toStrictEqual([
      [stormOnFirst, false],
      [stormOnSecond, true],
    ]);
  });
});

describe('a detected case through the recalculation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-45] [CL-SEN-05] [CL-SEN-12] [CL-SEN-17] keeps a case pending with "dating to verify" and out of the profile while its mark is set, then attaches it from its reference date, and again from an earlier one, where the exclusion made on the later game no longer applies', async () => {
    const db = await database();
    const [, earlier, later] = await gamesOf(db);
    const [earlierId, laterId] = [earlier?.id, later?.id];
    const beforeLater = (later?.tipOff ?? 0) - 2 * HOUR_MS;
    const { eventId, caseId } = await routed(db, beforeLater);
    await insertEventMark(db, { playerEventId: eventId });

    await recalculate(db, 'new_cases');
    const marked = { rows: await caseOf(db, caseId), profiles: await profileOf(db) };
    await changeAt(db, { eventId, at: T }, LIFT_DATING_MARK);
    await recalculate(db, 'event_corrected_or_removed');
    const lifted = await caseOf(db, caseId);
    await db.insert(caseManualDecisions).values(exclusionOn(caseId, laterId, T));
    await recalculate(db, 'manual_decision');
    // The owner gives an earlier source (DET-48): its instant becomes the reference date.
    const beforeEarlier = (earlier?.tipOff ?? 0) - 2 * HOUR_MS;
    await db
      .update(events)
      .set({ referenceAt: new Date(beforeEarlier) })
      .where(eq(events.id, eventId));
    await recalculate(db, 'event_corrected_or_removed');

    const pending = { status: 'awaiting_game', statusReason: 'dating_to_verify' };
    expect(marked.rows).toMatchObject([{ ...pending, measuredGameId: null }]);
    expect(marked.profiles).toStrictEqual([counts({ caseCount: 1, awaitingCount: 1 })]);
    expect(lifted).toMatchObject([
      { status: 'measured', measuredGameId: laterId, referenceInstantAt: beforeLater },
    ]);
    await expect(caseOf(db, caseId)).resolves.toMatchObject([
      { status: 'measured', measuredGameId: earlierId, referenceInstantAt: beforeEarlier },
    ]);
    const [corrected, decided] = ['event_corrected_or_removed', 'manual_decision'];
    await expect(historyOf(db, caseId)).resolves.toStrictEqual([
      { ...pending, measuredGameId: null, cause: 'new_cases' },
      { status: 'measured', statusReason: null, measuredGameId: laterId, cause: corrected },
      { status: 'excluded', statusReason: null, measuredGameId: laterId, cause: decided },
      { status: 'measured', statusReason: null, measuredGameId: earlierId, cause: corrected },
    ]);
  });

  it('[DET-37] [SUI-01] [CL-VUE-03] attaches the case of a new detected event to its game, which joins the case that already stands on that game', async () => {
    const db = await database();
    const [, game] = await gamesOf(db);
    const tipOff = game?.tipOff ?? 0;
    const first = await routed(db, tipOff - 3 * HOUR_MS);
    await recalculate(db, 'new_cases');
    const second = await routed(db, tipOff - HOUR_MS);
    const seen: unknown[] = [];
    const spy: RegroupingReactions = async (tx, regrouping) => {
      const [held] = await tx.select().from(events).where(eq(events.id, second.eventId));
      seen.push({ ...regrouping, heldBy: held?.caseId });
      return ok(undefined);
    };

    await expect(recalculate(db, 'new_cases', [spy])).resolves.toStrictEqual(ok({ kind: 'done' }));

    expect(seen).toStrictEqual([
      {
        emptiedCaseId: second.caseId,
        emptiedEventIds: [second.eventId],
        survivingCaseId: first.caseId,
        heldBy: first.caseId,
      },
    ]);
    await expect(caseOf(db, second.caseId)).resolves.toStrictEqual([]);
    await expect(caseOf(db, first.caseId)).resolves.toMatchObject([
      { origin: 'tracked', status: 'measured', measuredGameId: game?.id },
    ]);
    await expect(linksOf(db, [first.eventId, second.eventId])).resolves.toMatchObject([
      { caseId: first.caseId },
      { caseId: first.caseId },
    ]);
  });

  it('[SEN-48] [CL-SEN-05] [CL-SEN-28] [CL-SEN-17] evaluates a case from its events not dismissed, with the earliest of their instants and their context, and writes the change with the cause event_dismissed', async () => {
    const db = await database();
    const [game] = await gamesOf(db);
    const tipOff = game?.tipOff ?? 0;
    const injured = { injuryReturn: 'yes', injuryReturnOrigin: 'classification' } as const;
    const first = await routed(db, tipOff - 3 * HOUR_MS, injured);
    const second = await routed(db, tipOff - HOUR_MS);
    await recalculate(db, 'new_cases');
    const excluded = await caseOf(db, first.caseId);

    await changeAt(db, { eventId: first.eventId, at: T }, DISMISS);
    await recalculate(db, 'event_dismissed');

    expect(excluded).toMatchObject([
      { status: 'excluded', measuredGameId: game?.id, referenceInstantAt: tipOff - 3 * HOUR_MS },
    ]);
    await expect(caseOf(db, first.caseId)).resolves.toMatchObject([
      { status: 'measured', measuredGameId: game?.id, referenceInstantAt: tipOff - HOUR_MS },
    ]);
    await expect(historyOf(db, first.caseId)).resolves.toMatchObject([
      { status: 'excluded', cause: 'new_cases' },
      { status: 'measured', cause: 'event_dismissed' },
    ]);
    await expect(linksOf(db, [first.eventId, second.eventId])).resolves.toStrictEqual([
      { id: first.eventId, caseId: first.caseId, detectedStatus: 'dismissed' },
      { id: second.eventId, caseId: first.caseId, detectedStatus: 'detected' },
    ]);
    await expect(profileOf(db)).resolves.toStrictEqual([
      counts({ ...VALID, exitCounts: DISMISSED }),
    ]);
  });

  it('[SEN-48] [CL-SEN-05] [CL-DET-15] [CL-SEN-17] keeps the state of a case whose one event was dismissed before its expected game, outside the profile, until a reinstatement evaluates it again', async () => {
    const db = await database();
    const [game] = await gamesOf(db);
    const tipOff = game?.tipOff ?? 0;
    const { eventId, caseId } = await routed(db, tipOff - 2 * HOUR_MS);
    const created = await caseOf(db, caseId);
    await changeAt(db, { eventId, at: tipOff - HOUR_MS }, DISMISS);

    await recalculate(db, 'event_dismissed');
    const kept = {
      rows: await caseOf(db, caseId),
      history: await historyOf(db, caseId),
      profiles: await profileOf(db),
      links: await linksOf(db, [eventId]),
    };
    await changeAt(db, { eventId, at: T }, REINSTATE);
    await recalculate(db, 'event_reinstated');

    expect(created).toMatchObject([
      { status: 'awaiting_game', statusReason: 'game_not_played_yet' },
    ]);
    expect(kept).toStrictEqual({
      rows: created,
      history: [],
      profiles: [counts({ exitCounts: DISMISSED })],
      links: [{ id: eventId, caseId, detectedStatus: 'dismissed' }],
    });
    await expect(caseOf(db, caseId)).resolves.toMatchObject([
      { status: 'measured', measuredGameId: game?.id },
    ]);
    await expect(historyOf(db, caseId)).resolves.toMatchObject([
      { status: 'measured', measuredGameId: game?.id, cause: 'event_reinstated' },
    ]);
    await expect(profileOf(db)).resolves.toStrictEqual([counts(VALID)]);
  });

  it('[CL-DET-15] [SEN-48] [SUI-01] measures a detected tracked case as any case, then apart from the profile once its one event is dismissed after the game’s start, every link that the tracking reads kept', async () => {
    const db = await database();
    const [, game] = await gamesOf(db);
    const tipOff = game?.tipOff ?? 0;
    const at = {
      createdAt: new Date(tipOff - 4 * HOUR_MS),
      referenceInstantAt: new Date(tipOff - 2 * HOUR_MS),
    };
    const tracked = await insertDetectedTrackedCase(db, { playerId: P01, overrides: at });
    const forecast = await insertForecastVersion(db, { trackedCaseId: tracked.id });
    const [event] = await db.select().from(events).where(eq(events.caseId, tracked.caseId));
    const eventId = event?.id ?? 0;
    const trackingRows = async () => ({
      trackedCases: await db.select().from(trackedCases),
      forecasts: await db.select().from(forecastVersions),
      links: await linksOf(db, [eventId]),
    });

    await recalculate(db, 'new_cases');
    const counted = { rows: await caseOf(db, tracked.caseId), profiles: await profileOf(db) };
    await changeAt(db, { eventId, at: T }, DISMISS);
    await recalculate(db, 'event_dismissed');

    const measured = {
      origin: 'tracked',
      status: 'measured',
      statusReason: null,
      measuredGameId: game?.id,
      referenceInstantAt: tipOff - 2 * HOUR_MS,
      createdAt: tipOff - 4 * HOUR_MS,
    };
    expect(counted.rows).toMatchObject([measured]);
    expect(counted.profiles).toStrictEqual([counts(VALID)]);
    await expect(caseOf(db, tracked.caseId)).resolves.toStrictEqual(counted.rows);
    await expect(profileOf(db)).resolves.toStrictEqual([counts({ exitCounts: DISMISSED })]);
    await expect(trackingRows()).resolves.toStrictEqual({
      trackedCases: [tracked],
      forecasts: [forecast],
      links: [{ id: eventId, caseId: tracked.caseId, detectedStatus: 'dismissed' }],
    });
  });
});
