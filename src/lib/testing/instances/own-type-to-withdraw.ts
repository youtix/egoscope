import { eq } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownTypeToWithdraw` wrote under one key: the validated type a journey withdraws. */
export type OwnTypeToWithdraw = Readonly<{
  type: Readonly<{ id: string; name: string }>;
}>;

/** The identifier of the validated type of the instance `key`. */
const typeId = (key: InstanceKey): string => `courtside-quarrel-${key}`;

/** Whether the type of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId(key)));
  return types.length > 0;
}

/**
 * Writes the instance `key`: the validated research type `courtside-quarrel-<key>`, named
 * "Courtside quarrel <key>", its sheet complete and its version 1 in force (TAX-01,
 * TAX-12, TAX-20). Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeToWithdraw> {
  const type = await insertEventType(db, {
    id: typeId(key),
    name: `Courtside quarrel ${key}`,
    definition: 'A public quarrel between a player and a spectator during a game.',
    inclusionCriteria: 'Two outlets or more report the quarrel.',
    exclusionCriteria: 'An exchange that no outlet reports.',
    datingRule: 'The day of the game of the quarrel.',
    genericExample: 'Player A answers a spectator in the front row.',
  });
  return { type: { id: type.id, name: type.name } };
}

/**
 * A per-caller scenario (TRV-76, TAX-31, TAX-32): a validated research type of its own,
 * which an account journey withdraws and the next one reactivates. It is seeded in the
 * account project only: a validated research type adds a supplement proposal to every
 * profiled player of the installation and a type to every research prompt.
 */
export const ownTypeToWithdraw: InstanceScenario<OwnTypeToWithdraw> = {
  exists: isWritten,
  write,
};
