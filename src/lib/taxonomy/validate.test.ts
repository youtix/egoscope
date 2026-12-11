import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  calendarDerivationRequests,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  recalculationJobs,
  typeIllustrationSources,
  typeSheetChanges,
  typeSheetVersions,
} from '@/lib/db';
import { BIRTHDAY, DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { createProposal, editProposal } from './proposals';
import { seedCandidateTypes } from './seed';
import { checklistFor, missingSheetElements } from './validate';

import type { ProposalSheet } from './proposals';
import type { ChecklistPoint, SheetElement, Validation } from './validate';
import type { Database } from '@/lib/db';
import type { SentenceKey } from '@/lib/wording';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const FIRST_VERSION = 1;
const PROPOSAL = 'contract-dispute';
// A seeded candidate type that stays proposed through every test.
const OTHER_PROPOSAL = 'bereavement';

// The sheet of a complete proposal, as the owner wrote it.
const SHEET = {
  name: 'Contract dispute',
  definition: 'A public dispute between a player and his club about his contract.',
  inclusionCriteria: 'The dispute is reported by at least two outlets.',
  exclusionCriteria: 'A routine negotiation that nobody reports.',
  datingRule: 'The day of the first report.',
  knownInAdvance: false,
  genericExample: 'A player refuses to report to camp.',
  documentationDifficulty: 'hard',
  cautionNotes: 'Rumors alone are not enough.',
  isIntimateSubject: false,
  coverageThresholdOutlets: 4,
  coverageThresholdDays: 3,
} as const;

// The elements of TAX-01, in the order of the sheet.
const ELEMENTS: readonly SheetElement[] = [
  'name',
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'genericExample',
  'documentationDifficulty',
];

// What detection stores as the name and the definition of a proposal whose text it did not keep.
const TEXT_NOT_KEPT = 'text not kept';

// The checklist of a research type and of a calendar-derived one, in the order of TAX-12.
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
const CALENDAR_CHECKLIST: readonly ChecklistPoint[] = RESEARCH_CHECKLIST.map((point) =>
  point === 'dating_press' ? 'dating_schedule' : point,
);

// The fixed sentence that the validation screen writes for each point.
const SENTENCE_OF = new Map<ChecklistPoint, Extract<SentenceKey, `taxonomy.checklist${string}`>>([
  ['public_fact', 'taxonomy.checklistPublicFact'],
  ['yes_or_no_criteria', 'taxonomy.checklistYesOrNo'],
  ['single_type', 'taxonomy.checklistSingleType'],
  ['player_by_name', 'taxonomy.checklistPlayerByName'],
  ['independent_of_measured_game', 'taxonomy.checklistIndependentOfGame'],
  ['dating_press', 'taxonomy.checklistDatingPress'],
  ['dating_schedule', 'taxonomy.checklistDatingSchedule'],
  ['difficulty_given', 'taxonomy.checklistDifficultyGiven'],
  ['no_real_person', 'taxonomy.checklistNoRealPerson'],
]);

// The rows of glossary section 7.2 for the checklist of TAX-12, the press form of the dating point.
const GLOSSARY_CHECKLIST = [
  'The type is recognized by a public, observable fact.',
  'The criteria allow a yes-or-no decision.',
  'No fact belongs both to this type and to another validated type.',
  'The fact targets a player by name.',
  'No criterion depends on the measured game.',
  'The dating rule gives a single reference date, established by a dated press source.',
  'The documentation difficulty is given.',
  'The example names no real person.',
];
// The row of the dating point for a calendar-derived type (CL-TAX-20).
const GLOSSARY_SCHEDULE_DATING =
  'The dating rule gives a single reference date, established by the schedule.';

/** The fixed sentence that the validation screen writes for `point`. */
function written(point: ChecklistPoint): string {
  const key = SENTENCE_OF.get(point);
  if (key === undefined) {
    throw new Error(`No fixed sentence writes the point ${point}.`);
  }
  return sentence(key);
}

/** The refusal of a type that is `status`, not proposed. */
function notProposed(status: 'validated' | 'rejected' | 'withdrawn') {
  return { ok: false, error: { kind: 'not_proposed', status } };
}

/** The module under test, over a fresh fake of the runtime cache that the wakes write. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_taxonomy_validate');
  return import('./validate');
}

describe('checklistFor', () => {
  it('[TAX-04] [TAX-05] [TAX-06] [TAX-07] [TAX-12] gives a research type the eight points in the order of the spec, written as the glossary writes them', () => {
    const checklist = checklistFor({ calendarDerivation: null });

    expect(checklist).toStrictEqual(RESEARCH_CHECKLIST);
    expect(checklist.map((point) => written(point))).toStrictEqual(GLOSSARY_CHECKLIST);
  });

  it('[TAX-05] [TAX-12] [CL-TAX-20] gives a calendar-derived type the dating point established by the schedule', () => {
    for (const calendarDerivation of ['birthday', 'former_team'] as const) {
      const checklist = checklistFor({ calendarDerivation });

      expect(checklist).toStrictEqual(CALENDAR_CHECKLIST);
      expect(checklist.map((point) => written(point))).toStrictEqual(
        GLOSSARY_CHECKLIST.with(5, GLOSSARY_SCHEDULE_DATING),
      );
    }
  });
});

describe('missingSheetElements', () => {
  it('[TAX-12] [CL-DET-18] finds nothing missing in a complete sheet, whatever its other texts say', () => {
    expect(missingSheetElements(SHEET)).toStrictEqual([]);
    expect(missingSheetElements({ ...SHEET, datingRule: TEXT_NOT_KEPT })).toStrictEqual([]);
  });

  it.each(ELEMENTS)('[TAX-12] names %s when it alone is empty', (element) => {
    const empty = element === 'name' ? TEXT_NOT_KEPT : null;
    expect(missingSheetElements({ ...SHEET, [element]: empty })).toStrictEqual([element]);
  });

  // The mention is missing only as the whole text of the name or the definition.
  it.each(['name', 'definition'] as const)('[CL-DET-18] names %s as the mention', (element) => {
    expect(missingSheetElements({ ...SHEET, [element]: TEXT_NOT_KEPT })).toStrictEqual([element]);
    for (const other of ['Text not kept', 'text not kept for long']) {
      expect(missingSheetElements({ ...SHEET, [element]: other })).toStrictEqual([]);
    }
  });
});

describe('the validation of a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let tested: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(START)));
    tested = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await seedCandidateTypes(db, START);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the proposal `PROPOSAL`, complete unless `overrides` empties some of it. */
  const propose = async (overrides: Partial<typeof eventTypes.$inferInsert> = {}) =>
    insertEventType(db, { id: PROPOSAL, status: 'proposed', ...SHEET, ...overrides });

  /** Validates `typeId` in a transaction of its own, every point of a research type confirmed by default. */
  const validate = async (typeId: string, validation: Partial<Validation> = {}) =>
    db.transaction(async (tx) =>
      tested.validate(tx, typeId, {
        confirmed: RESEARCH_CHECKLIST,
        expectedVersion: 1,
        ...validation,
      }),
    );

  const typeOf = async (typeId: string) => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return row;
  };

  const versionsOf = async (typeId: string) =>
    db
      .select()
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.eventTypeId, typeId))
      .orderBy(asc(typeSheetVersions.versionNumber));

  const versionNumbersOf = async (typeId: string) => {
    const versions = await versionsOf(typeId);
    return versions.map((version) => version.versionNumber);
  };

  /** Writes an illustration source of `typeId`. */
  const illustrate = async (typeId: string) =>
    db.insert(typeIllustrationSources).values({
      eventTypeId: typeId,
      position: 1,
      url: `https://press.example/${typeId}`,
      publicationDateOn: '2026-12-01',
    });

  /** What validations left for `typeId`, and the requests they made. */
  const writtenFor = async (typeId: string) => ({
    transitions: await db
      .select({
        changedAt: eventTypeStatusChanges.changedAt,
        fromStatus: eventTypeStatusChanges.fromStatus,
        toStatus: eventTypeStatusChanges.toStatus,
      })
      .from(eventTypeStatusChanges)
      .where(eq(eventTypeStatusChanges.eventTypeId, typeId)),
    versions: await versionNumbersOf(typeId),
    history: await db
      .select({ id: typeSheetChanges.id })
      .from(typeSheetChanges)
      .where(eq(typeSheetChanges.eventTypeId, typeId)),
    journal: await db
      .select({ messageKey: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.eventTypeId, typeId)),
    sources: await db
      .select({ url: typeIllustrationSources.url })
      .from(typeIllustrationSources)
      .where(eq(typeIllustrationSources.eventTypeId, typeId)),
    derivations: await db
      .select({
        kind: calendarDerivationRequests.kind,
        playerId: calendarDerivationRequests.playerId,
        eventTypeId: calendarDerivationRequests.eventTypeId,
        cause: calendarDerivationRequests.cause,
      })
      .from(calendarDerivationRequests),
    recalculations: await db
      .select({
        scope: recalculationJobs.scope,
        cause: recalculationJobs.cause,
        playerIds: recalculationJobs.playerIds,
        eventTypeIds: recalculationJobs.eventTypeIds,
      })
      .from(recalculationJobs),
  });

  const NOTHING_WRITTEN = {
    transitions: [],
    versions: [],
    history: [],
    journal: [],
    derivations: [],
    recalculations: [],
  };
  const FULL_RECALCULATION = {
    scope: 'full',
    cause: 'taxonomy_changed',
    playerIds: null,
    eventTypeIds: null,
  };

  it('[TAX-20] [TAX-12] [CA-TAX-02] validates a complete proposal whose eight points are confirmed: version 1 with the full content, a dated transition, a journal entry and a full recalculation', async () => {
    const proposal = await propose();
    await illustrate(PROPOSAL);

    const validated = await validate(PROPOSAL);

    const stored = await typeOf(PROPOSAL);
    const [version] = await versionsOf(PROPOSAL);
    expect(stored).toStrictEqual({
      ...proposal,
      status: 'validated',
      currentVersionNumber: FIRST_VERSION,
      rowVersion: 2,
    });
    expect(validated).toStrictEqual({
      ok: true,
      value: { type: stored, version: { id: version?.id, versionNumber: FIRST_VERSION } },
    });
    expect(version).toMatchObject({
      versionNumber: FIRST_VERSION,
      createdAt: new Date(START),
      kind: 'validation',
      substantiveScope: null,
      mergeCoversUnion: null,
      isBroadening: false,
      reason: null,
      supplementaryRequestsProposedCount: 0,
    });
    expect(version?.content).toStrictEqual(SHEET);
    expect(await writtenFor(PROPOSAL)).toStrictEqual({
      transitions: [{ changedAt: new Date(START), fromStatus: 'proposed', toStatus: 'validated' }],
      versions: [FIRST_VERSION],
      history: [],
      journal: [{ messageKey: 'type_validated' }],
      sources: [],
      derivations: [],
      recalculations: [FULL_RECALCULATION],
    });
  });

  it('[TAX-20] [CL-TAX-16] erases the illustration sources of the validated type alone', async () => {
    await propose();
    await illustrate(PROPOSAL);
    await illustrate(OTHER_PROPOSAL);

    await validate(PROPOSAL);

    const validated = await writtenFor(PROPOSAL);
    const other = await writtenFor(OTHER_PROPOSAL);
    expect(validated.sources).toStrictEqual([]);
    expect(other.sources).toStrictEqual([{ url: `https://press.example/${OTHER_PROPOSAL}` }]);
    expect(await typeOf(OTHER_PROPOSAL)).toMatchObject({
      status: 'proposed',
      currentVersionNumber: null,
    });
  });

  it('[TAX-20] creates version 1 with the content of the last edit, the edits of the proposal having created none', async () => {
    const created = await db.transaction(async (tx) =>
      createProposal(tx, 'exploration', { name: 'Holdout' }),
    );
    const id = created.ok ? created.value.id : '';
    const edit = async (sheet: ProposalSheet, version: number) =>
      db.transaction(async (tx) => editProposal(tx, id, { sheet, expectedVersion: version }));
    const sheet = {
      name: 'Holdout',
      definition: 'A player refuses to play until his contract changes.',
      inclusionCriteria: 'The player misses a practice or a game by his own choice.',
      exclusionCriteria: 'An absence for an injury or a personal reason.',
      datingRule: 'The day of the first missed practice.',
      genericExample: 'A player stays home on the first day of camp.',
      documentationDifficulty: 'easy',
    } as const;
    await edit({ name: 'Holdout', definition: 'A first draft.' }, 1);
    await edit(sheet, 2);
    const versionsBefore = await versionsOf(id);

    const validated = await validate(id, { expectedVersion: 3 });

    expect(versionsBefore).toStrictEqual([]);
    expect(validated.ok).toBe(true);
    expect(await versionsOf(id)).toMatchObject([
      {
        versionNumber: FIRST_VERSION,
        content: {
          ...sheet,
          knownInAdvance: false,
          cautionNotes: null,
          isIntimateSubject: false,
          coverageThresholdOutlets: null,
          coverageThresholdDays: null,
        },
      },
    ]);
  });

  it('[CL-TAX-19] [CL-TAX-20] validates a seeded calendar-derived proposal through the schedule point and requests its full derivation for every eligible player', async () => {
    const validated = await validate(BIRTHDAY, { confirmed: CALENDAR_CHECKLIST });

    expect(validated.ok && validated.value.type).toMatchObject({
      id: BIRTHDAY,
      status: 'validated',
      calendarDerivation: 'birthday',
    });
    expect(await writtenFor(BIRTHDAY)).toMatchObject({
      versions: [FIRST_VERSION],
      journal: [{ messageKey: 'type_validated' }],
      derivations: [
        { kind: 'full', playerId: null, eventTypeId: BIRTHDAY, cause: 'type_validated' },
      ],
      recalculations: [FULL_RECALCULATION],
    });
  });

  it('[TAX-12] [CA-TAX-01] refuses a proposal without a dating rule, naming the missing element, and writes nothing', async () => {
    const proposal = await propose({ datingRule: null });
    await illustrate(PROPOSAL);

    expect(await validate(PROPOSAL)).toStrictEqual({
      ok: false,
      error: { kind: 'incomplete_sheet', missing: ['datingRule'] },
    });
    expect(await typeOf(PROPOSAL)).toStrictEqual(proposal);
    expect(await writtenFor(PROPOSAL)).toStrictEqual({
      ...NOTHING_WRITTEN,
      sources: [{ url: `https://press.example/${PROPOSAL}` }],
    });
  });

  it('[TAX-12] names every missing element of the sheet, before it asks for any point of the checklist', async () => {
    // Every element but the name, which a sheet always has.
    const empty = Object.fromEntries(ELEMENTS.slice(1).map((element) => [element, null]));
    await propose(empty);

    expect(await validate(PROPOSAL, { confirmed: [] })).toStrictEqual({
      ok: false,
      error: { kind: 'incomplete_sheet', missing: ELEMENTS.slice(1) },
    });
  });

  it('[TAX-12] [CL-DET-18] refuses a detection proposal still named and defined "text not kept", naming both, and writes nothing', async () => {
    await propose({ name: TEXT_NOT_KEPT, definition: TEXT_NOT_KEPT });

    expect(await validate(PROPOSAL)).toStrictEqual({
      ok: false,
      error: { kind: 'incomplete_sheet', missing: ['name', 'definition'] },
    });
    expect(await writtenFor(PROPOSAL)).toStrictEqual({
      ...NOTHING_WRITTEN,
      sources: [{ url: `https://press.example/${PROPOSAL}` }],
    });
  });

  it('[TAX-12] [CA-TAX-02] refuses while any point of the checklist is unconfirmed, naming each one, and writes nothing', async () => {
    const proposal = await propose();

    for (const point of RESEARCH_CHECKLIST) {
      const confirmed = RESEARCH_CHECKLIST.filter((other) => other !== point);
      expect(await validate(PROPOSAL, { confirmed })).toStrictEqual({
        ok: false,
        error: { kind: 'unconfirmed_points', unconfirmed: [point] },
      });
    }
    expect(await validate(PROPOSAL, { confirmed: [] })).toStrictEqual({
      ok: false,
      error: { kind: 'unconfirmed_points', unconfirmed: RESEARCH_CHECKLIST },
    });
    expect(await typeOf(PROPOSAL)).toStrictEqual(proposal);
    expect(await writtenFor(PROPOSAL)).toStrictEqual({ ...NOTHING_WRITTEN, sources: [] });
  });

  it('[TAX-12] [CL-TAX-20] refuses a calendar-derived type whose dating point was confirmed in its press form', async () => {
    expect(await validate(BIRTHDAY)).toStrictEqual({
      ok: false,
      error: { kind: 'unconfirmed_points', unconfirmed: ['dating_schedule'] },
    });
    expect(await typeOf(BIRTHDAY)).toMatchObject({ status: 'proposed' });
  });

  /** Saves `sheet` on `PROPOSAL`, at version 1, from another screen. */
  const editElsewhere = async (sheet: ProposalSheet) =>
    db.transaction(async (tx) => editProposal(tx, PROPOSAL, { sheet, expectedVersion: 1 }));

  it('[TAX-12] [CL-IHM-18] refuses a stale row version with the type as it stands, before it asks for any point of the checklist, and writes nothing', async () => {
    const proposal = await propose();
    const stale = { ok: false, error: { kind: 'changed_elsewhere', current: proposal } };

    expect(await validate(PROPOSAL, { expectedVersion: 7 })).toStrictEqual(stale);
    expect(await validate(PROPOSAL, { expectedVersion: 7, confirmed: [] })).toStrictEqual(stale);
    expect(await typeOf(PROPOSAL)).toStrictEqual(proposal);
    expect(await writtenFor(PROPOSAL)).toStrictEqual({ ...NOTHING_WRITTEN, sources: [] });
  });

  it('[TAX-12] [CL-IHM-18] refuses a stale row version with the type as it stands, rather than name the elements that another screen emptied meanwhile', async () => {
    await propose();
    const edited = await editElsewhere({ name: SHEET.name });
    const current = await typeOf(PROPOSAL);

    expect(edited.ok && current).toMatchObject({ datingRule: null, rowVersion: 2 });
    expect(await validate(PROPOSAL, { expectedVersion: 1 })).toStrictEqual({
      ok: false,
      error: { kind: 'changed_elsewhere', current },
    });
    expect(await typeOf(PROPOSAL)).toStrictEqual(current);
    expect(await writtenFor(PROPOSAL)).toStrictEqual({
      ...NOTHING_WRITTEN,
      journal: [{ messageKey: 'type_proposal_saved' }],
      sources: [],
    });
  });

  it('[TAX-12] counts as missing an element that the owner saved blank, which the proposal stores empty', async () => {
    await propose();
    await editElsewhere({ name: SHEET.name, definition: ' \t\n ' });

    expect(await validate(PROPOSAL, { expectedVersion: 2 })).toStrictEqual({
      ok: false,
      error: { kind: 'incomplete_sheet', missing: ELEMENTS.slice(1) },
    });
  });

  it('[TAX-10] [TAX-12] validates a proposal only, refused before its version, its sheet and its checklist are checked, and refuses a type that is gone', async () => {
    await insertEventType(db, { id: 'record-approach', status: 'validated' });
    await insertEventType(db, {
      id: 'player-conflict',
      status: 'rejected',
      rejectionReason: 'other',
      datingRule: null,
    });
    await insertEventType(db, {
      id: 'negative-record',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'No longer followed.',
    });
    const tried = [
      ['record-approach', {}],
      ['record-approach', { expectedVersion: 7 }],
      ['player-conflict', {}],
      ['player-conflict', { confirmed: [] }],
      ['negative-record', {}],
      ['negative-record', { confirmed: [] }],
      ['unknown-type', {}],
    ] as const;
    const refusals: unknown[] = [];

    for (const [typeId, validation] of tried) {
      refusals.push(await validate(typeId, validation));
    }

    expect(refusals).toStrictEqual([
      notProposed('validated'),
      notProposed('validated'),
      notProposed('rejected'),
      notProposed('rejected'),
      notProposed('withdrawn'),
      notProposed('withdrawn'),
      { ok: false, error: { kind: 'no_longer_exists' } },
    ]);
    expect(await writtenFor('player-conflict')).toStrictEqual({ ...NOTHING_WRITTEN, sources: [] });
  });

  /** Validates `typeId`, a complete research proposal, and gives the id of its version 1. */
  const versionIdOf = async (typeId: string) => {
    const validated = await validate(typeId);
    return validated.ok ? validated.value.version.id : 0;
  };
  const record = async (versionId: number, count: number) =>
    db.transaction(async (tx) => tested.recordProposedSupplements(tx, versionId, count));
  const countOf = async (typeId: string) => {
    const versions = await versionsOf(typeId);
    return versions.map((version) => version.supplementaryRequestsProposedCount);
  };

  describe('recordProposedSupplements', () => {
    it('[TAX-26] [TAX-20] adds each count to its own version, never to another', async () => {
      await propose();
      const versionId = await versionIdOf(PROPOSAL);
      await versionIdOf('media-storm');

      await record(versionId, 2);
      await record(versionId, 0);
      await record(versionId, 3);

      expect(await countOf(PROPOSAL)).toStrictEqual([5]);
      expect(await countOf('media-storm')).toStrictEqual([0]);
    });

    it('[TAX-26] refuses, as a bug, a negative or fractional count and an unknown version, the count staying', async () => {
      await propose();
      const versionId = await versionIdOf(PROPOSAL);
      await record(versionId, 1);

      await expect(record(versionId, -1)).rejects.toThrow(
        'A version cannot propose -1 more supplementary requests.',
      );
      await expect(record(versionId, 0.5)).rejects.toThrow(
        'A version cannot propose 0.5 more supplementary requests.',
      );
      await expect(record(versionId + 1, 1)).rejects.toThrow(
        `No version ${String(versionId + 1)} to record proposed supplements on.`,
      );
      expect(await countOf(PROPOSAL)).toStrictEqual([1]);
    });
  });
});
