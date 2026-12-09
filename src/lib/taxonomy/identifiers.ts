// The identifier of a new type, built from its English name (CL-TAX-02): the one place
// where it is allocated, for a proposal and for each type born of a split.
import 'server-only';

import { eq, like, or, sql } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import type { Transaction } from '@/lib/db';

// The transaction lock that one creation at a time holds, so that two types made at once
// never draw the same identifier.
const IDENTIFIER_LOCK = 'taxonomy.proposal-identifiers';
// The longest slug before a suffix, cut at a hyphen (CL-TAX-02).
const MAX_SLUG_LENGTH = 40;
// The first suffix that a taken identifier gets (CL-TAX-02).
const FIRST_SUFFIX = 2;
// The fixed route segments under /types, taken whatever the types (CL-TAX-02, module map section 3.1).
const RESERVED_IDENTIFIERS: ReadonlySet<string> = new Set(['merge', 'explore']);
const MARKS = /\p{M}/gu;
const RUNS_OF_OTHER_CHARACTERS = /[^a-z0-9]+/;

/**
 * The slug of `name` before any suffix (CL-TAX-02): Unicode NFKD, diacritics removed,
 * lowercase, every run of other characters one hyphen, none at the ends, cut at a
 * hyphen to 40 characters at most; a single word longer than that is cut at 40.
 */
function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replaceAll(MARKS, '')
    .toLowerCase()
    .split(RUNS_OF_OTHER_CHARACTERS)
    .filter((word) => word !== '')
    .join('-');
  if (slug.length <= MAX_SLUG_LENGTH) {
    return slug;
  }
  const hyphen = slug.lastIndexOf('-', MAX_SLUG_LENGTH);
  return slug.slice(0, hyphen === -1 ? MAX_SLUG_LENGTH : hyphen);
}

/**
 * The identifier of a type whose name has the slug `base`: that slug, then the smallest
 * suffix `-2`, `-3`… that no type of any status, no fixed route segment and none of
 * `given` holds (CL-TAX-02, TAX-02).
 */
async function freeIdentifier(
  tx: Transaction,
  base: string,
  given: readonly string[],
): Promise<string> {
  const rows = await tx
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(or(eq(eventTypes.id, base), like(eventTypes.id, `${base}-%`)));
  const taken = new Set([...RESERVED_IDENTIFIERS, ...given, ...rows.map((row) => row.id)]);
  if (!taken.has(base)) {
    return base;
  }
  let suffix = FIRST_SUFFIX;
  while (taken.has(`${base}-${String(suffix)}`)) {
    suffix += 1;
  }
  return `${base}-${String(suffix)}`;
}

/**
 * The identifier of a new type named `name`, in the caller's transaction `tx`, which then
 * holds the lock of the allocation to its end (TAX-02, CL-TAX-02): the English name in
 * Unicode NFKD, diacritics removed, lowercase, every run of other characters one hyphen,
 * none at the ends, cut at a hyphen to 40 characters, then the smallest suffix `-2`,
 * `-3`… that no type of any status holds, the fixed `merge` and `explore` of the type
 * routes counting as held: a rejected type's identifier is never given again (CA-TAX-05).
 * `given` lists the identifiers that the same act allocated for types it has not
 * inserted yet, which count as held too, as the new types of a split do (TAX-29). None
 * for a name with no letter or digit to build an identifier from.
 */
export async function allocateIdentifier(
  tx: Transaction,
  name: string,
  given: readonly string[] = [],
): Promise<string | null> {
  const base = slugOf(name);
  if (base === '') {
    return null;
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${IDENTIFIER_LOCK}))`);
  return freeIdentifier(tx, base, given);
}
