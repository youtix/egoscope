import { isDeepStrictEqual } from 'node:util';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  events,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  parameterOverrides,
  recalculationJobs,
  typeSheetVersions,
} from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { resolveTypeId } from './queries';
import { getType } from './type-detail';

import type { ProposalSheet } from './proposals';
import type { Split, SplitSheet } from './split';
import type { ChecklistPoint } from './validate';
import type { Database } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const COACHING_CHANGE = 'coaching-change';
const COACH_HIRED = 'coach-hired';
const COACH_FIRED = 'coach-fired';
const OTHER_TYPE = 'contract-dispute';
const FIRST_VERSION = 1;
const CO_OCCURRING_PARAM = 'sensitivity.coOccurringCasesDoubtful';

// The checklist of a research type, in the order of TAX-12.
const RESEARCH_CHECKLIST: readonly ChecklistPoint[] = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];

// The type to split, of an origin that its new types take.
const ORIGINAL = {
  id: COACHING_CHANGE,
  name: 'Coaching change',
  origin: 'exploration',
  definition: 'The head coach of the player’s team changes.',
  documentationDifficulty: 'easy',
} as const;

// The two complete sheets that the owner writes.
// The texts and marks of the first one, which a type row holds as they are.
const HIRED_COLUMNS = {
  name: 'Coach hired',
  definition: 'A new head coach joins the player’s team.',
  inclusionCriteria: 'The club announces the hiring.',
  exclusionCriteria: 'An assistant coach is hired.',
  datingRule: 'The day of the announcement.',
  knownInAdvance: true,
  genericExample: 'A club presents its new head coach.',
  cautionNotes: 'A rumored hiring is not enough.',
  documentationDifficulty: 'easy',
  isIntimateSubject: true,
} as const;
const HIRED: ProposalSheet = { ...HIRED_COLUMNS, coverageThreshold: { outlets: 3, days: 2 } };
const FIRED: ProposalSheet = {
  name: 'Coach fired',
  definition: 'The head coach of the player’s team is dismissed.',
  inclusionCriteria: 'The club announces the dismissal.',
  exclusionCriteria: 'A coach who resigns.',
  datingRule: 'The day of the announcement.',
  genericExample: 'A club dismisses its head coach after a losing streak.',
  documentationDifficulty: 'medium',
};
// What the rows and the versions of the two new types keep of their sheets, whole.
const HIRED_CONTENT = { ...HIRED_COLUMNS, coverageThresholdOutlets: 3, coverageThresholdDays: 2 };
const FIRED_CONTENT = {
  ...FIRED,
  knownInAdvance: false,
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: null,
  coverageThresholdDays: null,
};
// Every element of TAX-01, in the order of the sheet.
const ELEMENTS = [
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'genericExample',
  'documentationDifficulty',
];

/** `sheet` with every point of its checklist confirmed. */
const confirmedSheet = (sheet: ProposalSheet): SplitSheet => ({
  sheet,
  confirmed: RESEARCH_CHECKLIST,
});

const SPLIT: Split = {
  sheets: [confirmedSheet(HIRED), confirmedSheet(FIRED)],
  coversMore: true,
  expectedVersion: 1,
};

/** The refusal of the sheet `sheetIndex`, the second by default, for `refusal`. */
const sheetRefused = (refusal: unknown, sheetIndex = 1) => ({
  ok: false,
  error: { kind: 'invalid_sheet', sheetIndex, refusal },
});

