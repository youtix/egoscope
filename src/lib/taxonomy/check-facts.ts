// What the checks of a research result take from the taxonomy (IMP-11, CL-IMP-21): every
// type as the pure core's `TaxonomyType` reads it, its standing and the facts that its
// events need, read in three statements whatever the size of the taxonomy.
import 'server-only';

import { eq } from 'drizzle-orm';

import { eventTypeStatusChanges, typeSheetVersions } from '@/lib/db';

import { allTypes } from './queries';

import type { Reader } from './queries';
import type { EventTypeRow } from './types';
import type { TaxonomyType } from '@/lib/ai-exchange';

/** A version of a surviving type's sheet that a merge created, with its instant and its declaration. */
type MergeVersion = Readonly<{ versionNumber: number; createdAt: number; coversUnion: boolean }>;

/** A type that can still receive an event, with the version of its sheet in force. */
type Receiver = Readonly<{ id: string; version: number }>;

/** What the facts of each type are derived from, read once. */
type Facts = Readonly<{
  byId: ReadonlyMap<string, EventTypeRow>;
  types: readonly EventTypeRow[];
  /** The merge versions of each surviving type. */
  merges: ReadonlyMap<string, readonly MergeVersion[]>;
  /** The instant of each type's latest withdrawal. */
  withdrawnAt: ReadonlyMap<string, number>;
}>;

function cycleThrough(typeId: string): Error {
  return new Error(`The merge and split links of the event types lead back to ${typeId}.`);
}

/**
 * The version of `survivor`'s sheet that its merge with `absorbed` created: the one that
 * `merge` wrote at the instant of the absorption, in the same transaction, so that no
 * other version shares it. A merge without its version is a bug.
 */
function mergeVersionOf(
  absorbed: EventTypeRow,
  survivor: EventTypeRow,
  facts: Facts,
): MergeVersion {
  const at = facts.withdrawnAt.get(absorbed.id);
  const version = facts.merges.get(survivor.id)?.find(({ createdAt }) => createdAt === at);
  if (version === undefined) {
    throw new Error(`The merge of ${absorbed.id} into ${survivor.id} has no sheet version.`);
  }
  return version;
}

/**
 * The merges that a chain starting at `type` went through, from the first absorption to
 * the last, and the type at its end; `seen` holds the types of the chain met so far. A
 * link that leads back to a type of the chain is a bug. The walk recurses, so that a
 * chain that nothing stopped would end on the call stack's limit, never run on.
 */
function chainOf(
  type: EventTypeRow,
  facts: Facts,
  seen = new Set<string>([type.id]),
): Readonly<{ links: readonly MergeVersion[]; survivor: EventTypeRow }> {
  const next = facts.byId.get(type.mergedIntoTypeId ?? '');
  if (next === undefined) {
    return { links: [], survivor: type };
  }
  if (seen.has(next.id)) {
    throw cycleThrough(next.id);
  }
  seen.add(next.id);
  const rest = chainOf(next, facts, seen);
  return { links: [mergeVersionOf(type, next, facts), ...rest.links], survivor: rest.survivor };
}

/**
 * The validated types that can still receive an event of `type` (TAX-28, TAX-30): the
 * type at the end of its merges when validated, the receivers of its resulting types when
 * it was split, each once, none otherwise. `path` holds the split types on the way.
 */
function receiversOf(type: EventTypeRow, facts: Facts, path: ReadonlySet<string>): Receiver[] {
  const { survivor } = chainOf(type, facts);
  if (path.has(survivor.id)) {
    throw cycleThrough(survivor.id);
  }
  // A validated type always has a sheet version (event_types_complete_sheet_check).
  const version = survivor.currentVersionNumber;
  if (version !== null && survivor.status === 'validated') {
    return [{ id: survivor.id, version }];
  }
  if (survivor.withdrawalReasonKind !== 'split_into') {
    return [];
  }
  const inner = new Set([...path, survivor.id]);
  return facts.types
    .filter(({ splitFromTypeId }) => splitFromTypeId === survivor.id)
    .flatMap((child) => receiversOf(child, facts, inner));
}

