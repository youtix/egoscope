import { err, ok } from '@/lib/result';

import type { CoverageWarningKind, SupplementOffer } from '@/lib/backtests';
import type { Result } from '@/lib/result';
import type { PlayerPage } from '@/lib/screen-parts';
import type { ModificationKind, Qualification, SubstantiveChangeScope } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';
import type { Route } from 'next';

// The names of the fields that are the screen's own, which the modification form sends and
// its Server Action reads: the qualification, the scope of a substantive change and the
// reason (TAX-21, TAX-22). The sheet's own fields are named by `sheetFieldNames('')`.
export const QUALIFICATION_FIELD = 'qualification';
export const SCOPE_FIELD = 'scope';
export const REASON_FIELD = 'reason';

/** The qualifications of a modification, in the order of the form (TAX-22). */
export const MODIFICATION_KINDS = [
  'formal',
  'substantive',
] as const satisfies readonly ModificationKind[];

/** The scopes of a substantive change, in the order of the form (TAX-22, TAX-24, TAX-25). */
export const SUBSTANTIVE_CHANGE_SCOPES: readonly SubstantiveChangeScope[] = [
  'broadens',
  'narrows',
  'both',
];

/**
 * The sheet as it now stands, changed elsewhere since the form's fields were filled: its
 * facts written out, each field's label with its value (CL-IHM-18).
 */
export type CurrentSheet = readonly (readonly [term: string, details: string])[];

/** A request to do, by its address, which the server writes, and its reference. */
export type RequestLink = Readonly<{ href: Route<`/backtests/${string}`>; reference: string }>;

/**
 * A supplement proposed after a broadening, for one player, as plain data: what the line
 * offers, and the warning on the coverage of that player (TAX-24, BKT-05, SEN-46, CL-BKT-26).
 */
export type SupplementLine = Readonly<{
  playerId: string;
  player: string;
  playerPage: PlayerPage;
  offer:
    | Readonly<{ action: 'create' }>
    | Readonly<{ action: Exclude<SupplementOffer['action'], 'create'>; request: RequestLink }>;
  warning: CoverageWarningKind | null;
}>;

/**
 * What a substantive change of a research type did besides its version: the supplementary
 * requests that a broadening proposed, by the count recorded in the save, and by line, read
 * once the save has committed (TAX-24, BKT-05); and the events that a narrowing marked to
 * requalify (TAX-25); none for the side that the scope leaves out.
 */
export type ResearchEffects = Readonly<{
  kind: 'research';
  broadening: Readonly<{ supplementsProposed: number; lines?: readonly SupplementLine[] }> | null;
  narrowing: Readonly<{ markedToRequalify: number }> | null;
}>;

/**
 * An accepted save, which its result shows with a link to the type's sheet: a proposal
 * saved, a formal change, or a substantive change with its version number and its effects,
 * those of a research type or the derivation of a calendar-derived one, which runs again
 * (TAX-20, TAX-22, CL-TAX-20).
 */
export type SaveResult = Readonly<
  { typeId: string } & (
    | { kind: 'proposal_saved' }
    | { kind: 'formal_change' }
    | {
        kind: 'substantive_change';
        versionNumber: number;
        effects: ResearchEffects | Readonly<{ kind: 'calendar_derivation' }>;
      }
  )
>;

/**
 * The addresses that the result of a save links to: the type's sheet and the review of its
 * events to requalify (TAX-25, IHM-56). The server screen writes them, since the module
 * that builds them may not reach a browser.
 */
export type ResultLinks = Readonly<{
  typeSheet: Route<`/types/${string}`>;
  eventsToReview: Route<`/types/${string}/review-events`>;
}>;

/**
 * What a form of the screen holds: the version that its next save sends, the one its fields
 * were filled from, which a new rendering of the screen never moves on, since the fields
 * keep what they hold (CL-IHM-18, IHM-04): only an accepted save, whose values the fields
 * then hold, or the sheet shown as changed elsewhere does. Then what it shows after a
 * submit: the errors of its fields or a message on the whole save; the sheet as it now
 * stands, changed elsewhere, until a save succeeds; or the accepted save. The modification
 * form also holds the qualification last preset, which shows its second step (TAX-22).
 */
export type EditState = Readonly<{
  version: number;
  errors?: FieldErrors;
  message?: string;
  current?: CurrentSheet;
  result?: SaveResult;
  preset?: ModificationKind;
}>;

/** A field of the qualification that the form sent wrong: a choice outside its list, or a scope left out. */
export type QualificationRefusal = Readonly<{
  field: typeof QUALIFICATION_FIELD | typeof SCOPE_FIELD;
  problem: 'unknown_choice' | 'required';
}>;

/** The one of `values` that the form sent under `name`, none for `''` or nothing, or `unknown` for anything else. */
function choiceOf<T extends string>(
  formData: FormData,
  name: string,
  values: readonly T[],
): T | null | 'unknown' {
  const sent = formData.get(name);
  return sent === null || sent === ''
    ? null
    : (values.find((value) => value === sent) ?? 'unknown');
}

/**
 * The qualification that the second step of a modification sent (TAX-22): formal, or
 * substantive with its scope, which is then required; a choice outside its list is refused,
 * as only a forged request sends one, and so is a missing qualification.
 */
export function parseQualification(
  formData: FormData,
): Result<Qualification, QualificationRefusal> {
  const kind = choiceOf(formData, QUALIFICATION_FIELD, MODIFICATION_KINDS);
  if (kind === null || kind === 'unknown') {
    return err({ field: QUALIFICATION_FIELD, problem: 'unknown_choice' });
  }
  if (kind === 'formal') {
    return ok({ kind });
  }
  const scope = choiceOf(formData, SCOPE_FIELD, SUBSTANTIVE_CHANGE_SCOPES);
  if (scope === null) {
    return err({ field: SCOPE_FIELD, problem: 'required' });
  }
  return scope === 'unknown'
    ? err({ field: SCOPE_FIELD, problem: 'unknown_choice' })
    : ok({ kind, scope });
}
