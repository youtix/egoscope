import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventTypes,
  playerIndicators,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ValidationState } from './schema';
import type { Database } from '@/lib/db';
import type { RunRequest } from '@/lib/scheduler';
import type { LeaguePlayer, PlayerRow } from '@/lib/testing';

// The session check, the database behind `getDb()`, the refresh of the screen and the runs
// asked after a commit: the same functions in every copy of the modules a test loads afresh.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDb: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn<(db: unknown, registry: unknown, task: string) => Promise<RunRequest>>(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, proposedSupplements: vi.fn(original.proposedSupplements) };
});
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: harness.requestRun,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// 10:00 UTC on 11 November 2026, the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10));
const ONE_HOUR_MS = 3_600_000;
const PROPOSAL = 'contract-dispute';
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' },
} as const;
const IDLE: ValidationState = { status: 'idle' };
const SUCCEEDED = { status: 'succeeded' };
const RESEARCH_POINTS = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
] as const;
const SCHEDULE_POINTS = RESEARCH_POINTS.map((point) =>
  point === 'dating_press' ? 'dating_schedule' : point,
);
const NO_REAL_PERSON = 'Confirm this point before you go on: The example names no real person.';
const SCHEDULE_DATING =
  'Confirm this point before you go on: The dating rule gives a single reference date, established by the schedule.';
// The sheet of the proposal as `insertEventType` writes it, which the notice shows.
const STORED_SHEET = {
  name: 'Contract dispute',
  definition: 'Wide coverage of one player by the press in a short time.',
  inclusionCriteria: 'Three outlets or more write about the player within two days.',
  exclusionCriteria: 'The routine coverage of a game.',
  datingRule: 'The day of the first article.',
  knownInAdvance: false,
  genericExample: 'A player leads every sports page for two days.',
  documentationDifficulty: 'medium',
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: null,
  coverageThresholdDays: null,
};
const NOT_VALIDATED_NOW = 'The type could not be validated right now: try again in a few minutes.';
// A player identifier that no followed player carries.
const GONE_PLAYER = '6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f';
const GONE = 'This type no longer exists: open the types list to find those left.';

/** A form of the checklist with the boxes of `points` checked. */
function checked(points: readonly string[]): FormData {
  const formData = new FormData();
  for (const point of points) {
    formData.set(`confirmed-${point}`, 'on');
  }
  return formData;
}

