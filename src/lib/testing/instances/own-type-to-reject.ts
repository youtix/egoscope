import { eq } from 'drizzle-orm';

import { eventTypes, typeIllustrationSources } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** One illustration source as `ownTypeToReject` wrote it: its link, outlet and title. */
type WrittenSource = Readonly<{ url: string; outlet: string; title: string }>;

/** What `ownTypeToReject` wrote under one key: the proposal a journey rejects, and its two sources. */
export type OwnTypeToReject = Readonly<{
  type: Readonly<{ id: string; name: string }>;
  sources: readonly [WrittenSource, WrittenSource];
}>;

// The publication of each source: the first dated alone, the second on 15 October 2026 at
// 18:30 UTC, 20:30 in Paris, written with the offset of New York (TAX-03, CL-TAX-16).
const DATED_ALONE_ON = '2026-10-14';
const TIMED_ON = '2026-10-15';
const TIMED_AT_EPOCH_MS = 1_792_089_000_000;
const TIMED_AT = toEpochMs(TIMED_AT_EPOCH_MS);
const NEW_YORK_OFFSET_MINUTES = -240;

/** The identifier of the proposal of the instance `key`. */
const typeId = (key: InstanceKey): string => `sideline-dispute-${key}`;

/** Whether the proposal of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId(key)));
  return types.length > 0;
}

/**
 * Writes the instance `key`: the research proposal `sideline-dispute-<key>`, born of an
 * exploration, named "Sideline dispute <key>", of hard documentation, and its two
 * illustration sources in their order, one dated alone and one with its time. Answers
 * what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeToReject> {
  const type = await insertEventType(db, {
    id: typeId(key),
    name: `Sideline dispute ${key}`,
    status: 'proposed',
    origin: 'exploration',
    definition: 'A public argument between a player and his coach during a game.',
    inclusionCriteria: 'Two outlets or more report the argument.',
    exclusionCriteria: 'A routine talk on the bench.',
    datingRule: 'The day of the game of the argument.',
    genericExample: 'Player A argues with his coach in a timeout.',
    documentationDifficulty: 'hard',
  });
  const sources = [
    {
      url: `https://news.example.org/sideline-${key}`,
      outlet: 'Example Daily',
      title: 'An argument on the sideline',
    },
    {
      url: `https://sports.example.net/timeout-${key}`,
      outlet: 'Example Sports',
      title: 'A heated timeout',
    },
  ] as const;
  await db.insert(typeIllustrationSources).values([
    { eventTypeId: type.id, position: 1, ...sources[0], publicationDateOn: DATED_ALONE_ON },
    {
      eventTypeId: type.id,
      position: 2,
      ...sources[1],
      publicationDateOn: TIMED_ON,
      publicationAt: new Date(TIMED_AT),
      publicationOffsetMinutes: NEW_YORK_OFFSET_MINUTES,
    },
  ]);
  return { type: { id: type.id, name: type.name }, sources: [sources[0], sources[1]] };
}

/**
 * A per-caller scenario (TRV-76, TAX-03, TAX-13, TAX-14, CL-TAX-16): a proposal of its own
 * with two illustration sources, which a journey rejects, erasing the sources, and
 * reopens, without touching the shared candidate types that other journeys read.
 */
export const ownTypeToReject: InstanceScenario<OwnTypeToReject> = {
  exists: isWritten,
  write,
};
