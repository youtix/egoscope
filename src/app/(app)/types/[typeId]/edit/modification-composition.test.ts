import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, typeSheetVersions } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { judgedModification, presetOf, resultOf } from './modification-composition';

import type { QualifiedStep } from './modification-composition';
import type { Database } from '@/lib/db';
import type { ModificationKind, ModifiedSheet, Qualification } from '@/lib/taxonomy';

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const TYPE_ID = 'practice-walkout';
const PERIODS = [{ eventTypeId: TYPE_ID, startOn: '2023-10-24', endOn: '2026-11-08' }];
const PLAYERS = ['Ansel Varrow', 'Bram Oxcart', 'Corin Dastrel'];
const WIDER = 'A player leaves a practice, open to the press or not, before its end.';
const NARROWER = 'A player leaves a closed practice.';
// The sheet in force of the research type, the factories' media storm under its own name.
const IN_FORCE: ModifiedSheet = {
  name: 'Practice walkout',
  definition: 'Wide coverage of one player by the press in a short time.',
  inclusionCriteria: 'Three outlets or more write about the player within two days.',
  exclusionCriteria: 'The routine coverage of a game.',
  datingRule: 'The day of the first article.',
  genericExample: 'A player leads every sports page for two days.',
  documentationDifficulty: 'medium',
};

/** A database of the test's own at a fixed instant. */
async function openDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  return db;
}

/**
 * The validated research type at version 1, and three profiled players whose imports
 * covered it, each with one event of it; and another validated type, which no import
 * covers, so that every player lacks it too.
 */
async function researchType(db: Database): Promise<void> {
  await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name });
  for (const displayName of PLAYERS) {
    const player = await insertUnmappedPlayer(db, { displayName });
    const request = await insertRequest(db, { playerId: player.id, types: PERIODS });
    const imported = await insertImport(db, { request, covered: PERIODS });
    await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { eventTypeId: TYPE_ID, sheetEventTypeId: TYPE_ID },
    });
  }
  await insertEventType(db, { id: 'bench-dispute', name: 'Bench dispute' });
}

/** The second step of the type, preset as `shownPreset`, that sends the sheet with `fields`. */
function stepOf(
  shownPreset: ModificationKind,
  qualification: Qualification,
  fields: Partial<ModifiedSheet>,
): QualifiedStep {
  return {
    typeId: TYPE_ID,
    shownPreset,
    modification: {
      sheet: { ...IN_FORCE, ...fields },
      qualification,
      reason: 'The walkouts of a practice open to the press count too.',
      expectedVersion: 1,
    },
  };
}

const FORMAL: Qualification = { kind: 'formal' };
const BROADENS: Qualification = { kind: 'substantive', scope: 'broadens' };

/** What `step` answers in a transaction of its own, with the result that the form shows. */
async function answerTo(db: Database, step: QualifiedStep) {
  const composed = await db.transaction(async (tx) => judgedModification(tx, step));
  return composed.ok ? resultOf(step, composed.value) : composed.error;
}

/** The versions of the type and the marks of its events. */
async function effectsIn(db: Database) {
  const versions = await db
    .select({
      isBroadening: typeSheetVersions.isBroadening,
      supplements: typeSheetVersions.supplementaryRequestsProposedCount,
    })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.eventTypeId, TYPE_ID))
    .orderBy(typeSheetVersions.versionNumber);
  const marks = await db
    .select({ mark: events.typeLinkMark })
    .from(events)
    .where(eq(events.eventTypeId, TYPE_ID));
  return { versions, marks: marks.map(({ mark }) => mark) };
}

const FIRST_VERSION = { isBroadening: false, supplements: 0 };
const TO_REQUALIFY = ['to_requalify', 'to_requalify', 'to_requalify'];

describe('the preset of a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each<[ModificationKind, string, Partial<ModifiedSheet>]>([
    ['formal', 'the sheet in force', {}],
    ['formal', 'another name', { name: 'Practice exit' }],
    ['formal', 'spaces around the definition', { definition: `  ${IN_FORCE.definition ?? ''} ` }],
    ['substantive', 'another definition', { definition: WIDER }],
    ['substantive', 'another inclusion criterion', { inclusionCriteria: WIDER }],
    ['substantive', 'another exclusion criterion', { exclusionCriteria: WIDER }],
    ['substantive', 'another dating rule', { datingRule: 'The day after.' }],
    ['substantive', 'a coverage threshold', { coverageThreshold: { outlets: 3, days: 2 } }],
  ])('[TAX-22] [H-TAX-08] [CL-TAX-14] is %s for %s', async (preset, _case, fields) => {
    const db = await openDatabase();
    await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name });

    await expect(presetOf(db, TYPE_ID, { ...IN_FORCE, ...fields })).resolves.toBe(preset);
  });

  it('[CL-IHM-19] is none for a type that no longer exists', async () => {
    const db = await openDatabase();

    await expect(presetOf(db, 'no-such-type', IN_FORCE)).resolves.toBeNull();
  });
});