/** The actions, loaded afresh over a fresh fake of the runtime cache that the wakes write. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_type_validate_screen');
  const actions = await import('./actions');
  const backtests = await import('@/lib/backtests');
  return { ...actions, proposedSupplements: vi.mocked(backtests.proposedSupplements) };
}

describe('the actions of the validation screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  // What the action did, in order, from the first transaction it opened: its commits and its
  // run requests. The arrangement of a test, whose factories commit too, comes before.
  let steps: string[];

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    steps = [];
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (...args) => {
      const result = await transaction(...args);
      if (harness.requireSession.mock.calls.length > 0) {
        steps.push('committed');
      }
      return result;
    });
    harness.getDb.mockReset().mockResolvedValue({ ok: true, db });
    harness.requireSession.mockReset().mockResolvedValue(SESSION);
    harness.refresh.mockReset();
    harness.requestRun.mockReset().mockImplementation(async () => {
      steps.push('run requested');
      await Promise.resolve();
      return { ok: true, deferred: false };
    });
    await insertEventType(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A profiled player: his request of the media storm imported (BKT-05). */
  async function profiled(source: LeaguePlayer): Promise<PlayerRow> {
    const player = await insertPlayer(db, { source });
    const request = await insertRequest(db, { playerId: player.id });
    await insertImport(db, { request });
    return player;
  }

  /** A profiled player who also has a supplement to do, created at the instant `createdAt`. */
  async function requesting(source: LeaguePlayer, createdAt: number): Promise<void> {
    const { id: playerId } = await profiled(source);
    const overrides = { kind: 'supplement', createdAt: new Date(createdAt) } as const;
    await insertRequest(db, { playerId, overrides });
  }

  /** The proposal of a research type, its sheet complete, with `overrides`. */
  async function proposal(overrides: Parameters<typeof insertEventType>[1] = {}) {
    return insertEventType(db, {
      id: PROPOSAL,
      name: 'Contract dispute',
      status: 'proposed',
      ...overrides,
    });
  }

  async function typeRow(id = PROPOSAL) {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, id));
    return row;
  }

  /** The count of supplementary requests recorded on version 1 of the type. */
  async function firstVersionCount(id = PROPOSAL) {
    return db
      .select({ count: typeSheetVersions.supplementaryRequestsProposedCount })
      .from(typeSheetVersions)
      .where(and(eq(typeSheetVersions.eventTypeId, id), eq(typeSheetVersions.versionNumber, 1)));
  }

  /**
   * The tasks whose runs were asked, in order, each of the served database: a failure prints
   * these names, never the calls, whose database and registry would exhaust the heap.
   */
  function runsAsked(): readonly string[] {
    return harness.requestRun.mock.calls.map(([database, , task]) =>
      database === db ? task : `${task} of another database`,
    );
  }

  /** What nothing but a refusal leaves: the proposal unchanged, no run asked, no refresh. */
  async function expectUnchanged(rowVersion = 1) {
    expect(await typeRow()).toMatchObject({
      status: 'proposed',
      rowVersion,
      currentVersionNumber: null,
    });
    expect(await firstVersionCount()).toStrictEqual([]);
    expect(runsAsked()).toStrictEqual([]);
    expect(harness.refresh).not.toHaveBeenCalled();
  }

  /** The requests to do of `player`, by kind. */
  async function requestsToDo(player: PlayerRow) {
    return db
      .select({ kind: backtestRequests.kind })
      .from(backtestRequests)
      .where(and(eq(backtestRequests.playerId, player.id), eq(backtestRequests.status, 'to_do')));
  }

  /** A validated research type, after the three players' imports. */
  async function validatedType() {
    return proposal({ status: 'validated' });
  }

  describe('validateType', () => {
    it('[CA-TAX-11] [TAX-20] [BKT-05] [CL-BKT-25] [CL-BKT-26] [CL-SEN-16] validates a research type once each point is confirmed, records on version 1 one supplement proposed for each of the three profiled players, to create, to update or to wait for, then asks for the recalculation after the commit', async () => {
      const { validateType, proposedSupplements } = await load();
      await profiled('p01');
      // The request to do created before the validation is to update, the one at its instant to wait for.
      await requesting('p02', NOW - ONE_HOUR_MS);
      await requesting('p03', NOW);
      await insertPlayer(db, { source: 'p04' });
      await proposal();

      const state = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect({
        state,
        count: await firstVersionCount(),
        scopes: proposedSupplements.mock.calls.map(([, scope]) => scope),
        runs: runsAsked(),
        steps,
      }).toStrictEqual({
        state: SUCCEEDED,
        count: [{ count: 3 }],
        scopes: [{ eventTypeId: PROPOSAL }],
        runs: ['recalculation'],
        steps: ['committed', 'run requested'],
      });
      const proposed = await proposedSupplements(db, { eventTypeId: PROPOSAL });
      expect(
        proposed
          .map(({ offer }) => offer.action)
          .toSorted((left, right) => left.localeCompare(right, 'en')),
      ).toStrictEqual(['create', 'update', 'wait']);
      expect(await typeRow()).toMatchObject({ status: 'validated', currentVersionNumber: 1 });
      expect(harness.refresh).toHaveBeenCalledOnce();
      expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith(
        '/types/contract-dispute/validate',
      );
    });

    it('[CA-TAX-02] [CL-TAX-20] [CL-SEN-16] validates a calendar-derived type with the schedule form of the dating point, records no supplement, and asks for its derivation, then the recalculation', async () => {
      const { validateType } = await load();
      await profiled('p01');
      await insertCalendarType(db, { status: 'proposed' });

      const state = await validateType(
        { typeId: 'birthday', expectedVersion: 1 },
        IDLE,
        checked(SCHEDULE_POINTS),
      );

      expect(state).toStrictEqual(SUCCEEDED);
      expect(await firstVersionCount('birthday')).toStrictEqual([{ count: 0 }]);
      expect(runsAsked()).toStrictEqual(['calendar-derivation', 'recalculation']);
      expect(steps).toStrictEqual(['committed', 'run requested', 'run requested']);
    });

    it('[CA-TAX-02] [CL-TAX-20] reads the points of the stored type: the press form of the dating point leaves a calendar-derived type unvalidated', async () => {
      const { validateType } = await load();
      await insertCalendarType(db, { status: 'proposed' });

      const state = await validateType(
        { typeId: 'birthday', expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message: undefined,
        errors: { 'confirmed-dating_schedule': SCHEDULE_DATING },
      });
      expect(await typeRow('birthday')).toMatchObject({ status: 'proposed' });
    });

    it('[CA-TAX-02] [TAX-12] refuses a validation until each point is confirmed, on the box of each point left, and writes nothing', async () => {
      const { validateType } = await load();
      await proposal();

      const state = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS.slice(1, -1)),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message: undefined,
        errors: {
          'confirmed-public_fact':
            'Confirm this point before you go on: The type is recognized by a public, observable fact.',
          'confirmed-no_real_person': NO_REAL_PERSON,
        },
      });
      await expectUnchanged();
    });

    it('[CA-TAX-01] [TAX-01] refuses a proposal whose sheet lacks its dating rule and its example, naming each one', async () => {
      const { validateType } = await load();
      await proposal({ datingRule: null, genericExample: null });

      const state = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message:
          'This proposal cannot be validated until its sheet is complete. Missing: Dating rule, Example. Edit the type sheet to complete it.',
        errors: {},
      });
      await expectUnchanged();
    });

    it('[CL-IHM-18] refuses a stale version with the proposal as it now stands, whatever the boxes, and writes nothing', async () => {
      const { validateType } = await load();
      await proposal({ rowVersion: 2, datingRule: null });

      const state = await validateType({ typeId: PROPOSAL, expectedVersion: 1 }, IDLE, checked([]));

      expect(state).toStrictEqual({
        status: 'changed_elsewhere',
        current: { version: 2, sheet: { ...STORED_SHEET, datingRule: null } },
      });
      await expectUnchanged(2);
    });

    it('[TAX-12] [TAX-14] refuses a type that is no longer a proposal, with its status', async () => {
      const { validateType } = await load();
      await proposal({ status: 'rejected', rejectionReason: 'not_clean' });

      const state = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message:
          'This type is no longer a proposal, so it cannot be validated here. Its status: Rejected.',
        errors: {},
      });
      expect(runsAsked()).toStrictEqual([]);
    });

    it('[CL-IHM-19] refuses a type that no longer exists, and a target that names none without asking for the session', async () => {
      const { validateType } = await load();

      const gone = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );
      const unnamed = await validateType(
        { typeId: '', expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );
      const unversioned = await validateType(
        { typeId: PROPOSAL, expectedVersion: 0 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect([gone, unnamed, unversioned]).toStrictEqual(
        [0, 1, 2].map(() => ({ status: 'failed', message: GONE, errors: {} })),
      );
      expect(harness.requireSession).toHaveBeenCalledOnce();
      expect(runsAsked()).toStrictEqual([]);
    });

    it('[TRV-58] sends a device without a session back to the screen, without touching the database', async () => {
      const { validateType } = await load();
      await proposal();
      harness.requireSession.mockResolvedValue({ ok: false, error: { kind: 'log-in' } });

      await expect(
        validateType({ typeId: PROPOSAL, expectedVersion: 1 }, IDLE, checked(RESEARCH_POINTS)),
      ).rejects.toStrictEqual(new Redirected('/types/contract-dispute/validate'));
      expect(harness.getDb).not.toHaveBeenCalled();
      await expectUnchanged();
    });

    it('[TAX-12] answers that the type cannot be validated now when the database does not answer', async () => {
      const { validateType } = await load();
      harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      const state = await validateType(
        { typeId: PROPOSAL, expectedVersion: 1 },
        IDLE,
        checked(RESEARCH_POINTS),
      );

      expect(state).toStrictEqual({ status: 'failed', message: NOT_VALIDATED_NOW, errors: {} });
      expect(runsAsked()).toStrictEqual([]);
    });

    it('[TAX-20] [CL-BKT-25] rolls the validation back when a step after it fails: the type stays a proposal at its version, with no count and no run asked', async () => {
      const { validateType, proposedSupplements } = await load();
      await profiled('p01');
      await proposal();
      proposedSupplements.mockRejectedValueOnce(new Error('The coverage could not be read.'));

      await expect(
        validateType({ typeId: PROPOSAL, expectedVersion: 1 }, IDLE, checked(RESEARCH_POINTS)),
      ).rejects.toThrow('The coverage could not be read.');
      await expectUnchanged();
    });

    it.each<RunRequest>([
      { ok: true, deferred: true },
      { ok: false, error: { kind: 'inactive_task' } },
    ])(
      '[CL-SEN-16] shows the same success whatever the run request answers: %j',
      async (answer) => {
        const { validateType } = await load();
        await proposal();
        harness.requestRun.mockResolvedValue(answer);

        const state = await validateType(
          { typeId: PROPOSAL, expectedVersion: 1 },
          IDLE,
          checked(RESEARCH_POINTS),
        );

        expect(state).toStrictEqual(SUCCEEDED);
        expect(harness.refresh).toHaveBeenCalledOnce();
      },
    );
  });

  describe('acceptTypeSupplement', () => {
    it('[CA-TAX-11] [BKT-05] [CL-BKT-25] creates the supplement to do of the one player whose line the owner accepted, and reads the screen again', async () => {
      const { acceptTypeSupplement } = await load();
      const a = await profiled('p01');
      const b = await profiled('p02');
      await validatedType();

      const state = await acceptTypeSupplement({ typeId: PROPOSAL, playerId: a.id });

      expect(state).toStrictEqual(SUCCEEDED);
      expect([await requestsToDo(a), await requestsToDo(b)]).toStrictEqual([
        [{ kind: 'supplement' }],
        [],
      ]);
      expect(harness.refresh).toHaveBeenCalledOnce();
      expect(runsAsked()).toStrictEqual([]);
      expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith(
        '/types/contract-dispute/validate',
      );
    });

    it('[BKT-05] [CL-BKT-25] refuses a supplement that is not proposed, or names no player, and creates nothing', async () => {
      const { acceptTypeSupplement } = await load();
      const unprofiled = await insertPlayer(db, { source: 'p04' });
      await validatedType();
      const notProposed =
        'This supplement is no longer proposed. Reload the page to see what is proposed now.';

      const states = [
        await acceptTypeSupplement({ typeId: PROPOSAL, playerId: unprofiled.id }),
        await acceptTypeSupplement({ typeId: PROPOSAL, playerId: 'p04' }),
      ];

      expect(states).toStrictEqual([0, 1].map(() => ({ status: 'failed', message: notProposed })));
      expect(await requestsToDo(unprofiled)).toStrictEqual([]);
      expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('[BKT-01] [BKT-05] refuses the supplement of a player withdrawn or no longer followed, as the backtest block of a player says it', async () => {
      const { acceptTypeSupplement } = await load();
      const withdrawn = await insertPlayer(db, {
        source: 'p03',
        overrides: { status: 'withdrawn' },
      });
      await validatedType();

      const states = [
        await acceptTypeSupplement({ typeId: PROPOSAL, playerId: withdrawn.id }),
        await acceptTypeSupplement({ typeId: PROPOSAL, playerId: GONE_PLAYER }),
      ];

      expect(states).toStrictEqual([
        {
          status: 'failed',
          message:
            'This player is withdrawn, so nothing can be requested for him. Reactivate him first.',
        },
        {
          status: 'failed',
          message: 'This player is no longer followed. Open the players list to choose another.',
        },
      ]);
      expect(await requestsToDo(withdrawn)).toStrictEqual([]);
    });

    it('[CL-BKT-10] refuses the supplement of a player whose first NBA game comes after today', async () => {
      const { acceptTypeSupplement } = await load();
      const a = await profiled('p01');
      const games = await insertLeagueSeason(db, '2024-25');
      const [gameId = 0] = games.values();
      await db.insert(playerIndicators).values({
        playerId: a.id,
        indicatorSeason: '2024-25',
        gamesPlayedThisSeason: 0,
        firstNbaGameId: gameId,
        firstNbaGameOn: '2026-11-12',
        computedAt: new Date(NOW),
      });
      await validatedType();

      const state = await acceptTypeSupplement({ typeId: PROPOSAL, playerId: a.id });

      expect(state).toStrictEqual({
        status: 'failed',
        message:
          "The player's first NBA game comes after today, so there is nothing to research yet.",
      });
      expect(await requestsToDo(a)).toStrictEqual([]);
    });

    it('[TRV-58] [BKT-05] sends a device without a session back to the screen, and answers when the database does not', async () => {
      const { acceptTypeSupplement } = await load();
      const a = await profiled('p01');
      harness.requireSession.mockResolvedValueOnce({ ok: false, error: { kind: 'log-in' } });

      await expect(
        acceptTypeSupplement({ typeId: PROPOSAL, playerId: a.id }),
      ).rejects.toStrictEqual(new Redirected('/types/contract-dispute/validate'));
      expect(harness.getDb).not.toHaveBeenCalled();
      harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
      expect(await acceptTypeSupplement({ typeId: PROPOSAL, playerId: a.id })).toStrictEqual({
        status: 'failed',
        message: 'The app could not do this now. Try again, and if it fails again, try later.',
      });
    });
  });
});
