// What the second step of a modification writes, in the caller's transaction: the operation,
// the supplementary requests that a broadening proposes, and the judgment of the preset
// that the form showed (module map section 1.7; TAX-22, TAX-24, TAX-25, H-TAX-08).
import 'server-only';

import { proposedSupplements } from '@/lib/backtests';
import { err, ok } from '@/lib/result';
import { defaultQualification, getType, modify, recordProposedSupplements } from '@/lib/taxonomy';

import type { PresetChanged } from './save-answers';
import type { SaveResult } from './schema';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  ModificationKind,
  ModificationRefusal,
  Modified,
  ModifiedSheet,
  SheetModification,
  SubstantiveChangeScope,
} from '@/lib/taxonomy';

/** What the preset is read through: the database, or the transaction of a save. */
type Reader = Database | Transaction;

/** A saved modification, with the supplementary requests that a broadening proposed, by count, or null. */
type Composed = Modified & Readonly<{ supplementsProposed: number | null }>;

/** The second step of a modification of a type, with the qualification that the form preset. */
export type QualifiedStep = Readonly<{
  typeId: string;
  shownPreset: ModificationKind;
  modification: SheetModification;
}>;

/** Why the second step is refused, and the preset of the sheet it sent, for the form to show. */
type Refused = Readonly<{
  kind: 'refused';
  refusal: ModificationRefusal | PresetChanged;
  preset: ModificationKind;
}>;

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
 * The qualification that `defaultQualification` presets for `sheet` against the sheet of
 * `typeId` in force, substantive when the definition, a criterion, the dating rule or the
 * coverage threshold changed, each text compared trimmed (TAX-22, H-TAX-08); null for a
 * type that no longer exists.
 */
export async function presetOf(
  db: Reader,
  typeId: string,
  sheet: ModifiedSheet,
): Promise<ModificationKind | null> {
  const type = await getType(db, typeId);
  return type === null ? null : defaultQualification({ before: type.sheet, after: sheet });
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

/**
 * The composition of `modification`, in the caller's transaction, unless its qualification
 * is the one that the form preset for another sheet: the sheet stays editable beside the
 * preset, and may change elsewhere, so it is judged again against the one in force (TAX-22,
 * H-TAX-08). A qualification that the owner chose against the preset shown, or that the
 * sheet is now preset to, stands. The operation refuses first, in its order (CL-IHM-34),
 * and every refusal carries the preset of the sheet sent, so that the form never says that
 * a changed definition is unchanged.
 */
export async function judgedModification(
  tx: Transaction,
  { typeId, shownPreset, modification }: QualifiedStep,
): Promise<Result<Composed, Refused>> {
  const preset = (await presetOf(tx, typeId, modification.sheet)) ?? shownPreset;
  const composed = await composedModification(tx, typeId, modification);
  if (!composed.ok) {
    return err({ kind: 'refused', refusal: composed.error, preset });
  }
  const { kind } = modification.qualification;
  return kind === shownPreset && kind !== preset
    ? err({ kind: 'refused', refusal: { kind: 'preset_changed' }, preset })
    : composed;
}

/** What the accepted modification of a step shows (TAX-22, TAX-24, TAX-25, CL-TAX-20). */
export function resultOf({ typeId, modification }: QualifiedStep, composed: Composed): SaveResult {
  const { type, version, markedToRequalify, supplementsProposed } = composed;
  if (version === null) {
    return { kind: 'formal_change', typeId };
  }
  const effects: Extract<SaveResult, { kind: 'substantive_change' }>['effects'] =
    type.calendarDerivation === null
      ? {
          kind: 'research',
          broadening: supplementsProposed === null ? null : { supplementsProposed },
          narrowing: NARROWING.has(scopeOf(modification)) ? { markedToRequalify } : null,
        }
      : { kind: 'calendar_derivation' };
  return { kind: 'substantive_change', typeId, versionNumber: version.versionNumber, effects };
}
