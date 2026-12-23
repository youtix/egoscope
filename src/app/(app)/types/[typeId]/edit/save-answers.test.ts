import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';

import {
  currentSheetOf,
  qualificationErrors,
  refusedState,
  saveTarget,
  sheetParseErrors,
  unknownTarget,
  withDatabase,
} from './save-answers';

import type { CurrentSheet, EditState } from './schema';
import type { Database, getDb } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

const TYPE_ID = 'bench-dispute';
const CURRENT: CurrentSheet = [['Name', 'Bench dispute']];
// What a form carries on from its last state, which a refusal keeps whole: its version, the
// sheet shown as changed elsewhere, until a save succeeds, and the preset.
const CARRIED = { version: 3, current: CURRENT, preset: 'formal' } as const;
const RELOAD = 'reload the screen to see it as it stands.';
const CHOOSE_LISTED = 'Choose one of the values in the list.';

describe('the target of a save', () => {
  it('[CL-IHM-18] [TAX-22] carries on the version that the form holds, the sheet shown as changed elsewhere and the preset', () => {
    expect([
      saveTarget(TYPE_ID, { version: 3 }),
      saveTarget(TYPE_ID, {
        version: 7,
        current: CURRENT,
        preset: 'substantive',
        message: 'Not carried on.',
        errors: { name: 'Nor this.' },
      }),
    ]).toStrictEqual([
      { typeId: TYPE_ID, carried: { version: 3 } },
      { typeId: TYPE_ID, carried: { version: 7, current: CURRENT, preset: 'substantive' } },
    ]);
  });

  it.each([
    [42, { version: 3 }],
    [TYPE_ID, {}],
    [TYPE_ID, { version: -1 }],
    [TYPE_ID, { version: 2.5 }],
    [TYPE_ID, { version: '3' }],
    [TYPE_ID, { version: 2 ** 31 }],
    [TYPE_ID, { version: 3, current: [['Name']] }],
    [TYPE_ID, { version: 3, preset: 'cosmetic' }],
    [TYPE_ID, null],
  ])(
    '[CL-IHM-18] refuses a type or a last state that no screen gives: %j, %j',
    (typeId, previous) => {
      expect(saveTarget(typeId, previous)).toBeNull();
    },
  );

  it('[CL-IHM-19] answers it with a version that no type holds, so that no later save of that form goes through', () => {
    expect(unknownTarget()).toStrictEqual({
      version: 0,
      message: 'This type no longer exists, so nothing was saved: go back to the list of types.',
    });
  });
});

describe('the answer to a refused save', () => {
  it.each([
    ['not_proposed', 'validated', `This type is now Validated, so nothing was saved: ${RELOAD}`],
    ['not_validated', 'withdrawn', `This type is now Withdrawn, so nothing was saved: ${RELOAD}`],
  ] as const)(
    '[CL-IHM-18] says that a type %s meanwhile changed state, written by its label, and carries the rest on',
    (kind, status, message) => {
      expect(refusedState({ kind, status }, CARRIED)).toStrictEqual({
        ...CARRIED,
        message,
      });
    },
  );

  it('[CL-IHM-19] says that a type gone meanwhile was not saved, and where to go', () => {
    expect(refusedState({ kind: 'no_longer_exists' }, CARRIED)).toStrictEqual({
      ...CARRIED,
      message: 'This type no longer exists, so nothing was saved: go back to the list of types.',
    });
  });

  it('[TAX-22] says that a preset no longer holds, carrying on the sheet shown as changed elsewhere', () => {
    expect(refusedState({ kind: 'preset_changed' }, CARRIED)).toStrictEqual({
      ...CARRIED,
      message:
        'The sheet changed since the kind of change was preset, so nothing was saved: check the new preset, then save again.',
    });
  });

  it('[TRV-14] says that nothing was saved when the database is out of reach', () => {
    expect(refusedState({ kind: 'database-not-configured' }, CARRIED)).toStrictEqual({
      ...CARRIED,
      message: 'Nothing was saved because the server cannot be reached: try again later.',
    });
  });

  it('[TAX-01] [TAX-21] [DSN-10] gives each field its error, the sheet in its order then the reason', () => {
    const state = refusedState(
      {
        kind: 'invalid_fields',
        fields: { reason: 'required', definition: 'required', name: 'required' },
      },
      CARRIED,
    );

    expect(state).toStrictEqual({
      ...CARRIED,
      errors: {
        name: 'Enter a name for the type.',
        definition: 'Definition is needed for a validated type: fill it in.',
        reason: 'Enter the reason for the change.',
      },
    });
    expect(Object.keys(state.errors ?? {})).toStrictEqual(['name', 'definition', 'reason']);
  });

  it('[TAX-21] [DSN-20] [DSN-21] writes each rule that the reason breaks, the counts by formatCount', () => {
    const state = refusedState(
      {
        kind: 'invalid_fields',
        fields: {
          reason: [
            { kind: 'too_long', length: 1204, maxLength: 1000 },
            { kind: 'quotation_mark', character: '«' },
          ],
        },
      },
      CARRIED,
    );

    expect(state.errors).toStrictEqual({
      reason:
        'The reason has 1,204 characters, more than the maximum of 1,000: shorten it. ' +
        'The reason contains a quotation mark («): remove it.',
    });
  });

  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] names the threshold and the criterion that a proposal cannot take', () => {
    expect(
      refusedState(
        {
          kind: 'invalid_fields',
          fields: { coverageThreshold: 'out_of_range', switchedOffCriterion: 'not_offered' },
        },
        CARRIED,
      ).errors,
    ).toStrictEqual({
      coverageThresholdOutlets:
        'Give the coverage threshold in whole numbers, 2 to 10 outlets within 1 to 7 days, or leave both empty.',
      switchedOffCriterion:
        'Co-occurring cases are not counted as doubtful at the moment, so they cannot be switched off: choose another criterion or none.',
    });
  });
});

