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
 * CL-TAX-17, ADR 0016), if the proposal is still at the version that the form's state holds
 * (CL-IHM-18). The session is checked first (TRV-58). Saved, the form holds the new version
 * and the screen is rendered again; refused, the form shows why in the operation's order
 * and keeps the owner's input.
 */
export async function saveProposal(
  typeId: unknown,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  await requireOwner(typeId);
  const target = saveTarget(typeId, previous);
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
      expectedVersion: target.carried.version,
    }),
  );
  if (!saved.ok) {
    return refusedState(saved.error, target.carried);
  }
  refresh();
  return {
    version: saved.value.rowVersion,
    result: { kind: 'proposal_saved', typeId: target.typeId },
  };
}