/** The modules under test, over a fresh fake of the runtime cache that the wakes write. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_taxonomy_split');
  const [{ split }, { distributeEvent }] = await Promise.all([
    import('./split'),
    import('./review-events'),
  ]);
  return { split, distributeEvent };
}

describe('the split of a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let tested: Awaited<ReturnType<typeof load>>;
  let playerId: string;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(START)));
    tested = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db, ORIGINAL);
    await insertEventType(db);
    const player = await insertPlayer(db);
    playerId = player.id;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Splits `typeId` in a transaction of its own, which commits whatever the answer. */
  const split = async (typeId: string, request: Partial<Split> = {}) =>
    db.transaction(async (tx) => tested.split(tx, typeId, { ...SPLIT, ...request }));

  /** `SPLIT` with its second sheet replaced by `sheet`, confirmed by `confirmed`. */
  const withSecond = async (sheet: ProposalSheet, confirmed = RESEARCH_CHECKLIST) =>
    split(COACHING_CHANGE, { sheets: [confirmedSheet(HIRED), { sheet, confirmed }] });

  const typeOf = async (typeId: string) => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return row;
  };

  /** The dated transitions that `where` selects, in the order of their writing. */
  const transitions = async (where: SQL) =>
    db
      .select({
        eventTypeId: eventTypeStatusChanges.eventTypeId,
        changedAt: eventTypeStatusChanges.changedAt,
        fromStatus: eventTypeStatusChanges.fromStatus,
        toStatus: eventTypeStatusChanges.toStatus,
      })
      .from(eventTypeStatusChanges)
      .where(where)
      .orderBy(asc(eventTypeStatusChanges.id));

  /** A detected event of `typeId`, at its first version, with `overrides`. */
  const eventOf = async (typeId: string, overrides: Partial<typeof events.$inferInsert> = {}) =>
    insertDetectedEvent(db, {
      playerId,
      overrides: { eventTypeId: typeId, sheetEventTypeId: typeId, ...overrides },
    });

  /** Every row that a split could write. */
  const everything = async () => ({
    types: await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
    transitions: await db.select().from(eventTypeStatusChanges),
    versions: await db.select().from(typeSheetVersions).orderBy(asc(typeSheetVersions.id)),
    events: await db.select().from(events).orderBy(asc(events.id)),
    journal: await db.select().from(journalEntries),
    recalculations: await db.select().from(recalculationJobs),
  });

  /** What `act` answers with an event of the original stored, or the rows it wrote too. */
  const answerAlone = async (act: () => Promise<unknown>) => {
    await eventOf(COACHING_CHANGE);
    const before = await everything();
    const answer = await act();
    const after = await everything();
    return isDeepStrictEqual(after, before) ? answer : { answer, rowsWritten: after };
  };

  describe('a split that the checks let through', () => {
    it('[TAX-29] [TAX-15] [TAX-20] creates each new type validated, of its parent’s origin and linked to it, with a dated birth from none', async () => {
      const done = await split(COACHING_CHANGE);

      const [hired, fired] = await Promise.all([typeOf(COACH_HIRED), typeOf(COACH_FIRED)]);
      expect(done.ok && done.value.types.map(({ type }) => type)).toStrictEqual([hired, fired]);
      expect(hired).toMatchObject({
        ...HIRED_CONTENT,
        status: 'validated',
        origin: 'exploration',
        splitFromTypeId: COACHING_CHANGE,
        currentVersionNumber: FIRST_VERSION,
        createdAt: new Date(START),
        switchedOffCriterion: null,
        rowVersion: 1,
      });
      expect(fired).toMatchObject({
        ...FIRED_CONTENT,
        status: 'validated',
        origin: 'exploration',
        splitFromTypeId: COACHING_CHANGE,
      });
      expect(await transitions(eq(eventTypeStatusChanges.toStatus, 'validated'))).toStrictEqual(
        [COACH_HIRED, COACH_FIRED].map((eventTypeId) => ({
          eventTypeId,
          changedAt: new Date(START),
          fromStatus: null,
          toStatus: 'validated',
        })),
      );
    });

    it.each(['scoping', 'detection'] as const)(
      '[TAX-29] [TAX-15] gives each new type the origin of a %s original',
      async (origin) => {
        await insertEventType(db, { id: OTHER_TYPE, name: 'Contract dispute', origin });

        const done = await split(OTHER_TYPE);
        const born = { origin, splitFromTypeId: OTHER_TYPE };

        expect(done.ok && done.value.types.map(({ type }) => type)).toMatchObject([born, born]);
        expect(await Promise.all([typeOf(COACH_HIRED), typeOf(COACH_FIRED)])).toMatchObject([
          born,
          born,
        ]);
      },
    );

    it('[TAX-29] [TAX-20] [TAX-24] [CL-BKT-06] gives each new type its version 1 of kind validation, broadening when the new types cover more', async () => {
      const done = await split(COACHING_CHANGE);
      const versions = await db
        .select()
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.isBroadening, true))
        .orderBy(asc(typeSheetVersions.id));

      // Each version keeps its sheet whole, and nothing else.
      expect(versions).toMatchObject(
        [COACH_HIRED, COACH_FIRED].map((eventTypeId) => ({
          eventTypeId,
          versionNumber: FIRST_VERSION,
          createdAt: new Date(START),
          kind: 'validation',
        })),
      );
      expect(versions.map(({ content }) => content)).toStrictEqual([HIRED_CONTENT, FIRED_CONTENT]);
      expect(done.ok && done.value.types.map(({ version }) => version)).toStrictEqual(
        versions.map(({ id, versionNumber }) => ({ id, versionNumber })),
      );
    });

    it('[TAX-29] [TAX-24] [CL-BKT-06] gives no new type a broadening version when they cover no more', async () => {
      await split(COACHING_CHANGE, { coversMore: false });
      const versions = await db
        .select({
          type: typeSheetVersions.eventTypeId,
          isBroadening: typeSheetVersions.isBroadening,
        })
        .from(typeSheetVersions)
        .orderBy(asc(typeSheetVersions.eventTypeId));

      expect(versions).toStrictEqual(
        [COACH_FIRED, COACH_HIRED, COACHING_CHANGE, MEDIA_STORM].map((type) => ({
          type,
          isBroadening: false,
        })),
      );
    });

    it('[TAX-29] [CL-TAX-11] withdraws the original with "split into", its sheet kept, through one dated transition, and gives it as it now stands', async () => {
      const before = await typeOf(COACHING_CHANGE);
      const done = await split(COACHING_CHANGE);
      const after = await typeOf(COACHING_CHANGE);

      expect(after).toStrictEqual({
        ...before,
        status: 'withdrawn',
        withdrawalReasonKind: 'split_into',
        withdrawalReason: null,
        rowVersion: 2,
      });
      expect(done.ok && done.value.original).toStrictEqual(after);
      expect(
        await transitions(eq(eventTypeStatusChanges.eventTypeId, COACHING_CHANGE)),
      ).toStrictEqual([
        {
          eventTypeId: COACHING_CHANGE,
          changedAt: new Date(START),
          fromStatus: 'validated',
          toStatus: 'withdrawn',
        },
      ]);
    });

    it('[TAX-29] [TAX-30] names the new types in "split into" and resolves the original to them at import, from their links', async () => {
      await split(COACHING_CHANGE);
      const into = [
        { id: COACH_FIRED, name: 'Coach fired' },
        { id: COACH_HIRED, name: 'Coach hired' },
      ];
      const detail = await getType(db, COACHING_CHANGE);

      expect(detail?.splitInto).toStrictEqual(into);
      expect(await resolveTypeId(db, COACHING_CHANGE)).toStrictEqual({
        kind: 'split',
        typeId: COACHING_CHANGE,
        into,
      });
    });

    it('[TAX-29] [CL-TAX-09] marks every event of the original to distribute, the dismissed and those to requalify included, each keeping its type, version and case', async () => {
      const marked = [
        await eventOf(COACHING_CHANGE),
        await eventOf(COACHING_CHANGE, { typeLinkMark: 'to_requalify' }),
        await eventOf(COACHING_CHANGE, {
          detectedStatus: 'dismissed',
          dismissalReason: 'not_an_event',
          dismissedAt: new Date(now()),
        }),
      ];
      const other = await eventOf(MEDIA_STORM);

      const done = await split(COACHING_CHANGE);

      expect(done.ok && done.value.markedToDistribute).toBe(marked.length);
      // Every other column, its type, sheet version and case among them, stays as it was.
      expect(await db.select().from(events).orderBy(asc(events.id))).toStrictEqual([
        ...marked.map((event) => ({
          ...event,
          typeLinkMark: 'to_distribute',
          rowVersion: event.rowVersion + 1,
          updatedAt: new Date(START),
        })),
        other,
      ]);
    });

    it('[TAX-29] marks none when the original has no event', async () => {
      const done = await split(COACHING_CHANGE);

      expect(done.ok && done.value.markedToDistribute).toBe(0);
    });

    it('[TAX-29] [CL-SEN-17] journals the owner’s act once, on the original, and requests one full recalculation', async () => {
      await split(COACHING_CHANGE);
      const journal = await db
        .select({ messageKey: journalEntries.messageKey, eventTypeId: journalEntries.eventTypeId })
        .from(journalEntries);
      const jobs = await db
        .select({ scope: recalculationJobs.scope, cause: recalculationJobs.cause })
        .from(recalculationJobs);

      expect(journal).toStrictEqual([{ messageKey: 'type_split', eventTypeId: COACHING_CHANGE }]);
      expect(jobs).toStrictEqual([{ scope: 'full', cause: 'taxonomy_changed' }]);
    });

    it('[TAX-02] [CL-TAX-02] gives each new type a free identifier, a second sheet of the same name included', async () => {
      const done = await split(COACHING_CHANGE, {
        sheets: [
          confirmedSheet({ ...HIRED, name: 'Media storm' }),
          confirmedSheet({ ...FIRED, name: 'Media storm' }),
          confirmedSheet(FIRED),
        ],
      });

      expect(done.ok && done.value.types.map(({ type }) => type.id)).toStrictEqual([
        'media-storm-2',
        'media-storm-3',
        COACH_FIRED,
      ]);
    });

    it('[TAX-29] [CL-TAX-17] lets a new sheet switch off co-occurring cases while their parameter is on', async () => {
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: CO_OCCURRING_PARAM, value: true, changedAt: new Date(START) });

      await withSecond({ ...FIRED, switchedOffCriterion: 'co_occurring' });

      expect(await typeOf(COACH_FIRED)).toMatchObject({ switchedOffCriterion: 'co_occurring' });
    });

    it('[TAX-29] lets the owner distribute an event of the original to a new type, at its version 1, and to no other type', async () => {
      const event = await eventOf(COACHING_CHANGE);
      await split(COACHING_CHANGE);
      const distribute = async (eventTypeId: string) =>
        db.transaction(async (tx) =>
          tested.distributeEvent(tx, event.id, {
            expectedVersion: event.rowVersion + 1,
            choice: { kind: 'distributed', eventTypeId },
          }),
        );

      expect(await distribute(MEDIA_STORM)).toStrictEqual({
        ok: false,
        error: { kind: 'not_among_split_types' },
      });
      const distributed = await distribute(COACH_FIRED);

      expect(distributed).toStrictEqual({
        ok: true,
        value: { kind: 'settled', eventId: event.id },
      });
      const [stored] = await db.select().from(events).where(eq(events.id, event.id));
      expect(stored).toMatchObject({
        eventTypeId: COACH_FIRED,
        sheetEventTypeId: COACH_FIRED,
        sheetVersionNumber: FIRST_VERSION,
        typeLinkMark: null,
      });
    });
  });

  describe('a split that is refused writes nothing, the caller committing', () => {
    it.each([
      ['no sheet', []],
      ['one sheet', [confirmedSheet(HIRED)]],
      ['one invalid sheet', [confirmedSheet({ ...FIRED, name: ' ' })]],
    ])(
      '[TAX-29] [CL-IHM-34] refuses %s, fewer than two, on a validated research type at the version shown',
      async (_, sheets) => {
        expect(await answerAlone(async () => split(COACHING_CHANGE, { sheets }))).toStrictEqual({
          ok: false,
          error: { kind: 'too_few_sheets' },
        });
      },
    );

    it('[TAX-29] refuses a type that is gone', async () => {
      expect(await answerAlone(async () => split('unknown-type', { sheets: [] }))).toStrictEqual({
        ok: false,
        error: { kind: 'no_longer_exists' },
      });
    });

    it.each([
      ['proposed', {}],
      ['withdrawn', { withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare.' }],
      ['rejected', { rejectionReason: 'out_of_scope' }],
    ] as const)('[TAX-29] refuses a %s type', async (status, columns) => {
      await insertEventType(db, { id: OTHER_TYPE, name: 'Contract dispute', status, ...columns });

      expect(await answerAlone(async () => split(OTHER_TYPE, { sheets: [] }))).toStrictEqual({
        ok: false,
        error: { kind: 'not_validated', status },
      });
    });

    it('[TAX-29] [CL-TAX-20] refuses a calendar-derived type, after a proposed one as not validated', async () => {
      await insertCalendarType(db);
      await insertCalendarType(db, {
        id: 'former-team',
        calendarDerivation: 'former_team',
        status: 'proposed',
      });

      expect(await answerAlone(async () => split(BIRTHDAY, { sheets: [] }))).toStrictEqual({
        ok: false,
        error: { kind: 'calendar_derived' },
      });
      expect(await answerAlone(async () => split('former-team', { sheets: [] }))).toStrictEqual({
        ok: false,
        error: { kind: 'not_validated', status: 'proposed' },
      });
    });

    // Each list but the valid one fails one judgment alone, which must wait for the version.
    it.each([
      ['valid sheets', SPLIT.sheets],
      ['invalid fields', [confirmedSheet(HIRED), confirmedSheet({ ...FIRED, name: ' ' })]],
      ['an incomplete sheet', [confirmedSheet(HIRED), confirmedSheet({ name: FIRED.name })]],
      ['an unconfirmed checklist', [confirmedSheet(HIRED), { sheet: FIRED, confirmed: [] }]],
      ['one sheet', [confirmedSheet(HIRED)]],
    ] as const)(
      '[TAX-29] [CL-IHM-18] refuses a version that moved on with the type as it now stands, whatever the sheets say: %s',
      async (_, sheets) => {
        const moved = { rowVersion: SPLIT.expectedVersion + 1 };
        await db.update(eventTypes).set(moved).where(eq(eventTypes.id, COACHING_CHANGE));
        const current = await typeOf(COACHING_CHANGE);

        expect(await answerAlone(async () => split(COACHING_CHANGE, { sheets }))).toStrictEqual({
          ok: false,
          error: { kind: 'changed_elsewhere', current },
        });
      },
    );

    it.each([
      ['a blank name', { name: '  ' }, { name: 'required' }],
      ['a name with no letter or digit', { name: '— ? —' }, { name: 'no_letters_or_digits' }],
      [
        'a coverage threshold out of range',
        { coverageThreshold: { outlets: 11, days: 2 } },
        { coverageThreshold: 'out_of_range' },
      ],
      [
        'co-occurring cases switched off while their parameter is off',
        { switchedOffCriterion: 'co_occurring' },
        { switchedOffCriterion: 'not_offered' },
      ],
    ] as const)(
      '[TAX-29] [TAX-01] [CL-TAX-02] [CL-TAX-14] [CL-TAX-17] refuses a sheet with %s, by its index',
      async (_, change, fields) => {
        expect(await answerAlone(async () => withSecond({ ...FIRED, ...change }))).toStrictEqual(
          sheetRefused({ kind: 'invalid_fields', fields }),
        );
      },
    );

    it('[TAX-29] [TAX-12] refuses an incomplete sheet, naming each missing element in the order of the sheet', async () => {
      const sheet = { name: FIRED.name, inclusionCriteria: 'Announced.', datingRule: '  ' };

      expect(await answerAlone(async () => withSecond(sheet))).toStrictEqual(
        sheetRefused({
          kind: 'incomplete_sheet',
          missing: ELEMENTS.filter((element) => element !== 'inclusionCriteria'),
        }),
      );
    });

    it('[TAX-29] [TAX-12] [CL-TAX-20] refuses a sheet whose checklist the owner did not confirm whole, the schedule not dating a research type', async () => {
      const confirmed = RESEARCH_CHECKLIST.filter(
        (point) => point !== 'dating_press' && point !== 'public_fact',
      );

      expect(
        await answerAlone(async () => withSecond(FIRED, [...confirmed, 'dating_schedule'])),
      ).toStrictEqual(
        sheetRefused({ kind: 'unconfirmed_points', unconfirmed: ['public_fact', 'dating_press'] }),
      );
    });

    it('[TAX-29] judges the fields, then the completeness, then the checklist, and names the first sheet refused', async () => {
      const unconfirmedHired = { sheet: HIRED, confirmed: [] };

      expect(await answerAlone(async () => withSecond({ name: '  ' }, []))).toStrictEqual(
        sheetRefused({ kind: 'invalid_fields', fields: { name: 'required' } }),
      );
      expect(await answerAlone(async () => withSecond({ name: FIRED.name }, []))).toStrictEqual(
        sheetRefused({ kind: 'incomplete_sheet', missing: ELEMENTS }),
      );
      expect(
        await answerAlone(async () =>
          split(COACHING_CHANGE, {
            sheets: [unconfirmedHired, { sheet: { name: ' ' }, confirmed: [] }],
          }),
        ),
      ).toStrictEqual(
        sheetRefused({ kind: 'unconfirmed_points', unconfirmed: RESEARCH_CHECKLIST }, 0),
      );
    });
  });
});
