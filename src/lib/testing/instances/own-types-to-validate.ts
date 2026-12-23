import { eq } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertCalendarType, insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** One proposal that `ownTypesToValidate` wrote: its identifier and its name. */
type WrittenType = Readonly<{ id: string; name: string }>;

/** What `ownTypesToValidate` wrote under one key: three proposals, by what each lacks. */
export type OwnTypesToValidate = Readonly<{
  undated: WrittenType;
  research: WrittenType;
  calendarDerived: WrittenType;
}>;

/** The identifier of the research proposal of the instance `key`, a slug of CL-TAX-02. */
const researchId = (key: InstanceKey): string => `contract-dispute-${key}`;

/** Whether the research proposal of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, researchId(key)));
  return types.length > 0;
}

/** The identifier and the name of `type`, as a journey reads them. */
const written = (type: Readonly<{ id: string; name: string }>): WrittenType => ({
  id: type.id,
  name: type.name,
});

/**
 * Writes the instance `key`: three proposals of the scoping, each named with the key. The
 * first lacks its dating rule, which bars its validation (CA-TAX-01); the second, a
 * research type, and the third, derived from the schedule and known in advance, have a
 * complete sheet, so that their checklist shows (CA-TAX-02). Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypesToValidate> {
  const undated = await insertEventType(db, {
    id: `undated-rumor-${key}`,
    name: `Undated rumor ${key}`,
    status: 'proposed',
    datingRule: null,
  });
  const research = await insertEventType(db, {
    id: researchId(key),
    name: `Contract dispute ${key}`,
    status: 'proposed',
  });
  const calendarDerived = await insertCalendarType(db, {
    id: `season-opener-birthday-${key}`,
    name: `Season opener birthday ${key}`,
    status: 'proposed',
  });
  return {
    undated: written(undated),
    research: written(research),
    calendarDerived: written(calendarDerived),
  };
}

/**
 * The proposals of the validation screen (TAX-12, TAX-20, CA-TAX-01, CA-TAX-02,
 * CA-TAX-11): one that the screen refuses, and two that a journey may validate without
 * touching the candidate types that the reference data seeded, which other journeys read.
 */
export const ownTypesToValidate: InstanceScenario<OwnTypesToValidate> = {
  exists: isWritten,
  write,
};
