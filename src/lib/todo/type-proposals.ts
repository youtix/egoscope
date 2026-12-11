import { listByStatus } from '@/lib/taxonomy';

import type { Database, Transaction } from '@/lib/db';
import type { EventTypeOrigin } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** The object a to-do item of a proposed type opens: the type's sheet, by its identifier. */
export type TypeSheetRef = Readonly<{ kind: 'type_sheet'; id: string }>;

/**
 * A proposed type in the to-do list: its name, where it comes from and since when it has
 * been proposed, for the owner to validate or reject it (IHM-20, TAX-10).
 */
export type TypeProposalTodoItem = Readonly<{
  ref: TypeSheetRef;
  name: string;
  origin: EventTypeOrigin;
  proposedAt: EpochMs;
}>;

/**
 * The proposed types section of the to-do list: every type in the proposed state, oldest
 * first, each referring to its type sheet; validated, rejected and withdrawn types never
 * appear (IHM-20, TAX-10, TAX-15).
 */
export async function typeProposalItems(db: Reader): Promise<readonly TypeProposalTodoItem[]> {
  const groups = await listByStatus(db);
  const proposed = groups
    .filter((group) => group.status === 'proposed')
    .flatMap((group) => group.types)
    .map((type): TypeProposalTodoItem => ({
      ref: { kind: 'type_sheet', id: type.id },
      name: type.name,
      origin: type.origin,
      proposedAt: type.statusSince,
    }));
  return proposed.toSorted((older, newer) => older.proposedAt - newer.proposedAt);
}
