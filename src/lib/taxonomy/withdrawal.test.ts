import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  calendarDerivationRequests,
  cases,
  createTestDatabase,
  events,
  eventTypes,
  eventTypeStatusChanges,
  games,
  journalEntries,
  recalculationJobs,
  typeIllustrationSources,
  typeSheetVersions,
} from '@/lib/db';
import { createCalendarDerived } from '@/lib/events';
import { setParam } from '@/lib/params';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertValidCase,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { doNotReproposeList, validatedSheets } from './queries';
import { checklistFor } from './validate';

import type { ChecklistPoint } from './validate';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const DAY = 86_400_000;
const TYPE = 'contract-dispute';
const SEASON = '2024-25';
// The default of `events.maxDescriptionLength`, and the lower bound that a test sets.
const MAX_LENGTH = 200;
const LOWERED_LENGTH = 80;
const COMMENT = 'No outlet dates it.';
const REASON = 'Too rare to measure.';
const FULL_RECALCULATION = {
  scope: 'full',
  cause: 'taxonomy_changed',
  playerIds: null,
  eventTypeIds: null,
};
const RESEARCH_CHECKLIST: readonly ChecklistPoint[] = checklistFor({ calendarDerivation: null });
const CALENDAR_CHECKLIST: readonly ChecklistPoint[] = checklistFor({
  calendarDerivation: 'birthday',
});

// A type in each state, as the row checks of the table want it.
const ROW_OF = {
  proposed: {},
  rejected: { status: 'rejected', rejectionReason: 'not_datable', rejectionComment: COMMENT },
  validated: { status: 'validated' },
  withdrawn: { status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: REASON },
} as const;
type Status = keyof typeof ROW_OF;
const STATUSES: readonly Status[] = ['proposed', 'rejected', 'validated', 'withdrawn'];
const OPERATIONS = [
  { name: 'withdrawType', from: 'validated', refusal: 'not_validated' },
  { name: 'reactivate', from: 'withdrawn', refusal: 'not_withdrawn' },
] as const;

/** A text of one code point more than `limit`. */
const overLimit = (limit: number) => 'a'.repeat(limit + 1);
/** What a refused act leaves: its answer, and no write. */
const refused = (error: unknown) => ({ answer: { ok: false, error }, untouched: true });

