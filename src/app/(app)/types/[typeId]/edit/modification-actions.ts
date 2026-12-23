'use server';

import { refresh } from 'next/cache';

import { proposedSupplements } from '@/lib/backtests';
import { getDb, transaction } from '@/lib/db';
import { ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { parseModifiedSheet } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { defaultQualification, getType, modify, recordProposedSupplements } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import {
  qualificationErrors,
  refusedState,
  requireOwner,
  saveTarget,
  sheetParseErrors,
  unknownTarget,
} from './save-answers';
import { parseQualification, REASON_FIELD } from './schema';

import type { SaveTarget } from './save-answers';
import type { EditState, SaveResult } from './schema';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  ModificationRefusal,
  Modified,
  ModifiedSheet,
  SheetModification,
  SubstantiveChangeScope,
} from '@/lib/taxonomy';

/** A saved modification, with the supplementary requests that a broadening proposed, by count, or null. */
type Composed = Modified & Readonly<{ supplementsProposed: number | null }>;

// The scopes that broaden a type (TAX-24) and those that narrow it (TAX-25); a formal change
// has no scope and does neither.
const BROADENING: ReadonlySet<SubstantiveChangeScope | null> = new Set(['broadens', 'both']);
const NARROWING: ReadonlySet<SubstantiveChangeScope | null> = new Set(['narrows', 'both']);

/** The scope of a substantive change, null for a formal one. */
function scopeOf(modification: SheetModification): SubstantiveChangeScope | null {
  const { qualification } = modification;
  return qualification.kind === 'substantive' ? qualification.scope : null;
}

/**
 * The first step of a modification, which writes nothing: the qualification that
 * `defaultQualification` presets for `sheet` against the sheet in force, substantive when the
 * definition, a criterion, the dating rule or the coverage threshold changed, each text
 * compared trimmed (TAX-22, H-TAX-08); the form then asks for the qualification, the scope
 * and the reason. It judges nothing else: the version and the content are the second step's.
 */
async function presetStep(target: SaveTarget, sheet: ModifiedSheet): Promise<EditState> {
  const database = await getDb();
  if (!database.ok) {
    return { ...target.carried, message: sentence('taxonomy.editUnavailable') };
  }
  const type = await getType(database.db, target.typeId);
  return type === null
    ? { ...target.carried, message: sentence('taxonomy.typeGone') }
    : { ...target.carried, preset: defaultQualification({ before: type.sheet, after: sheet }) };
}

/**
 * The composition of module map section 1.7: `modify`, then, for a substantive change that
 * broadens a research type, alone or with a narrowing, the count of the supplementary
 * requests that `proposedSupplements` derives for the type, recorded on the new version,
 * all in the caller's transaction (TAX-24, TAX-26, BKT-05). A refusal reads nothing more.
 */
async function composedModification(
  tx: Transaction,
  typeId: string,
  modification: SheetModification,
): Promise<Result<Composed, ModificationRefusal>> {
  const modified = await modify(tx, typeId, modification);
  if (!modified.ok) {
    return modified;
  }
  const { type, version } = modified.value;
  if (
    version === null ||
    type.calendarDerivation !== null ||
    !BROADENING.has(scopeOf(modification))
  ) {
    return ok({ ...modified.value, supplementsProposed: null });
  }
  const proposals = await proposedSupplements(tx, { eventTypeId: typeId });
  await recordProposedSupplements(tx, version.id, proposals.length);
  return ok({ ...modified.value, supplementsProposed: proposals.length });
}

/** What an accepted modification of `typeId` shows (TAX-22, TAX-24, TAX-25, CL-TAX-20). */
function resultOf(
  typeId: string,
  composed: Composed,
  scope: SubstantiveChangeScope | null,
): SaveResult {
  const { type, version, markedToRequalify, supplementsProposed } = composed;
  if (version === null) {
    return { kind: 'formal_change', typeId };
  }
  const effects: Extract<SaveResult, { kind: 'substantive_change' }>['effects'] =
    type.calendarDerivation === null
      ? {
          kind: 'research',
          broadening: supplementsProposed === null ? null : { supplementsProposed },
          narrowing: NARROWING.has(scope) ? { markedToRequalify } : null,
        }
      : { kind: 'calendar_derivation' };
  return { kind: 'substantive_change', typeId, versionNumber: version.versionNumber, effects };
}

/**
 * The second step of a modification: `modification` through the composition, in one
 * transaction that is rolled back whole when a step refuses or throws; once it is
 * committed, and only then, a substantive change of a calendar-derived type asks for a run
 * of the calendar derivation, whose answer the result does not read (C-38, CL-TAX-20).
 */
async function saveStep(
  db: Database,
  target: SaveTarget,
  modification: SheetModification,
): Promise<EditState> {
  const saved = await transaction(async (tx) =>
    composedModification(tx, target.typeId, modification),
  );
  if (!saved.ok) {
    return refusedState(saved.error, target.carried);
  }
  if (saved.value.version !== null && saved.value.type.calendarDerivation !== null) {
    await requestRun(db, registry(), 'calendar-derivation');
  }
  refresh();
  return { result: resultOf(target.typeId, saved.value, scopeOf(modification)) };
}

/** The reason that the form sent, as typed, empty when it sent none. */
function reasonOf(formData: FormData): string {
  const reason = formData.get(REASON_FIELD);
  return typeof reason === 'string' ? reason : '';
}

/**
 * The second step of a modification of `target`, once the session is checked and the sheet
 * read: the qualification that the form sent, refused before anything is read when no form
 * sends it (TAX-22), then the save (TAX-21).
 */
async function qualifiedStep(
  target: SaveTarget,
  sheet: ModifiedSheet,
  formData: FormData,
): Promise<EditState> {
  const qualification = parseQualification(formData);
  if (!qualification.ok) {
    return { ...target.carried, errors: qualificationErrors(qualification.error) };
  }
  const database = await getDb();
  if (!database.ok) {
    return { ...target.carried, message: sentence('taxonomy.editUnavailable') };
  }
  return saveStep(database.db, target, {
    sheet,
    qualification: qualification.value,
    reason: reasonOf(formData),
    expectedVersion: target.expectedVersion,
  });
}

/**
 * Modifies the validated sheet that its form sent, in two steps (TAX-21, TAX-22, TAX-24,
 * TAX-25, CL-TAX-20): the first answers the preset qualification and writes nothing; the
 * second, with the qualification, the scope of a substantive change and the reason, saves
 * it through `modify` and the composition of section 1.7, if the type is still at the
 * version that the screen rendered, which `bound` gives with the type, or at the one the
 * form shows as changed elsewhere (CL-IHM-18). The session is checked first (TRV-58); a
 * sheet or a qualification that no form sends is refused before anything is read. Saved,
 * the screen is rendered again, so that the form holds the new version; refused, the form
 * shows why in the operation's order and keeps the owner's input.
 */
export async function modifyType(
  bound: unknown,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  await requireOwner(bound);
  const target = saveTarget(bound, previous);
  if (target === null) {
    return unknownTarget();
  }
  const sheet = parseModifiedSheet(formData, '');
  if (!sheet.ok) {
    return { ...target.carried, errors: sheetParseErrors(sheet.error) };
  }
  return target.carried.preset === undefined
    ? presetStep(target, sheet.value)
    : qualifiedStep(target, sheet.value, formData);
}
