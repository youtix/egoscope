'use server';

import { refresh } from 'next/cache';

import { transaction } from '@/lib/db';
import { requestRun } from '@/lib/scheduler';
import { parseModifiedSheet } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { sentence } from '@/lib/wording';

import { judgedModification, presetOf, resultOf } from './modification-composition';
import {
  qualificationErrors,
  refusedState,
  requireOwner,
  saveTarget,
  sheetParseErrors,
  unknownTarget,
  withDatabase,
} from './save-answers';
import { parseQualification, REASON_FIELD } from './schema';
import { supplementLines } from './supplement-lines';

import type { QualifiedStep } from './modification-composition';
import type { SaveTarget } from './save-answers';
import type { EditState, SaveResult } from './schema';
import type { Database } from '@/lib/db';
import type { ModificationKind, ModifiedSheet } from '@/lib/taxonomy';

/**
 * The first step of a modification, which writes nothing: the qualification preset for
 * `sheet` against the sheet in force (TAX-22, H-TAX-08); the form then asks for the
 * qualification, the scope and the reason. It judges nothing else: the version and the
 * content are the second step's.
 */
async function presetStep(
  db: Database,
  target: SaveTarget,
  sheet: ModifiedSheet,
): Promise<EditState> {
  const preset = await presetOf(db, target.typeId, sheet);
  return preset === null
    ? { ...target.carried, message: sentence('taxonomy.typeGone') }
    : { ...target.carried, preset };
}

/**
 * `result` with the lines of the supplements that a broadening proposed, which nothing else
 * reads; the count stays the one that the save recorded (TAX-24, BKT-05).
 */
async function withSupplementLines(db: Database, result: SaveResult): Promise<SaveResult> {
  if (result.kind !== 'substantive_change' || result.effects.kind !== 'research') {
    return result;
  }
  const { typeId, effects } = result;
  if (effects.broadening === null) {
    return result;
  }
  const broadening = { ...effects.broadening, lines: await supplementLines(db, typeId) };
  return { ...result, effects: { ...effects, broadening } };
}

/**
 * The second step of a modification of `target`: `step` through the composition, in one
 * transaction that is rolled back whole when a step refuses or throws; once it is
 * committed, and only then, a substantive change of a calendar-derived type asks for a run
 * of the calendar derivation, whose answer the result does not read (C-38, CL-TAX-20), and
 * the lines of the supplements that a broadening proposes are read (TAX-24).
 */
async function saveStep(db: Database, target: SaveTarget, step: QualifiedStep): Promise<EditState> {
  const saved = await transaction(async (tx) => judgedModification(tx, step));
  if (!saved.ok) {
    const { error } = saved;
    return error.kind === 'refused'
      ? refusedState(error.refusal, { ...target.carried, preset: error.preset })
      : refusedState(error, target.carried);
  }
  if (saved.value.version !== null && saved.value.type.calendarDerivation !== null) {
    await requestRun(db, registry(), 'calendar-derivation');
  }
  refresh();
  return {
    version: saved.value.type.rowVersion,
    result: await withSupplementLines(db, resultOf(step, saved.value)),
  };
}

/** The reason that the form sent, as typed, empty when it sent none. */
function reasonOf(formData: FormData): string {
  const reason = formData.get(REASON_FIELD);
  return typeof reason === 'string' ? reason : '';
}

/**
 * The second step of a modification of `target`, once the session is checked and the sheet
 * `sent` read: the qualification that the form sent, refused before anything is read when no
 * form sends it (TAX-22), then the save (TAX-21).
 */
async function qualifiedStep(
  target: SaveTarget,
  sent: Readonly<{ sheet: ModifiedSheet; shownPreset: ModificationKind }>,
  formData: FormData,
): Promise<EditState> {
  const qualification = parseQualification(formData);
  if (!qualification.ok) {
    return { ...target.carried, errors: qualificationErrors(qualification.error) };
  }
  return withDatabase(target, async (db) =>
    saveStep(db, target, {
      typeId: target.typeId,
      shownPreset: sent.shownPreset,
      modification: {
        sheet: sent.sheet,
        qualification: qualification.value,
        reason: reasonOf(formData),
        expectedVersion: target.carried.version,
      },
    }),
  );
}

/**
 * Modifies the validated sheet that its form sent, in two steps (TAX-21, TAX-22, TAX-24,
 * TAX-25, CL-TAX-20): the first answers the preset qualification and writes nothing; the
 * second, with the qualification, the scope of a substantive change and the reason, saves
 * it through `modify` and the composition of section 1.7, if the type is still at the
 * version that the form's state holds (CL-IHM-18) and the preset it shows still holds for
 * the sheet it sends. The session is checked first (TRV-58); a sheet or a qualification that
 * no form sends is refused before anything is read. Saved, the form holds the new version
 * and the screen is rendered again; refused, the form shows why in the operation's order
 * and keeps the owner's input.
 */
export async function modifyType(
  typeId: unknown,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  await requireOwner(typeId);
  const target = saveTarget(typeId, previous);
  if (target === null) {
    return unknownTarget();
  }
  const sheet = parseModifiedSheet(formData, '');
  if (!sheet.ok) {
    return { ...target.carried, errors: sheetParseErrors(sheet.error) };
  }
  const { preset } = target.carried;
  return preset === undefined
    ? withDatabase(target, async (db) => presetStep(db, target, sheet.value))
    : qualifiedStep(target, { sheet: sheet.value, shownPreset: preset }, formData);
}
