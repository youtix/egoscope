import type { Database } from '@/lib/db';

/**
 * What a per-caller scenario answers: a value that JSON writes as it is, with no `Date`
 * and no `bigint`, so that the seed route sends it unchanged.
 */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | Readonly<{ [key: string]: JsonValue }>;

/** The key of an instance, which belongs to one end-to-end test alone: see `INSTANCE_KEY`. */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- names the plain text that the seed route checks against INSTANCE_KEY and that every per-caller scenario takes
export type InstanceKey = string;

/**
 * What an instance key is (TRV-76): ten lowercase hexadecimal digits. Its fixed length
 * means that no key is the start of another, so a name that carries one key never matches
 * a search for another, and it fits every limit a scenario meets: the identifier of an
 * event type, at most 50 characters, keeps 39 for its base in `<base>-<key>`.
 */
export const INSTANCE_KEY = /^[0-9a-f]{10}$/u;

/**
 * A per-caller scenario (TRV-76): rows that one test alone owns and may change or remove,
 * named with its key. `exists` says whether an instance under that key is already in the
 * database; `write` writes one, through the seed's transaction, and answers what it wrote:
 * the identifiers a later step needs and the names a person reads. The display name of each
 * player that a scenario writes is its own: no other name of the two registries gives a
 * player that name under the same key, which `seeded-names.test.ts` proves, for a new name
 * without a line of its own. When it maps a player to the statistics source, what `write`
 * writes is a fixed point of every registered task, as a `Scenario`'s rows are, which the
 * guard `fixed-point.test.ts` proves, for a new name without a line of its own. An instance
 * that maps none is outside that proof: a full recalculation may still change what it wrote.
 */
export type InstanceScenario<Answer extends JsonValue> = Readonly<{
  exists: (db: Database, key: InstanceKey) => Promise<boolean>;
  write: (db: Database, key: InstanceKey) => Promise<Answer>;
}>;