/** The module under test, over a fresh fake of the runtime cache that the wakes write. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_taxonomy_withdrawal');
  return import('./withdrawal');
}

describe('withdrawing and reactivating a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let tested: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(START)));
    tested = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the type `TYPE` in the state `status`, a complete sheet, version 1. */
  const put = async (status: Status) =>
    insertEventType(db, {
      id: TYPE,
      name: 'Contract dispute',
      status: 'proposed',
      ...ROW_OF[status],
    });

  const rowOf = async () => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, TYPE));
    return row;
  };
  const versionsOf = async () =>
    db.select().from(typeSheetVersions).orderBy(asc(typeSheetVersions.id));

  /** What the acts write besides the type and its versions. */
  const effects = async () => ({
    transitions: await db
      .select()
      .from(eventTypeStatusChanges)
      .orderBy(asc(eventTypeStatusChanges.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
    sources: await db.select().from(typeIllustrationSources),
    derivations: await db.select().from(calendarDerivationRequests),
    recalculations: await db.select().from(recalculationJobs).orderBy(asc(recalculationJobs.id)),
  });

  /** Everything that an act may write, for every type. */
  const everything = async () =>
    JSON.stringify([
      await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
      await versionsOf(),
      await effects(),
    ]);

  /** Runs `act` and says what it answered and whether it wrote nothing. */
  const attempt = async (act: () => Promise<unknown>) => {
    const before = await everything();
    const answer = await act();
    return { answer, untouched: (await everything()) === before };
  };

  /** Lowers `events.maxDescriptionLength`, as the owner would. */
  const lowerLimit = async () => {
    const saved = await db.transaction(async (tx) =>
      setParam(tx, {
        key: 'events.maxDescriptionLength',
        value: LOWERED_LENGTH,
        expectedVersion: 0,
      }),
    );
    expect(saved.ok).toBe(true);
  };

  const withdraw = async (reason: string, expectedVersion = 1, typeId = TYPE) =>
    db.transaction(async (tx) => tested.withdrawType(tx, typeId, { reason, expectedVersion }));
  const reactivate = async (
    confirmed: readonly ChecklistPoint[] = RESEARCH_CHECKLIST,
    expectedVersion = 1,
    typeId = TYPE,
  ) => db.transaction(async (tx) => tested.reactivate(tx, typeId, { confirmed, expectedVersion }));

  // Each act with content that it would refuse, at the version it is given.
  const BAD_CONTENT = {
    withdrawType: async (version: number) => withdraw('', version),
    reactivate: async (version: number) => reactivate([], version),
  } as const;

  describe.each(OPERATIONS)('$name', ({ name, from, refusal }) => {
    const act = BAD_CONTENT[name];

    it.each(STATUSES.filter((status) => status !== from))(
      '[TAX-10] refuses a type that is %s, whatever its content and version, with no write',
      async (status) => {
        await put(status);

        expect(await attempt(async () => act(7))).toStrictEqual(refused({ kind: refusal, status }));
      },
    );

    it('[CL-IHM-18] refuses a type that is gone, with no write', async () => {
      expect(await attempt(async () => act(1))).toStrictEqual(
        refused({ kind: 'no_longer_exists' }),
      );
    });

    it('[CL-IHM-18] refuses a stale version with the type as it now stands, judging nothing of the content, with no write', async () => {
      await put(from);
      await db.update(eventTypes).set({ rowVersion: 3 }).where(eq(eventTypes.id, TYPE));
      const current = await rowOf();

      expect(await attempt(async () => act(1))).toStrictEqual(
        refused({ kind: 'changed_elsewhere', current }),
      );
    });
  });

  describe('withdrawType', () => {
    it('[TAX-10] [TAX-31] [CL-TAX-11] withdraws a validated type for the reason typed, trimmed: a dated transition, a journal entry, a full recalculation and no new version', async () => {
      const validated = await put('validated');
      const versions = await versionsOf();

      const withdrawn = await withdraw(`  ${REASON}  `);

      const stored = await rowOf();
      expect(stored).toStrictEqual({
        ...validated,
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: REASON,
        rowVersion: 2,
      });
      expect(withdrawn).toStrictEqual({ ok: true, value: stored });
      expect(await effects()).toMatchObject({
        transitions: [
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'validated',
            toStatus: 'withdrawn',
          },
        ],
        journal: [{ messageKey: 'type_withdrawn', eventTypeId: TYPE }],
        sources: [],
        derivations: [],
        recalculations: [FULL_RECALCULATION],
      });
      expect(await versionsOf()).toStrictEqual(versions);
    });

    it('[TAX-31] leaves a withdrawn type out of the validated sheets and in the do-not-repropose list', async () => {
      await put('validated');
      const before = await validatedSheets(db, 'exploration');

      await withdraw(REASON);

      const after = await validatedSheets(db, 'exploration');
      const listed = await doNotReproposeList(db, 'classification');
      expect(before.map(({ id }) => id)).toContain(TYPE);
      expect(after.map(({ id }) => id)).not.toContain(TYPE);
      expect(listed.map(({ id }) => id)).toContain(TYPE);
    });

    it('[TAX-31] [CL-TAX-20] erases no event and no case, requests no derivation for a calendar-derived type, and keeps its upcoming events', async () => {
      await insertCalendarType(db);
      await insertEventType(db);
      const { id: playerId } = await insertPlayer(db, { source: 'p01' });
      await insertLeagueSeason(db, SEASON);
      await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
      const hisGames = await db
        .select({ id: games.id })
        .from(boxScores)
        .innerJoin(games, eq(games.id, boxScores.gameId))
        .where(eq(boxScores.playerId, playerId))
        .orderBy(asc(games.scheduledStartAt));
      const [measured = 0, upcoming = 0] = hisGames.map(({ id }) => id);
      await insertValidCase(db, { playerId, measuredGameId: measured });
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(START + DAY) })
        .where(eq(games.id, upcoming));
      for (const derivedGameId of [measured, upcoming]) {
        await db.transaction(async (tx) =>
          createCalendarDerived(tx, {
            playerId,
            eventTypeId: BIRTHDAY,
            sheetVersionNumber: 1,
            derivedGameId,
            description: { template: 'birthday', player: 'Invented Player' },
          }),
        );
      }
      const held = async () => [await db.$count(events), await db.$count(cases)];
      const before = await held();

      const calendar = await withdraw('Derived by the calendar no longer.', 1, BIRTHDAY);
      const research = await withdraw(REASON, 1, MEDIA_STORM);

      const after = await effects();
      expect([calendar.ok, research.ok]).toStrictEqual([true, true]);
      expect(before).toStrictEqual([2, 1]);
      expect(await held()).toStrictEqual(before);
      expect(after.derivations).toStrictEqual([]);
      expect(after.recalculations).toMatchObject([FULL_RECALCULATION, FULL_RECALCULATION]);
    });

    it.each(['', ' ', '\t\n'])(
      '[TAX-31] [CL-TAX-11] refuses the empty reason %j, with no write',
      async (reason) => {
        await put('validated');

        const attempted = await attempt(async () => withdraw(reason));

        expect(attempted).toStrictEqual(refused({ kind: 'invalid_reason', problem: 'required' }));
      },
    );

    it('[TAX-31] [CL-TAX-11] [DSN-20] takes a reason of the bound, refuses one more, and reads the bound from events.maxDescriptionLength', async () => {
      await put('validated');
      const refusedAtDefault = await attempt(async () => withdraw(overLimit(MAX_LENGTH)));
      await lowerLimit();

      const refusedWhenLowered = await attempt(async () => withdraw(overLimit(LOWERED_LENGTH)));
      const accepted = await withdraw('a'.repeat(LOWERED_LENGTH));

      expect(refusedAtDefault).toStrictEqual(
        refused({
          kind: 'invalid_reason',
          problem: [{ kind: 'too_long', length: MAX_LENGTH + 1, maxLength: MAX_LENGTH }],
        }),
      );
      expect(refusedWhenLowered).toStrictEqual(
        refused({
          kind: 'invalid_reason',
          problem: [{ kind: 'too_long', length: LOWERED_LENGTH + 1, maxLength: LOWERED_LENGTH }],
        }),
      );
      expect(accepted.ok).toBe(true);
    });

    it('[TAX-31] [CL-TAX-11] [DSN-21] refuses a reason with a quotation mark', async () => {
      await put('validated');

      const attempted = await attempt(async () => withdraw('Called "rare".'));

      expect(attempted).toStrictEqual(
        refused({
          kind: 'invalid_reason',
          problem: [{ kind: 'quotation_mark', character: '"' }],
        }),
      );
    });
  });

  describe('reactivate', () => {
    it('[TAX-10] [TAX-32] [CL-TAX-11] reactivates a withdrawn research type confirmed again: withdrawal cleared, no new version, the version in force given back, a dated transition, a journal entry and a full recalculation', async () => {
      const validated = await put('validated');
      await withdraw(REASON);
      const versions = await versionsOf();

      const reactivated = await reactivate(RESEARCH_CHECKLIST, 2);

      const stored = await rowOf();
      expect(stored).toStrictEqual({ ...validated, rowVersion: 3 });
      expect(reactivated).toStrictEqual({
        ok: true,
        value: { type: stored, version: { id: versions[0]?.id, versionNumber: 1 } },
      });
      expect(await versionsOf()).toStrictEqual(versions);
      expect(await effects()).toMatchObject({
        transitions: [
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'validated',
            toStatus: 'withdrawn',
          },
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'withdrawn',
            toStatus: 'validated',
          },
        ],
        journal: [
          { messageKey: 'type_withdrawn', eventTypeId: TYPE },
          { messageKey: 'type_reactivated', eventTypeId: TYPE },
        ],
        sources: [],
        derivations: [],
        recalculations: [FULL_RECALCULATION, FULL_RECALCULATION],
      });
    });

    it('[TAX-32] [CL-TAX-20] [CL-TAX-19] requests a full derivation for every player of a reactivated calendar-derived type', async () => {
      await insertCalendarType(db, ROW_OF.withdrawn);

      const reactivated = await reactivate(CALENDAR_CHECKLIST, 1, BIRTHDAY);

      const written = await effects();
      expect(reactivated.ok).toBe(true);
      expect(written.derivations).toMatchObject([
        { kind: 'full', playerId: null, eventTypeId: BIRTHDAY, cause: 'type_reactivated' },
      ]);
      expect(written.journal).toMatchObject([
        { messageKey: 'type_reactivated', eventTypeId: BIRTHDAY },
      ]);
    });

    it('[TAX-32] [TAX-12] [CL-TAX-20] expects the point of the schedule for a calendar-derived type and the press for a research type, and ignores extra points', async () => {
      await insertCalendarType(db, ROW_OF.withdrawn);
      await put('withdrawn');
      const extra = ['no_real_person', 'dating_schedule'] as const;

      const press = await attempt(async () => reactivate(RESEARCH_CHECKLIST, 1, BIRTHDAY));
      const schedule = await attempt(async () => reactivate(CALENDAR_CHECKLIST));
      const accepted = await reactivate([...RESEARCH_CHECKLIST, ...extra]);

      expect(press).toStrictEqual(
        refused({ kind: 'unconfirmed_points', unconfirmed: ['dating_schedule'] }),
      );
      expect(schedule).toStrictEqual(
        refused({ kind: 'unconfirmed_points', unconfirmed: ['dating_press'] }),
      );
      expect(accepted.ok).toBe(true);
    });

    it('[TAX-32] [TAX-12] names every point not confirmed again, in the order of the checklist, with no write', async () => {
      await put('withdrawn');
      const confirmed = RESEARCH_CHECKLIST.filter((_point, index) => index !== 1 && index !== 2);

      const none = await attempt(async () => reactivate([]));
      const some = await attempt(async () => reactivate(confirmed.toReversed()));

      expect(none).toStrictEqual(
        refused({ kind: 'unconfirmed_points', unconfirmed: RESEARCH_CHECKLIST }),
      );
      expect(some).toStrictEqual(
        refused({
          kind: 'unconfirmed_points',
          unconfirmed: ['yes_or_no_criteria', 'single_type'],
        }),
      );
    });

    it.each([
      ['merged_into', 'absorbed_by_merge'],
      ['split_into', 'withdrawn_by_split'],
    ] as const)(
      '[TAX-32] refuses a type withdrawn with %s, whatever its version and its points',
      async (withdrawalReasonKind, kind) => {
        await insertEventType(db, { id: TYPE, status: 'withdrawn', withdrawalReasonKind });

        const attempted = await attempt(async () => reactivate([], 9));

        expect(attempted).toStrictEqual(refused({ kind }));
      },
    );

    it('[TAX-32] [CL-TAX-11] gives back the latest version of a type that has several, the one in force', async () => {
      await put('withdrawn');
      await db.insert(typeSheetVersions).values({
        eventTypeId: TYPE,
        versionNumber: 2,
        kind: 'substantive_change',
        substantiveScope: 'broadens',
        content: { name: 'Contract dispute', definition: null },
      });
      await db.update(eventTypes).set({ currentVersionNumber: 2 }).where(eq(eventTypes.id, TYPE));

      const reactivated = await reactivate();

      expect(reactivated).toMatchObject({ ok: true, value: { version: { versionNumber: 2 } } });
    });

    it('[TAX-32] [CL-TAX-11] gives back the version of its own type, whatever other types hold', async () => {
      const OTHER = 'other-type';
      const OTHER_VERSION = 4;
      await insertEventType(db, { id: OTHER, currentVersionNumber: OTHER_VERSION });
      await put('withdrawn');
      const [own] = await db
        .select()
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.eventTypeId, TYPE));

      const reactivated = await reactivate();

      expect(reactivated).toMatchObject({
        ok: true,
        value: { version: { id: own?.id, versionNumber: 1 } },
      });
    });

    it('[TAX-32] treats a withdrawn type without a version as a bug, never as a refusal', async () => {
      await put('withdrawn');
      await db.delete(typeSheetVersions).where(eq(typeSheetVersions.eventTypeId, TYPE));

      await expect(reactivate()).rejects.toThrow(`The reactivated type ${TYPE} has no version.`);
      expect(await rowOf()).toMatchObject({ status: 'withdrawn' });
    });
  });
});
