import { and, asc, count, desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  journalEntries,
  parameterChanges,
  parameterOverrides,
  recalculationJobs,
  typeSheetChanges,
  typeSheetVersions,
} from '@/lib/db';
import { lastCalculationChange } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType, MEDIA_STORM } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { setSwitchedOffCriterion } from './criterion-switch';
import { createProposal } from './proposals';
import { sheetHistory } from './type-detail';

import type { CriterionSwitch } from './criterion-switch';
import type { SheetContent } from './queries';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const FIRST_VERSION = 1;
const SECOND_VERSION = 2;
const CO_OCCURRING_PARAM = 'sensitivity.coOccurringCasesDoubtful';
const SWITCH_KEY = 'taxonomy.switchedOffCriterion';
const ROLLED_BACK = new Error('The caller rolls its transaction back.');

// The media storm as the factory validates it, in version 1.
const STORM_SHEET = {
  name: 'Media storm',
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
} as const satisfies SheetContent;

// What a full recalculation after a change of parameter records (SEN-34, SEN-37).
// The three changes of the replacement test, from what the type held to what it holds.
const CHANGES = [
  [null, 'injury_return'],
  ['injury_return', 'opponent_strength'],
  ['opponent_strength', null],
];
const FULL_RECALCULATION = { scope: 'full', cause: 'parameter_change', status: 'pending' };

