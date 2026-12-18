import { isDeepStrictEqual } from 'node:util';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  recalculationJobs,
  typeSheetChanges,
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
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { resolveTypeId } from './queries';

import type { MergeCoverage, TypeMerge } from './merge';
import type { ModifiedSheet } from './modify';
import type { SheetContent } from './queries';
import type { EventTypeRow } from './types';
import type { ChecklistPoint } from './validate';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const PRESS_FRENZY = 'press-frenzy';
const TABLOID_COVER = 'tabloid-cover';
const OTHER_TYPE = 'locker-room-feud';
const FIRST_VERSION = 1;
const MERGE_VERSION = 2;

// The merged sheet as the owner wrote it, its name padded as a screen may send it.
const SHEET = {
  name: ' Press attention ',
  definition: 'Wide or hostile coverage of one player by the press in a short time.',
  inclusionCriteria: 'Three outlets or more write about the player within two days.',
  exclusionCriteria: 'The routine coverage of a game.',
  datingRule: 'The day of the first article.',
  genericExample: 'A player leads every sports page for two days.',
  documentationDifficulty: 'hard',
  coverageThreshold: { outlets: 3, days: 2 },
} as const satisfies ModifiedSheet;

// The content that the merged sheet saves.
const MERGED_CONTENT = {
  name: 'Press attention',
  definition: SHEET.definition,
  inclusionCriteria: SHEET.inclusionCriteria,
  exclusionCriteria: SHEET.exclusionCriteria,
  datingRule: SHEET.datingRule,
  knownInAdvance: false,
  genericExample: SHEET.genericExample,
  documentationDifficulty: 'hard',
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: 3,
  coverageThresholdDays: 2,
} as const satisfies SheetContent;

// The checklist of a research type, in the order of TAX-12.
const CHECKLIST: readonly ChecklistPoint[] = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];

const COVERS_UNION: MergeCoverage = { coversUnion: true, coversMore: false };

// Each event's type, sheet type, sheet version, mark and whether it is in a case after a
// merge: the survivor's two, the first in a case of its own, then the press frenzy's three,
// then the other type's.
const UNION_EVENTS = [
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, null, true],
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, 'to_requalify', false],
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, null, false],
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, null, false],
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, 'to_requalify', false],
  [OTHER_TYPE, OTHER_TYPE, FIRST_VERSION, null, false],
];
const REQUALIFIED_EVENTS = [
  [MEDIA_STORM, MEDIA_STORM, FIRST_VERSION, 'to_requalify', true],
  [MEDIA_STORM, MEDIA_STORM, FIRST_VERSION, 'to_requalify', false],
  [MEDIA_STORM, PRESS_FRENZY, FIRST_VERSION, 'to_requalify', false],
  [MEDIA_STORM, PRESS_FRENZY, FIRST_VERSION, 'to_requalify', false],
  [MEDIA_STORM, PRESS_FRENZY, FIRST_VERSION, 'to_requalify', false],
  [OTHER_TYPE, OTHER_TYPE, FIRST_VERSION, null, false],
];

// The same events once the tabloid cover, the press frenzy and the other type are merged into
// the survivor, with one more event, of the tabloid cover, at the end.
const THREE_MERGED_UNION = [
  ...UNION_EVENTS.slice(0, -1),
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, null, false],
  [MEDIA_STORM, MEDIA_STORM, MERGE_VERSION, null, false],
];
const THREE_MERGED_REQUALIFIED = [
  ...REQUALIFIED_EVENTS.slice(0, -1),
  [MEDIA_STORM, OTHER_TYPE, FIRST_VERSION, 'to_requalify', false],
  [MEDIA_STORM, TABLOID_COVER, FIRST_VERSION, 'to_requalify', false],
];

// A proposed type and one withdrawn by an earlier merge, with their statuses.
const NOT_VALIDATED = [
  ['rumor-mill', 'proposed'],
  ['old-feud', 'withdrawn'],
] as const;

/** The press frenzy, absorbed at the version `expectedVersion`. */
const frenzyAt = (expectedVersion: number) => ({ typeId: PRESS_FRENZY, expectedVersion });

/** A merge that absorbs `typeId` alone, at version 1. */
const absorbing = (typeId: string) => ({ absorbed: [{ typeId, expectedVersion: 1 }] });

/** A refusal with `error` that changed no row. */
const refused = (error: unknown) => ({ result: { ok: false, error }, changedTables: [] });

