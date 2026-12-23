'use server';

import { refresh } from 'next/cache';

import { transaction } from '@/lib/db';
import { parseProposalSheet } from '@/lib/screen-parts';
import { editProposal } from '@/lib/taxonomy';

import {
  refusedState,
  requireOwner,
  saveTarget,
  sheetParseErrors,
  unknownTarget,
} from './save-answers';

import type { EditState } from './schema';

/**
 * Saves the sheet of the proposal `typeId` that its form sent, every element, both marks,
 * the coverage threshold and the switched-off criterion, through `editProposal` in one
 * transaction, which creates no version and records no work (TAX-01, TAX-20, CL-TAX-14,
 * CL-TAX-17, ADR 0016), if the proposal is still at the version that the screen rendered,
 * which `bound` gives with the type, or at the one the form shows as changed elsewhere
 * (CL-IHM-18). The
 * session is checked first (TRV-58). Saved, the screen is rendered again, so that the form
 * holds the new version; refused, the form shows why in the operation's order and keeps
 * the owner's input.
 */
export async function saveProposal(
  bound: unknown,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  await requireOwner(bound);
  const target = saveTarget(bound, previous);
  if (target === null) {
    return unknownTarget();
  }
  const sheet = parseProposalSheet(formData, '');
  if (!sheet.ok) {
    return { ...target.carried, errors: sheetParseErrors(sheet.error) };
  }
  const saved = await transaction(async (tx) =>
    editProposal(tx, target.typeId, {
      sheet: sheet.value,
      expectedVersion: target.expectedVersion,
    }),
  );
  if (!saved.ok) {
    return refusedState(saved.error, target.carried);
  }
  refresh();
  return { result: { kind: 'proposal_saved', typeId: target.typeId } };
}