describe('the second step of a modification', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each([
    ['broadens', null, [null, null, null]],
    ['both', { markedToRequalify: 3 }, TO_REQUALIFY],
  ] as const)(
    '[TAX-24] [TAX-26] [BKT-05] records and shows, for a change of scope %s, the supplementary request it proposes to each of three players, and none of another type',
    async (scope, narrowing, marks) => {
      const db = await openDatabase();
      await researchType(db);
      const step = stepOf(
        'substantive',
        { kind: 'substantive', scope },
        {
          definition: WIDER,
        },
      );

      await expect(answerTo(db, step)).resolves.toStrictEqual({
        kind: 'substantive_change',
        typeId: TYPE_ID,
        versionNumber: 2,
        effects: { kind: 'research', broadening: { supplementsProposed: 3 }, narrowing },
      });
      await expect(effectsIn(db)).resolves.toStrictEqual({
        versions: [FIRST_VERSION, { isBroadening: true, supplements: 3 }],
        marks,
      });
    },
  );

  it('[TAX-25] [CL-TAX-07] marks each earlier event to requalify on a narrowing, and proposes no supplement', async () => {
    const db = await openDatabase();
    await researchType(db);
    const narrows: Qualification = { kind: 'substantive', scope: 'narrows' };

    await expect(
      answerTo(db, stepOf('substantive', narrows, { definition: NARROWER })),
    ).resolves.toStrictEqual({
      kind: 'substantive_change',
      typeId: TYPE_ID,
      versionNumber: 2,
      effects: { kind: 'research', broadening: null, narrowing: { markedToRequalify: 3 } },
    });
    await expect(effectsIn(db)).resolves.toStrictEqual({
      versions: [FIRST_VERSION, FIRST_VERSION],
      marks: TO_REQUALIFY,
    });
  });

  it('[CL-TAX-20] proposes no supplement and marks nothing for a calendar-derived type, whose derivation runs again', async () => {
    const db = await openDatabase();
    await insertCalendarType(db, { id: TYPE_ID });

    await expect(
      answerTo(db, stepOf('substantive', BROADENS, { definition: WIDER })),
    ).resolves.toStrictEqual({
      kind: 'substantive_change',
      typeId: TYPE_ID,
      versionNumber: 2,
      effects: { kind: 'calendar_derivation' },
    });
    await expect(effectsIn(db)).resolves.toStrictEqual({
      versions: [FIRST_VERSION, FIRST_VERSION],
      marks: [],
    });
  });

  it.each([
    {
      since: 'a definition changed',
      step: stepOf('formal', FORMAL, { definition: WIDER }),
      preset: 'substantive',
    },
    {
      since: 'a definition put back',
      step: stepOf('substantive', BROADENS, {}),
      preset: 'formal',
    },
  ])(
    '[TAX-22] [H-TAX-08] refuses a preset kept for $since since, and gives the new one',
    async ({ step, preset }) => {
      const db = await openDatabase();
      await researchType(db);

      await expect(answerTo(db, step)).resolves.toStrictEqual({
        kind: 'refused',
        refusal: { kind: 'preset_changed' },
        preset,
      });
    },
  );

  it.each([
    {
      chosen: 'formal against a substantive preset',
      step: stepOf('substantive', FORMAL, { definition: WIDER }),
      kind: 'formal_change',
    },
    {
      chosen: 'substantive against a formal preset',
      step: stepOf('formal', BROADENS, {}),
      kind: 'substantive_change',
    },
    {
      chosen: 'substantive as a definition changed since is preset',
      step: stepOf('formal', BROADENS, { definition: WIDER }),
      kind: 'substantive_change',
    },
  ])('[TAX-22] saves the qualification that the owner chose, $chosen', async ({ step, kind }) => {
    const db = await openDatabase();
    await researchType(db);

    await expect(answerTo(db, step)).resolves.toMatchObject({ kind });
  });

  it('[CL-IHM-34] [TAX-22] gives the refusal of the operation before the changed preset, with the preset of the sheet sent', async () => {
    const db = await openDatabase();
    await researchType(db);
    const { modification, ...step } = stepOf('formal', FORMAL, { definition: WIDER });

    await expect(
      answerTo(db, { ...step, modification: { ...modification, reason: '' } }),
    ).resolves.toStrictEqual({
      kind: 'refused',
      refusal: { kind: 'invalid_fields', fields: { reason: 'required' } },
      preset: 'substantive',
    });
  });

  it('[CL-IHM-19] keeps the preset shown for a type that no longer exists', async () => {
    const db = await openDatabase();

    await expect(answerTo(db, stepOf('substantive', FORMAL, {}))).resolves.toStrictEqual({
      kind: 'refused',
      refusal: { kind: 'no_longer_exists' },
      preset: 'substantive',
    });
  });
});
