import { eq } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownTypeToEdit` wrote under one key: the proposal that a journey edits. */
export type OwnTypeToEdit = Readonly<{
  eventType: Readonly<{ id: string; name: string; definition: string }>;
}>;

/** The identifier of the proposal of the instance `key`. */
const typeId = (key: InstanceKey): string => `own-edit-${key}`;

/** Whether the proposal of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId(key)));
  return types.length > 0;
}

// The definition of the proposal, that of the factories' media storm, which the journey edits.
const DEFINITION = 'Wide coverage of one player by the press in a short time.';

/**
 * Writes the instance `key`: the proposed research type `own-edit-<key>`, named
 * `Bench dispute <key>`, its sheet that of the factories' media storm, with no version.
 * Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeToEdit> {
  const type = await insertEventType(db, {
    id: typeId(key),
    name: `Bench dispute ${key}`,
    status: 'proposed',
    definition: DEFINITION,
  });
  return { eventType: { id: type.id, name: type.name, definition: DEFINITION } };
}

/**
 * A per-caller scenario (TRV-76, TAX-01, TAX-20): a proposal that a journey of the shared
 * server edits without touching any other journey or device. A proposal serves no profile,
 * no prompt and no coverage, so that its edits change nothing that another journey reads.
 */
export const ownTypeToEdit: InstanceScenario<OwnTypeToEdit> = {
  exists: isWritten,
  write,
};