describe('the criterion switched off for a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(START)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `criterion` for `typeId` in a transaction of its own, from the first version by default. */
  const save = async (
    criterion: CriterionSwitch['criterion'],
    { typeId = MEDIA_STORM, expectedVersion = FIRST_VERSION } = {},
  ) =>
    db.transaction(async (tx) =>
      setSwitchedOffCriterion(tx, typeId, { criterion, expectedVersion }),
    );

  const allowCoOccurring = async () =>
    db.insert(parameterOverrides).values({
      parameterKey: CO_OCCURRING_PARAM,
      value: true,
      changedAt: new Date(START),
    });

  const typeOf = async (typeId = MEDIA_STORM) => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return row;
  };

  /** The identifier of the journal entry of the last change of the media storm's switch. */
  const journalIdOf = async () => {
    const [entry] = await db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.messageKey, 'criterion_switch_changed'),
          eq(journalEntries.eventTypeId, MEDIA_STORM),
        ),
      )
      .orderBy(desc(journalEntries.id))
      .limit(1);
    return entry?.id;
  };

  /** Creates a proposal that the test expects to be accepted. */
  const propose = async (name: string) => {
    const created = await db.transaction(async (tx) =>
      createProposal(tx, 'exploration', {
        name,
        definition: STORM_SHEET.definition,
        inclusionCriteria: STORM_SHEET.inclusionCriteria,
        exclusionCriteria: STORM_SHEET.exclusionCriteria,
        datingRule: STORM_SHEET.datingRule,
        genericExample: STORM_SHEET.genericExample,
        documentationDifficulty: STORM_SHEET.documentationDifficulty,
      }),
    );
    if (!created.ok) {
      throw new Error(`The proposal was refused: ${JSON.stringify(created.error)}`);
    }
    return created.value;
  };

  /** Everything that a change of the switch writes, besides the type itself. */
  const written = async () => ({
    history: await db
      .select({
        eventTypeId: typeSheetChanges.eventTypeId,
        changedAt: typeSheetChanges.changedAt,
        changeKind: typeSheetChanges.changeKind,
        substantiveScope: typeSheetChanges.substantiveScope,
        reason: typeSheetChanges.reason,
        contentBefore: typeSheetChanges.contentBefore,
        contentAfter: typeSheetChanges.contentAfter,
        resultingVersionNumber: typeSheetChanges.resultingVersionNumber,
      })
      .from(typeSheetChanges)
      .orderBy(asc(typeSheetChanges.id)),
    versions: await db
      .select({ total: count() })
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.eventTypeId, MEDIA_STORM)),
    journal: await db
      .select({ messageKey: journalEntries.messageKey })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.messageKey, 'criterion_switch_changed'),
          eq(journalEntries.eventTypeId, MEDIA_STORM),
        ),
      ),
    parameterChanges: await db
      .select({
        parameterKey: parameterChanges.parameterKey,
        changedAt: parameterChanges.changedAt,
        oldValue: parameterChanges.oldValue,
        newValue: parameterChanges.newValue,
        affectsCalculations: parameterChanges.affectsCalculations,
        journalEntryId: parameterChanges.journalEntryId,
      })
      .from(parameterChanges),
    jobs: await db
      .select({
        scope: recalculationJobs.scope,
        cause: recalculationJobs.cause,
        status: recalculationJobs.status,
      })
      .from(recalculationJobs),
  });

  const NOTHING_WRITTEN = {
    history: [],
    versions: [{ total: FIRST_VERSION }],
    journal: [],
    parameterChanges: [],
    jobs: [],
  };

  it('[CL-TAX-17] [TAX-21] [SEN-37] switches a criterion off, writing a history entry without a version, a journal entry, the date of the last calculation change and a full recalculation', async () => {
    const saved = await save('playing_time_too_low');

    const type = await typeOf();
    const after = await written();
    const journalEntryId = await journalIdOf();
    expect(saved).toStrictEqual({ ok: true, value: { type, changed: true } });
    expect(type).toMatchObject({
      ...STORM_SHEET,
      switchedOffCriterion: 'playing_time_too_low',
      currentVersionNumber: FIRST_VERSION,
      rowVersion: SECOND_VERSION,
    });
    expect(after).toStrictEqual({
      history: [
        {
          eventTypeId: MEDIA_STORM,
          changedAt: new Date(START),
          changeKind: 'criterion_switch',
          substantiveScope: null,
          reason: null,
          contentBefore: { ...STORM_SHEET, switchedOffCriterion: null },
          contentAfter: { ...STORM_SHEET, switchedOffCriterion: 'playing_time_too_low' },
          resultingVersionNumber: null,
        },
      ],
      versions: [{ total: FIRST_VERSION }],
      journal: [{ messageKey: 'criterion_switch_changed' }],
      parameterChanges: [
        {
          parameterKey: SWITCH_KEY,
          changedAt: new Date(START),
          oldValue: null,
          newValue: 'playing_time_too_low',
          affectsCalculations: true,
          journalEntryId,
        },
      ],
      jobs: [FULL_RECALCULATION],
    });
  });

  it('[CL-TRV-17] [IHM-51] moves the date of the last change that affects calculations to the change, linked to its journal entry', async () => {
    await save('unusual_stakes');

    expect(await lastCalculationChange(db)).toStrictEqual({
      changedAt: START,
      journalEntryId: await journalIdOf(),
    });
  });

  it.each([
    ['SEN-12', 'playing_time_too_low'],
    ['SEN-13', 'injury_return'],
    ['SEN-14', 'unusual_stakes'],
    ['SEN-15', 'opponent_strength'],
  ] as const)('[CL-TAX-17] switches off the criterion %s', async (_, criterion) => {
    const saved = await save(criterion);

    expect(saved).toMatchObject({ ok: true, value: { changed: true } });
    expect(await typeOf()).toMatchObject({ switchedOffCriterion: criterion });
  });

  it('[CL-TAX-17] replaces the criterion held by another, then by none, recording each change from what it held to what it holds', async () => {
    await save('injury_return');
    const replaced = await save('opponent_strength', { expectedVersion: SECOND_VERSION });
    const cleared = await save(null, { expectedVersion: SECOND_VERSION + 1 });

    const history = await sheetHistory(db, MEDIA_STORM);
    const after = await written();
    expect([replaced.ok, cleared.ok]).toStrictEqual([true, true]);
    expect(await typeOf()).toMatchObject({ switchedOffCriterion: null, rowVersion: 4 });
    expect(
      history.map((entry) => [entry.before.switchedOffCriterion, entry.after.switchedOffCriterion]),
    ).toStrictEqual(CHANGES);
    expect(
      after.parameterChanges.map((change) => [change.oldValue, change.newValue]),
    ).toStrictEqual(CHANGES);
    expect(after.jobs).toStrictEqual([FULL_RECALCULATION, FULL_RECALCULATION, FULL_RECALCULATION]);
  });

  it.each([null, 'injury_return'] as const)(
    '[CL-TAX-17] [CL-IHM-18] changes nothing when the type holds %s already at the version shown, and refuses a stale save of it',
    async (held) => {
      await db
        .update(eventTypes)
        .set({ switchedOffCriterion: held })
        .where(eq(eventTypes.id, MEDIA_STORM));
      const before = await typeOf();

      const saved = await save(held);
      const stale = await save(held, { expectedVersion: SECOND_VERSION });

      expect(saved).toStrictEqual({ ok: true, value: { type: before, changed: false } });
      expect(stale).toStrictEqual({
        ok: false,
        error: { kind: 'changed_elsewhere', current: before },
      });
      expect(await typeOf()).toStrictEqual(before);
      expect(await written()).toStrictEqual(NOTHING_WRITTEN);
    },
  );

  it('[CL-IHM-18] refuses a stale version with the type as it now stands, before it asks whether co-occurring cases are offered, and writes nothing', async () => {
    await save('injury_return');
    const current = await typeOf();

    // Co-occurring cases, whose parameter is off, are refused as not offered at the version shown.
    for (const criterion of ['unusual_stakes', 'co_occurring'] as const) {
      expect(await save(criterion)).toStrictEqual({
        ok: false,
        error: { kind: 'changed_elsewhere', current },
      });
    }
    expect(current).toMatchObject({
      switchedOffCriterion: 'injury_return',
      rowVersion: SECOND_VERSION,
    });
    expect(await written()).toMatchObject({
      history: [{}],
      journal: [{}],
      parameterChanges: [{}],
      jobs: [{}],
    });
  });

  it('[CL-IHM-19] refuses a type that is gone', async () => {
    expect(await save('injury_return', { typeId: 'no-such-type' })).toStrictEqual({
      ok: false,
      error: { kind: 'no_longer_exists' },
    });
    expect(await written()).toStrictEqual(NOTHING_WRITTEN);
  });

  it.each([
    ['proposed', {}],
    ['rejected', { rejectionReason: 'not_clean' }],
  ] as const)('[CL-TAX-17] refuses a type that is %s', async (status, columns) => {
    await insertEventType(db, { id: 'pair-brawl', name: 'Pair brawl', status, ...columns });

    const refused = await save('injury_return', { typeId: 'pair-brawl' });

    expect(refused).toStrictEqual({ ok: false, error: { kind: 'not_validated', status } });
    expect(await typeOf('pair-brawl')).toMatchObject({ switchedOffCriterion: null, rowVersion: 1 });
    expect(await written()).toStrictEqual(NOTHING_WRITTEN);
  });

  it('[CL-TAX-17] [SEN-06] offers co-occurring cases only while their parameter is on', async () => {
    const refused = await save('co_occurring');
    const refusedWrites = await written();
    await allowCoOccurring();
    const allowed = await save('co_occurring');

    expect(refused).toStrictEqual({ ok: false, error: { kind: 'not_offered' } });
    expect(refusedWrites).toStrictEqual(NOTHING_WRITTEN);
    expect(allowed).toMatchObject({ ok: true, value: { changed: true } });
    expect(await typeOf()).toMatchObject({ switchedOffCriterion: 'co_occurring' });
  });

  it('[CL-TAX-17] [CL-SEN-13] keeps co-occurring cases switched off when the parameter is off, lets the owner switch them off for none, and refuses them anew', async () => {
    await db
      .update(eventTypes)
      .set({ switchedOffCriterion: 'co_occurring' })
      .where(eq(eventTypes.id, MEDIA_STORM));

    const kept = await save('co_occurring');
    const cleared = await save(null);
    const again = await save('co_occurring', { expectedVersion: SECOND_VERSION });

    expect(kept).toMatchObject({ ok: true, value: { changed: false } });
    expect(cleared).toMatchObject({ ok: true, value: { changed: true } });
    expect(again).toStrictEqual({ ok: false, error: { kind: 'not_offered' } });
    expect(await typeOf()).toMatchObject({ switchedOffCriterion: null });
  });

  it('[CL-TAX-17] starts a type created as a proposal and then validated with no criterion switched off', async () => {
    const created = await propose('Pair brawl');
    await db
      .update(eventTypes)
      .set({ status: 'validated', currentVersionNumber: FIRST_VERSION })
      .where(eq(eventTypes.id, created.id));
    const validated = await typeOf(created.id);

    const saved = await save('injury_return', { typeId: created.id });

    expect(validated).toMatchObject({ switchedOffCriterion: null });
    expect(saved).toMatchObject({ ok: true, value: { changed: true } });
    expect(await typeOf(created.id)).toMatchObject({ switchedOffCriterion: 'injury_return' });
  });

  it('[CL-TAX-17] writes everything in the transaction of the caller, so that a rollback leaves nothing', async () => {
    await expect(
      db.transaction(async (tx) => {
        await setSwitchedOffCriterion(tx, MEDIA_STORM, {
          criterion: 'injury_return',
          expectedVersion: FIRST_VERSION,
        });
        throw ROLLED_BACK;
      }),
    ).rejects.toBe(ROLLED_BACK);

    expect(await typeOf()).toMatchObject({ switchedOffCriterion: null, rowVersion: FIRST_VERSION });
    expect(await written()).toStrictEqual(NOTHING_WRITTEN);
  });
});