/** The types that a split type was split into, as they can receive its events today, each once (TAX-30). */
function resultingTypesOf(
  split: EventTypeRow,
  facts: Facts,
  path: ReadonlySet<string>,
): Receiver[] {
  const reached = facts.types
    .filter((type) => type.splitFromTypeId === split.id)
    .flatMap((type) => receiversOf(type, facts, path));
  return [...new Map(reached.map((receiver) => [receiver.id, receiver])).values()];
}

/**
 * The fact of a type absorbed by a merge (TAX-27, TAX-28, CL-IMP-21): the type at the end
 * of its chain of merges; the version that the last merge of the chain created; and
 * whether the merged sheet covers the union, which only a chain whose every merge declared
 * it does. A chain that ends on a split type takes that type's resulting types, and one
 * that ends on a type withdrawn otherwise leaves the absorbed type withdrawn.
 */
function mergedFact(type: EventTypeRow, facts: Facts): TaxonomyType {
  const { links, survivor } = chainOf(type, facts);
  const last = links.at(-1);
  if (last !== undefined && survivor.status === 'validated') {
    return {
      id: type.id,
      standing: 'merged',
      survivorId: survivor.id,
      mergeVersion: last.versionNumber,
      mergeCoversUnion: links.every(({ coversUnion }) => coversUnion),
    };
  }
  return survivor.withdrawalReasonKind === 'split_into'
    ? {
        id: type.id,
        standing: 'split',
        resultingTypes: resultingTypesOf(survivor, facts, new Set([survivor.id])),
      }
    : { id: type.id, standing: 'research', status: type.status };
}

function factOf(type: EventTypeRow, facts: Facts): TaxonomyType {
  if (type.calendarDerivation !== null) {
    return { id: type.id, standing: 'calendar_derived' };
  }
  if (type.mergedIntoTypeId !== null) {
    return mergedFact(type, facts);
  }
  if (type.withdrawalReasonKind === 'split_into') {
    const resultingTypes = resultingTypesOf(type, facts, new Set([type.id]));
    return { id: type.id, standing: 'split', resultingTypes };
  }
  return { id: type.id, standing: 'research', status: type.status };
}

/**
 * The whole taxonomy as the checks of a research result read it (IMP-11, TAX-27, TAX-28,
 * TAX-30, TAX-31, CL-IMP-21, CL-IMP-29), in the order of the taxonomy: a calendar-derived
 * type; a type absorbed by a merge, with the type at the end of its chain of merges, the
 * version of that type's sheet that the last merge of the chain created and whether every
 * merge of the chain declared that the merged sheet covers the union; a split type, with
 * the validated types that can receive its events today and their versions in force; any
 * other type with its research status. Three statements, whatever the number of types.
 */
export async function checkFacts(db: Reader): Promise<readonly TaxonomyType[]> {
  const types = await allTypes(db);
  const mergeRows = await db
    .select({
      eventTypeId: typeSheetVersions.eventTypeId,
      versionNumber: typeSheetVersions.versionNumber,
      createdAt: typeSheetVersions.createdAt,
      coversUnion: typeSheetVersions.mergeCoversUnion,
    })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.kind, 'merge'));
  const withdrawals = await db
    .select({
      eventTypeId: eventTypeStatusChanges.eventTypeId,
      at: eventTypeStatusChanges.changedAt,
    })
    .from(eventTypeStatusChanges)
    // Only a withdrawal dates a merge: a type that a merge absorbed changes status no more.
    .where(eq(eventTypeStatusChanges.toStatus, 'withdrawn'));
  const withdrawnAt = new Map<string, number>();
  for (const { eventTypeId, at } of withdrawals) {
    withdrawnAt.set(eventTypeId, Math.max(withdrawnAt.get(eventTypeId) ?? 0, at.getTime()));
  }
  const merges = Map.groupBy(
    mergeRows.map((row) => ({
      ...row,
      createdAt: row.createdAt.getTime(),
      coversUnion: row.coversUnion === true,
    })),
    ({ eventTypeId }) => eventTypeId,
  );
  const facts: Facts = {
    byId: new Map(types.map((type) => [type.id, type])),
    types,
    merges,
    withdrawnAt,
  };
  return types.map((type) => factOf(type, facts));
}