/** The module under test, over a fresh fake of the runtime cache that the wakes write. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_taxonomy_merge');
  return import('./merge');
}

/** The sheet content of a type as a history entry keeps it. */
function contentOf(type: EventTypeRow): SheetContent & { switchedOffCriterion: unknown } {
  return {
    name: type.name,
    definition: type.definition,
    inclusionCriteria: type.inclusionCriteria,
    exclusionCriteria: type.exclusionCriteria,
    datingRule: type.datingRule,
    knownInAdvance: type.knownInAdvance,
    genericExample: type.genericExample,
    documentationDifficulty: type.documentationDifficulty,
    cautionNotes: type.cautionNotes,
    isIntimateSubject: type.isIntimateSubject,
    coverageThresholdOutlets: type.coverageThresholdOutlets,
    coverageThresholdDays: type.coverageThresholdDays,
    switchedOffCriterion: type.switchedOffCriterion,
  };
}

describe('the merge of validated types', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let merge: Awaited<ReturnType<typeof load>>['merge'];
  let survivor: EventTypeRow;
  let frenzy: EventTypeRow;
  let feud: EventTypeRow;
  let playerId: string;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(START)));
    ({ merge } = await load());
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    ({ id: playerId } = await insertPlayer(db));
    survivor = await insertEventType(db, { switchedOffCriterion: 'opponent_strength' });
    frenzy = await insertEventType(db, { id: PRESS_FRENZY, name: 'Press frenzy' });
    feud = await insertEventType(db, { id: OTHER_TYPE, name: 'Locker room feud' });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The merge of the press frenzy into the media storm, `change` applied, in a transaction that commits. */
  const run = async (change: Partial<TypeMerge> = {}) =>
    db.transaction(async (tx) =>
      merge(tx, {
        survivor: { typeId: MEDIA_STORM, expectedVersion: survivor.rowVersion },
        absorbed: [{ typeId: PRESS_FRENZY, expectedVersion: frenzy.rowVersion }],
        sheet: SHEET,
        confirmed: CHECKLIST,
        coverage: COVERS_UNION,
        ...change,
      }),
    );

  /** A case of the player's events of `eventTypeId`, measured at no game. */
  async function insertCase(eventTypeId: string): Promise<number> {
    const [written] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId,
        origin: 'historical',
        status: 'not_measurable',
        statusReason: 'no_game_within_window',
        referenceInstantAt: new Date(START),
        referenceInstantOrigin: 'date_only',
      })
      .returning({ id: cases.id });
    if (written === undefined) {
      throw new Error('The case was not written.');
    }
    return written.id;
  }

  /**
   * The events of the scenario: two of the survivor, one in a case of the survivor, the other
   * marked to requalify by an earlier narrowing; three of the press frenzy, one in a case, one
   * dismissed, one marked; one of another type.
   */
  async function insertEvents(): Promise<void> {
    const ofFrenzy = { eventTypeId: PRESS_FRENZY, sheetEventTypeId: PRESS_FRENZY };
    const dismissal = { detectedStatus: 'dismissed', dismissalReason: 'old_fact' } as const;
    const marked = { typeLinkMark: 'to_requalify' } as const;
    const ownCaseId = await insertCase(MEDIA_STORM);
    await insertDetectedEvent(db, { playerId, overrides: { caseId: ownCaseId } });
    await insertDetectedEvent(db, { playerId, overrides: marked });
    const caseId = await insertCase(PRESS_FRENZY);
    await insertDetectedEvent(db, { playerId, overrides: { ...ofFrenzy, caseId } });
    await insertDetectedEvent(db, {
      playerId,
      overrides: { ...ofFrenzy, ...dismissal, dismissedAt: new Date(START) },
    });
    await insertDetectedEvent(db, { playerId, overrides: { ...ofFrenzy, ...marked } });
    await insertDetectedEvent(db, {
      playerId,
      overrides: { eventTypeId: OTHER_TYPE, sheetEventTypeId: OTHER_TYPE },
    });
  }

  /** Each event's type, qualification, mark and whether it is in a case, in the order of their identifiers. */
  async function eventLinks() {
    const rows = await db.select().from(events).orderBy(asc(events.id));
    return rows.map((row) => [
      row.eventTypeId,
      row.sheetEventTypeId,
      row.sheetVersionNumber,
      row.typeLinkMark,
      row.caseId !== null,
    ]);
  }

  /** Every row that a merge writes, in the order of their identifiers. */
  const written = async () => ({
    types: await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
    versions: await db.select().from(typeSheetVersions).orderBy(asc(typeSheetVersions.id)),
    history: await db.select().from(typeSheetChanges).orderBy(asc(typeSheetChanges.id)),
    transitions: await db
      .select()
      .from(eventTypeStatusChanges)
      .orderBy(asc(eventTypeStatusChanges.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
    jobs: await db.select().from(recalculationJobs),
    events: await db.select().from(events).orderBy(asc(events.id)),
  });

  async function typeOf(typeId: string): Promise<EventTypeRow | undefined> {
    const [type] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return type;
  }

  const versionsOf = async (typeId: string) =>
    db
      .select()
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.eventTypeId, typeId))
      .orderBy(asc(typeSheetVersions.versionNumber));

  /**
   * The request `change` gives, over the events of the scenario, while the caller commits:
   * its result, and the tables whose rows changed.
   */
  async function attempt(change: Partial<TypeMerge>) {
    await insertEvents();
    const before = await written();
    const result = await run(change);
    const after = await written();
    const tables = Object.keys(before).filter(
      (table) => !isDeepStrictEqual(Reflect.get(before, table), Reflect.get(after, table)),
    );
    return { result, changedTables: tables };
  }

  it('[TAX-27] [TAX-21] [CL-TAX-08] saves the merged sheet as the next version of the survivor and withdraws the absorbed type as merged into it, its events taking the merge version', async () => {
    await insertEvents();

    const merged = await run();

    const after = await typeOf(MEDIA_STORM);
    const [, version] = await versionsOf(MEDIA_STORM);
    expect(after).toStrictEqual({
      ...survivor,
      ...MERGED_CONTENT,
      switchedOffCriterion: 'opponent_strength',
      currentVersionNumber: MERGE_VERSION,
      rowVersion: survivor.rowVersion + 1,
    });
    expect(merged).toStrictEqual({
      ok: true,
      value: {
        survivor: after,
        version: { id: version?.id, versionNumber: MERGE_VERSION },
        survivorVersionBeforeMerge: FIRST_VERSION,
        absorbedTypeIds: [PRESS_FRENZY],
        movedEvents: 3,
        markedToRequalify: 0,
      },
    });
    expect(version).toMatchObject({
      versionNumber: MERGE_VERSION,
      createdAt: new Date(START),
      kind: 'merge',
      substantiveScope: null,
      mergeCoversUnion: true,
      isBroadening: false,
      reason: null,
      content: MERGED_CONTENT,
    });
    const { history, transitions, journal, jobs } = await written();
    const absorbedVersions = await versionsOf(PRESS_FRENZY);
    expect({
      history,
      absorbed: await typeOf(PRESS_FRENZY),
      absorbedVersions: absorbedVersions.map((row) => row.versionNumber),
      transitions,
      journal: journal.map((row) => [row.messageKey, row.eventTypeId]),
      jobs,
      events: await eventLinks(),
    }).toMatchObject({
      history: [
        {
          eventTypeId: MEDIA_STORM,
          changedAt: new Date(START),
          changeKind: 'substantive',
          substantiveScope: null,
          reason: null,
          contentBefore: contentOf(survivor),
          contentAfter: { ...MERGED_CONTENT, switchedOffCriterion: 'opponent_strength' },
          resultingVersionNumber: MERGE_VERSION,
        },
      ],
      absorbed: {
        ...frenzy,
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        withdrawalReason: null,
        mergedIntoTypeId: MEDIA_STORM,
        rowVersion: frenzy.rowVersion + 1,
      },
      absorbedVersions: [FIRST_VERSION],
      transitions: [
        {
          eventTypeId: PRESS_FRENZY,
          changedAt: new Date(START),
          fromStatus: 'validated',
          toStatus: 'withdrawn',
        },
      ],
      journal: [['types_merged', MEDIA_STORM]],
      jobs: [{ scope: 'full', cause: 'taxonomy_changed', playerIds: null, eventTypeIds: null }],
      events: UNION_EVENTS,
    });
  });

  it.each([
    { coversUnion: true, coversMore: false, links: UNION_EVENTS, marked: 0 },
    { coversUnion: true, coversMore: true, links: UNION_EVENTS, marked: 0 },
    { coversUnion: false, coversMore: false, links: REQUALIFIED_EVENTS, marked: 3 },
    { coversUnion: false, coversMore: true, links: REQUALIFIED_EVENTS, marked: 3 },
  ])(
    '[TAX-27] [TAX-24] [TAX-25] [CL-TAX-07] [CL-TAX-08] [CL-TAX-09] records the two answers as given, covers union $coversUnion and covers more $coversMore, and stamps or marks every event of the survivor',
    async ({ coversUnion, coversMore, links, marked }) => {
      await insertEvents();

      const merged = await run({ coverage: { coversUnion, coversMore } });

      expect(merged).toMatchObject({
        ok: true,
        value: { movedEvents: 3, markedToRequalify: marked },
      });
      const [, version] = await versionsOf(MEDIA_STORM);
      expect(version).toMatchObject({
        kind: 'merge',
        substantiveScope: null,
        mergeCoversUnion: coversUnion,
        isBroadening: coversMore,
        reason: null,
      });
      expect(await eventLinks()).toStrictEqual(links);
    },
  );

  it.each([
    { coverage: COVERS_UNION, links: THREE_MERGED_UNION, marked: 0 },
    {
      coverage: { coversUnion: false, coversMore: false },
      links: THREE_MERGED_REQUALIFIED,
      marked: 5,
    },
  ])(
    '[TAX-27] [TAX-28] [CL-TAX-08] merges three types into a fourth, union covered $coverage.coversUnion, moving the events of each absorbed type, with one journal entry and one transition each, and an import then resolves an absorbed identifier to the survivor',
    async ({ coverage, links, marked }) => {
      const cover = await insertEventType(db, { id: TABLOID_COVER, name: 'Tabloid cover' });
      const merging = new Set([MEDIA_STORM, OTHER_TYPE, PRESS_FRENZY, TABLOID_COVER]);
      await insertEvents();
      await insertDetectedEvent(db, {
        playerId,
        overrides: { eventTypeId: TABLOID_COVER, sheetEventTypeId: TABLOID_COVER },
      });

      const merged = await run({
        absorbed: [
          { typeId: TABLOID_COVER, expectedVersion: cover.rowVersion },
          { typeId: PRESS_FRENZY, expectedVersion: frenzy.rowVersion },
          { typeId: OTHER_TYPE, expectedVersion: feud.rowVersion },
        ],
        coverage,
      });

      expect({ merged, links: await eventLinks() }).toMatchObject({
        merged: {
          ok: true,
          value: {
            absorbedTypeIds: [TABLOID_COVER, PRESS_FRENZY, OTHER_TYPE],
            movedEvents: 5,
            markedToRequalify: marked,
          },
        },
        links,
      });
      const { types, transitions, journal } = await written();
      expect(
        types
          .filter((type) => merging.has(type.id))
          .map((type) => [type.id, type.status, type.mergedIntoTypeId]),
      ).toStrictEqual([
        [OTHER_TYPE, 'withdrawn', MEDIA_STORM],
        [MEDIA_STORM, 'validated', null],
        [PRESS_FRENZY, 'withdrawn', MEDIA_STORM],
        [TABLOID_COVER, 'withdrawn', MEDIA_STORM],
      ]);
      expect(transitions.map((row) => [row.eventTypeId, row.toStatus])).toStrictEqual([
        [TABLOID_COVER, 'withdrawn'],
        [PRESS_FRENZY, 'withdrawn'],
        [OTHER_TYPE, 'withdrawn'],
      ]);
      expect(journal.map((row) => [row.messageKey, row.eventTypeId])).toStrictEqual([
        ['types_merged', MEDIA_STORM],
        ['types_merged', MEDIA_STORM],
        ['types_merged', MEDIA_STORM],
      ]);
      await expect(resolveTypeId(db, TABLOID_COVER)).resolves.toStrictEqual({
        kind: 'merged',
        typeId: TABLOID_COVER,
        survivor: { id: MEDIA_STORM, name: 'Press attention' },
      });
    },
  );

  it('[TAX-27] refuses a merge without an absorbed type, with the survivor among the absorbed, or with a type given twice, and writes nothing', async () => {
    await expect(attempt({ absorbed: [] })).resolves.toStrictEqual(
      refused({ kind: 'no_absorbed_type' }),
    );
    await expect(
      attempt({ absorbed: [frenzyAt(1), { typeId: MEDIA_STORM, expectedVersion: 1 }] }),
    ).resolves.toStrictEqual(refused({ kind: 'survivor_absorbed' }));
    await expect(attempt({ absorbed: [frenzyAt(1), frenzyAt(1)] })).resolves.toStrictEqual(
      refused({ kind: 'type_given_twice', typeId: PRESS_FRENZY }),
    );
  });

  it('[TAX-27] [CL-TAX-20] refuses a type that is gone, one that is not validated and a calendar-derived one, and writes nothing', async () => {
    await insertEventType(db, { id: 'rumor-mill', name: 'Rumor mill', status: 'proposed' });
    await insertEventType(db, {
      id: 'old-feud',
      name: 'Old feud',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: OTHER_TYPE,
    });
    await insertCalendarType(db);

    await expect(attempt(absorbing('unknown-type'))).resolves.toStrictEqual(
      refused({ kind: 'no_longer_exists', typeId: 'unknown-type' }),
    );
    for (const [typeId, status] of NOT_VALIDATED) {
      const notValidated = refused({ kind: 'not_validated', typeId, status });
      await expect(attempt(absorbing(typeId))).resolves.toStrictEqual(notValidated);
      // A survivor that is not validated is refused too, though sent at its current version.
      const asSurvivor = { survivor: { typeId, expectedVersion: 1 } };
      await expect(attempt(asSurvivor)).resolves.toStrictEqual(notValidated);
    }
    await expect(attempt(absorbing(BIRTHDAY))).resolves.toStrictEqual(
      refused({ kind: 'calendar_derived', typeId: BIRTHDAY }),
    );
    await expect(
      attempt({ survivor: { typeId: BIRTHDAY, expectedVersion: 1 } }),
    ).resolves.toStrictEqual(refused({ kind: 'calendar_derived', typeId: BIRTHDAY }));
  });

  it('[TAX-27] [CL-IHM-18] refuses a stale version of the survivor or of an absorbed type with that type as it now stands, before judging the merged sheet, and writes nothing', async () => {
    const unjudged = { sheet: { ...SHEET, name: ' ' }, confirmed: [] };
    const staleSurvivor = { typeId: MEDIA_STORM, expectedVersion: survivor.rowVersion + 1 };

    await expect(attempt({ ...unjudged, survivor: staleSurvivor })).resolves.toStrictEqual(
      refused({ kind: 'changed_elsewhere', current: survivor }),
    );
    await expect(
      attempt({ ...unjudged, absorbed: [frenzyAt(frenzy.rowVersion + 1)] }),
    ).resolves.toStrictEqual(refused({ kind: 'changed_elsewhere', current: frenzy }));
    // A sheet whose only fault is a missing element is not judged either, whichever type is stale.
    const incomplete = { sheet: { ...SHEET, definition: '' } };
    await expect(attempt({ ...incomplete, survivor: staleSurvivor })).resolves.toStrictEqual(
      refused({ kind: 'changed_elsewhere', current: survivor }),
    );
    await expect(
      attempt({
        ...incomplete,
        absorbed: [
          frenzyAt(frenzy.rowVersion),
          { typeId: OTHER_TYPE, expectedVersion: feud.rowVersion + 1 },
        ],
      }),
    ).resolves.toStrictEqual(refused({ kind: 'changed_elsewhere', current: feud }));
    // A type that is gone is refused before a stale version of the survivor.
    await expect(
      attempt({ survivor: staleSurvivor, ...absorbing('unknown-type') }),
    ).resolves.toStrictEqual(refused({ kind: 'no_longer_exists', typeId: 'unknown-type' }));
  });

  it('[TAX-27] [TAX-01] refuses a merged sheet field by field, then for an empty element of TAX-01, and writes nothing', async () => {
    await expect(
      attempt({ sheet: { ...SHEET, name: ' ', definition: '' } }),
    ).resolves.toStrictEqual(refused({ kind: 'invalid_fields', fields: { name: 'required' } }));
    await expect(
      attempt({ sheet: { ...SHEET, coverageThreshold: { outlets: 11, days: 2 } } }),
    ).resolves.toStrictEqual(
      refused({ kind: 'invalid_fields', fields: { coverageThreshold: 'out_of_range' } }),
    );
    await expect(
      attempt({ sheet: { ...SHEET, definition: '', datingRule: '  ' }, confirmed: [] }),
    ).resolves.toStrictEqual(
      refused({ kind: 'incomplete_sheet', missing: ['definition', 'datingRule'] }),
    );
  });

  it('[TAX-27] [TAX-12] refuses a merged sheet whose checklist the owner did not confirm whole, naming each point left, and writes nothing', async () => {
    const withSchedule = CHECKLIST.map((point) =>
      point === 'dating_press' ? 'dating_schedule' : point,
    );

    await expect(
      attempt({ confirmed: withSchedule.filter((point) => point !== 'no_real_person') }),
    ).resolves.toStrictEqual(
      refused({ kind: 'unconfirmed_points', unconfirmed: ['dating_press', 'no_real_person'] }),
    );
  });
});