describe('the errors of a form that no screen sends', () => {
  it('[TAX-01] names the choice of the sheet outside its list', () => {
    expect(
      sheetParseErrors({ kind: 'unknown_choice', fields: ['documentationDifficulty'] }),
    ).toStrictEqual({ documentationDifficulty: CHOOSE_LISTED });
  });

  it('[TAX-22] asks for the scope of a substantive change, and refuses a choice outside its list', () => {
    expect(qualificationErrors({ field: 'scope', problem: 'required' })).toStrictEqual({
      scope: 'Choose whether the substantive change broadens the type, narrows it or both.',
    });
    expect(
      qualificationErrors({ field: 'qualification', problem: 'unknown_choice' }),
    ).toStrictEqual({ qualification: CHOOSE_LISTED });
  });
});

describe('the database of a save', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const target = { typeId: TYPE_ID, carried: CARRIED } as const;
  const SAVED: EditState = { version: 4, result: { kind: 'formal_change', typeId: TYPE_ID } };

  it('[TRV-14] runs the step on the database that the server holds', async () => {
    const { db, close } = await createTestDatabase();
    onTestFinished(close);
    harness.getDb.mockResolvedValue({ ok: true, db });
    const step = vi.fn<(db: Database) => Promise<EditState>>().mockResolvedValue(SAVED);

    await expect(withDatabase(target, step)).resolves.toStrictEqual(SAVED);
    expect(step).toHaveBeenCalledExactlyOnceWith(db);
  });

  it('[TRV-14] says that nothing was saved on a server without a database, and runs no step', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const step = vi.fn<(db: Database) => Promise<EditState>>().mockResolvedValue(SAVED);

    await expect(withDatabase(target, step)).resolves.toStrictEqual({
      ...CARRIED,
      message: 'Nothing was saved because the server cannot be reached: try again later.',
    });
    expect(step).not.toHaveBeenCalled();
  });
});

describe('the sheet as it now stands', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-IHM-18] [CL-TAX-14] [CL-TAX-17] writes out every fact in the order of the form, an empty one as none', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const row = await insertEventType(database.db, {
      id: TYPE_ID,
      name: 'Bench dispute',
      status: 'proposed',
      definition: null,
      cautionNotes: '  ',
      knownInAdvance: true,
      isIntimateSubject: false,
      documentationDifficulty: null,
      coverageThresholdOutlets: 10,
      coverageThresholdDays: 2,
      switchedOffCriterion: 'co_occurring',
    });

    expect(currentSheetOf(row)).toStrictEqual([
      ['Name', 'Bench dispute'],
      ['Definition', 'None'],
      ['Inclusion criteria', 'Three outlets or more write about the player within two days.'],
      ['Exclusion criteria', 'The routine coverage of a game.'],
      ['Dating rule', 'The day of the first article.'],
      ['Known in advance', 'Yes'],
      ['Example', 'A player leads every sports page for two days.'],
      ['Documentation difficulty', 'None'],
      ['Caution notes', 'None'],
      ['Intimate subject', 'No'],
      ['Coverage threshold, outlets', '10'],
      ['Coverage threshold, days', '2'],
      ['Criterion switched off', 'Co-occurring'],
    ]);
  });

  it('[CL-IHM-18] writes out the difficulty, and a mark, a threshold or a criterion that the sheet does not have', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const row = await insertEventType(database.db, {
      id: TYPE_ID,
      name: 'Bench dispute',
      documentationDifficulty: 'hard',
      isIntimateSubject: true,
    });

    expect(currentSheetOf(row).slice(5)).toStrictEqual([
      ['Known in advance', 'No'],
      ['Example', 'A player leads every sports page for two days.'],
      ['Documentation difficulty', 'Hard'],
      ['Caution notes', 'None'],
      ['Intimate subject', 'Yes'],
      ['Coverage threshold, outlets', 'None'],
      ['Coverage threshold, days', 'None'],
      ['Criterion switched off', 'None'],
    ]);
  });

  it('[CL-IHM-18] answers a stale save with the version and the sheet of the row, in place of the sheet shown before, keeping the preset', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const row = await insertEventType(database.db, {
      id: TYPE_ID,
      name: 'Bench quarrel',
      rowVersion: 8,
    });

    const state = refusedState({ kind: 'changed_elsewhere', current: row }, CARRIED);

    expect(state).toStrictEqual({ version: 8, current: currentSheetOf(row), preset: 'formal' });
    expect(state.current?.[0]).toStrictEqual(['Name', 'Bench quarrel']);
  });
});
