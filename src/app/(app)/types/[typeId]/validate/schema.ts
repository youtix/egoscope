// What the Server Actions of the validation screen and its client forms share: the targets
// that the forms bind, the answers that the actions give, the prefix of the checklist's
// boxes and the sentence of an incomplete sheet, which the page and an answer both write.
import { z } from 'zod';

import { sheetFieldLabel } from '@/lib/screen-parts';
import { sentence } from '@/lib/wording';

import type { SheetContent, SheetElement } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

/** The boxes of the checklist carry no prefix: the screen shows one sheet. */
export const CHECKLIST_PREFIX = '';

/** The proposal that the checklist form validates, and the version of it that it showed (CL-IHM-18). */
export const VALIDATION_TARGET = z.strictObject({
  typeId: z.string().min(1),
  expectedVersion: z.int().positive(),
});
export type ValidationTarget = z.infer<typeof VALIDATION_TARGET>;

/** The supplement that an acceptance form creates: one player's, for the validated type. */
export const ACCEPTANCE_TARGET = z.strictObject({
  typeId: z.string().min(1),
  playerId: z.uuid(),
});
export type AcceptanceTarget = z.infer<typeof ACCEPTANCE_TARGET>;

/** The proposal as it now stands, which a "changed elsewhere" notice shows (CL-IHM-18). */
export type CurrentProposal = Readonly<{ version: number; sheet: SheetContent }>;

/**
 * What the checklist form shows after an attempt: nothing yet; a refusal, with a message on
 * the whole form or the errors of its boxes; the proposal as it now stands, changed
 * meanwhile; or the validation done, which the screen then shows read again.
 */
export type ValidationState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'failed'; message: string | undefined; errors: FieldErrors }>
  | Readonly<{ status: 'changed_elsewhere'; current: CurrentProposal }>
  | Readonly<{ status: 'succeeded' }>;

/** What an acceptance form shows after an attempt: nothing yet, a refusal, or the supplement created. */
export type AcceptanceState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'failed'; message: string }>
  | Readonly<{ status: 'succeeded' }>;

/**
 * The sentence that names the elements of TAX-01 that a proposal's sheet lacks, each by
 * its label, in the order of the sheet (TAX-01, TAX-12, CA-TAX-01).
 */
export function incompleteSheetSentence(missing: readonly SheetElement[]): string {
  return sentence('taxonomy.validationSheetIncomplete', {
    elements: missing.map((element) => sheetFieldLabel(element)).join(', '),
  });
}
