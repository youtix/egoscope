import 'server-only';

import { createHmac } from 'node:crypto';

import { and, eq, gt, inArray, sql } from 'drizzle-orm';

import { deletedPlayerEntries, withdrawalFingerprints, withdrawnEventCounter } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { getParam, getParams } from '@/lib/params';
import { addDays, now, toEpochMs, toIsoDate, userDay } from '@/lib/time';

import type { EventRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs, IsoDate } from '@/lib/time';

type Reader = Database | Transaction;

// The length of every hash of the ledger, an HMAC-SHA-256 (ADR 0017).
const HASH_BYTES = 32;

/**
 * An event as the withdrawal ledger sees it: its player's identifier, its type's
 * identifier (the slug) and its reference, the date as written when it has no time,
 * otherwise its instant (CL-DSN-06, CL-JOU-24).
 */
export type FingerprintSubject = Readonly<{
  playerId: string;
  eventTypeId: string;
  reference: IsoDate | EpochMs;
}>;

/** What `fingerprintSubjectOf` reads of an event. */
type ReferencedEvent = Pick<
  EventRow,
  'playerId' | 'eventTypeId' | 'referenceAt' | 'referenceDateOn'
>;

/**
 * The subject of a stored event: its instant when it has one, a historical event's
 * written date being only its label then, otherwise its date without time, a
 * calendar-derived event's being its game's day; so one function gives the day of every
 * event compared with a fingerprint (CL-DSN-06, CL-TRV-06). An event with neither is a
 * bug, which the checks of `events` refuse.
 */
export function fingerprintSubjectOf(event: ReferencedEvent): FingerprintSubject {
  const { playerId, eventTypeId, referenceAt, referenceDateOn } = event;
  if (referenceAt !== null) {
    return { playerId, eventTypeId, reference: toEpochMs(referenceAt.getTime()) };
  }
  if (referenceDateOn === null) {
    throw new Error('An event has neither a reference instant nor a reference date.');
  }
  return { playerId, eventTypeId, reference: toIsoDate(referenceDateOn) };
}

/**
 * How an event stands against the live fingerprints: one lies on its own day (`exact`),
 * one lies only on another day of the correspondence window (`window`), or none does
 * (CL-DSN-06, CL-IMP-28).
 */
export type FingerprintMatch = 'exact' | 'window' | 'none';

// What an installation without a valid key is told: the variable and the line of
// .env.example that sets it, never a value.
const MISSING_KEY =
  'The withdrawal ledger needs FINGERPRINT_KEY, which the server environment does not hold ' +
  'valid: set it as its line of .env.example says, FINGERPRINT_KEY=<32 random bytes in ' +
  'base64url, from the command of the accounts-and-keys sheet>.';

/**
 * The key of every hash of the ledger, the 32 bytes of FINGERPRINT_KEY (ADR 0017). Every
 * deployment requires it, so an installation without it is a bug, and throws.
 */
function ledgerKey(): Buffer {
  const env = readServerEnv();
  const key = env.ok ? env.env.FINGERPRINT_KEY?.reveal() : undefined;
  if (key === undefined) {
    throw new Error(MISSING_KEY);
  }
  return Buffer.from(key, 'base64url');
}

/** HMAC-SHA-256 under `key` of the UTF-8 bytes of `text` (ADR 0017, CL-DSN-06). */
function keyedHash(key: Buffer, text: string): Buffer {
  return createHmac('sha256', key).update(text, 'utf8').digest();
}

/** A player's identifier as every hash of the ledger writes it: the UUID in lowercase. */
function playerKey(playerId: string): string {
  return playerId.toLowerCase();
}

/**
 * The day of `reference`: the date as written when it has no time, otherwise the date
 * of the instant in the owner's zone (CL-DSN-06, TRV-72).
 */
function dayOf(reference: IsoDate | EpochMs, zone: string): IsoDate {
  return typeof reference === 'number' ? userDay(reference, zone) : reference;
}

/** The text that a fingerprint hashes, `<player id>|<type id>|<YYYY-MM-DD>` (CL-DSN-06). */
function fingerprintText(subject: FingerprintSubject, day: IsoDate): string {
  return `${playerKey(subject.playerId)}|${subject.eventTypeId}|${day}`;
}

/** The text of a subject's own day, and those of every day of its window, its own included. */
type Candidates = Readonly<{ exact: string; windowTexts: readonly string[] }>;

/**
 * The texts that `subject` matches a fingerprint through: its day d, and every day from
 * d − g to d + g, g being `imports.duplicateMaxDateGapDays` (CL-DSN-06, CL-IMP-34).
 */
function candidatesOf(params: ParamReader, subject: FingerprintSubject): Candidates {
  const day = dayOf(subject.reference, params.get('display.timeZone'));
  const gap = params.get('imports.duplicateMaxDateGapDays');
  const offsets = Array.from({ length: 2 * gap + 1 }, (_, index) => index - gap);
  return {
    exact: fingerprintText(subject, day),
    windowTexts: offsets.map((offset) => fingerprintText(subject, addDays(day, offset))),
  };
}

/**
 * Which of `texts` have a live fingerprint, one recorded after `recordedAfter` when it is
 * given, in one query whose size does not depend on the list: the hashes, end to end, are
 * one `bytea` parameter that SQL cuts at each place and compares as bytes, and the query
 * gives back only the places that match.
 */
async function liveTexts(
  db: Reader,
  texts: readonly string[],
  recordedAfter?: EpochMs,
): Promise<ReadonlySet<string>> {
  const key = ledgerKey();
  const packed = Buffer.concat(texts.map((text) => keyedHash(key, text)));
  const candidate = sql`substring(${packed}::bytea from candidate.place * ${HASH_BYTES}::integer + 1 for ${HASH_BYTES}::integer)`;
  const since =
    recordedAfter === undefined
      ? undefined
      : gt(withdrawalFingerprints.createdAt, new Date(recordedAfter));
  const rows = await db
    .select({ place: sql<number>`candidate.place`.mapWith(Number) })
    .from(sql`generate_series(0, ${texts.length - 1}::integer) as candidate(place)`)
    .innerJoin(
      withdrawalFingerprints,
      and(eq(withdrawalFingerprints.fingerprint, candidate), since),
    );
  const matched = new Set(rows.map(({ place }) => place));
  return new Set(texts.filter((_, index) => matched.has(index)));
}

/** How `candidates` stand against the `live` texts. */
function matchOf(candidates: Candidates, live: ReadonlySet<string>): FingerprintMatch {
  if (live.has(candidates.exact)) {
    return 'exact';
  }
  return candidates.windowTexts.some((text) => live.has(text)) ? 'window' : 'none';
}

/** A table of the ledger whose entries are a keyed hash and its creation instant. */
type EntryTable = typeof withdrawalFingerprints | typeof deletedPlayerEntries;

/**
 * Writes the entry `hash` at the clock's instant; an entry already there keeps the later
 * instant, so that the horizon counts from the last decision (CL-DSN-07).
 */
async function writeEntry(tx: Transaction, table: EntryTable, hash: Buffer): Promise<void> {
  await tx
    .insert(table)
    .values({ fingerprint: hash, createdAt: new Date(now()) })
    .onConflictDoUpdate({
      target: table.fingerprint,
      set: { createdAt: sql`greatest(${table.createdAt}, excluded.created_at)` },
    });
}

/** `count`, once checked to be a whole number of removal decisions: anything else is a bug. */
function checkedCount(count: number): number {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(
      `The withdrawn-events counter moves by whole numbers, not ${String(count)}.`,
    );
  }
  return count;
}

/**
 * The withdrawn-events counter, the only ledger value that is shown and sent: the
 * removal decisions since go-live, with no player, type or date; 0 while it has no row
 * (DSN-29, VUE-09, CL-DSN-04, CL-DSN-22).
 */
export async function withdrawnEventCount(db: Reader): Promise<number> {
  const [counter] = await db
    .select({ value: withdrawnEventCounter.value })
    .from(withdrawnEventCounter);
  return counter?.value ?? 0;
}

/**
 * Adds `count` removal decisions to the counter, in the caller's transaction: 1 for a
 * withdrawal or a preview decline, the number of his events for a player-data deletion.
 * Nothing lowers it (DSN-29, CL-DSN-04).
 */
export async function incrementWithdrawnEventCount(tx: Transaction, count: number): Promise<void> {
  const added = checkedCount(count);
  await tx
    .insert(withdrawnEventCounter)
    .values({ value: added })
    .onConflictDoUpdate({
      target: withdrawnEventCounter.id,
      set: { value: sql`${withdrawnEventCounter.value} + ${added}` },
    });
}

/**
 * Raises the counter to `value` when it is lower, as a restore does with the value of
 * the backup's manifest, and never lowers it (DSN-29, CL-DSN-08, CL-TRV-06).
 */
export async function keepWithdrawnCountAtLeast(tx: Transaction, value: number): Promise<void> {
  await tx
    .insert(withdrawnEventCounter)
    .values({ value: checkedCount(value) })
    .onConflictDoUpdate({
      target: withdrawnEventCounter.id,
      set: { value: sql`greatest(${withdrawnEventCounter.value}, excluded.value)` },
    });
}

/**
 * Records the temporary fingerprint of a withdrawn event: the keyed hash of its player,
 * type and day, and its creation instant, nothing else; a second withdrawal of the same
 * player, type and day refreshes that instant (ADR 0017, DSN-29, CL-DSN-06, CL-JOU-24).
 */
export async function recordFingerprint(
  tx: Transaction,
  subject: FingerprintSubject,
): Promise<void> {
  const day = dayOf(subject.reference, await getParam(tx, 'display.timeZone'));
  await writeEntry(
    tx,
    withdrawalFingerprints,
    keyedHash(ledgerKey(), fingerprintText(subject, day)),
  );
}

/**
 * How each of `subjects` stands against the live fingerprints, in their order: `exact`
 * on its own day, `window` on another day within `imports.duplicateMaxDateGapDays` of
 * it, `none` otherwise; both parameters read at each call, then one query. The calendar
 * derivation takes only `exact` as a match (CL-DSN-06, CL-IMP-28, CL-TAX-19). With
 * `recordedAfter`, which a restore alone passes, only the fingerprints whose instant is
 * strictly later answer (CL-TRV-06).
 */
export async function matchesWithdrawalFingerprint(
  db: Reader,
  subjects: readonly FingerprintSubject[],
  recordedAfter?: EpochMs,
): Promise<readonly FingerprintMatch[]> {
  if (subjects.length === 0) {
    return [];
  }
  const params = await getParams(db);
  const candidates = subjects.map((subject) => candidatesOf(params, subject));
  const live = await liveTexts(
    db,
    candidates.flatMap(({ windowTexts }) => windowTexts),
    recordedAfter,
  );
  return candidates.map((each) => matchOf(each, live));
}

/**
 * Erases every fingerprint that `subject` matches, on its day or within the window, when
 * the owner records an event that the import preview flagged: he has taken that fact
 * back (CL-DSN-06, CL-IMP-28).
 */
export async function eraseMatchingFingerprints(
  tx: Transaction,
  subject: FingerprintSubject,
): Promise<void> {
  const { windowTexts } = candidatesOf(await getParams(tx), subject);
  const key = ledgerKey();
  const hashes = windowTexts.map((text) => keyedHash(key, text));
  await tx
    .delete(withdrawalFingerprints)
    .where(inArray(withdrawalFingerprints.fingerprint, hashes));
}

/**
 * Records the deleted-player entry of a player-data deletion: the keyed hash of his
 * identifier and its creation instant, nothing else, used only to delete him again
 * after a restore (CL-JOU-24, CL-DSN-07, CL-TRV-06).
 */
export async function recordDeletedPlayer(tx: Transaction, playerId: string): Promise<void> {
  await writeEntry(tx, deletedPlayerEntries, keyedHash(ledgerKey(), playerKey(playerId)));
}

/** Says whether `playerId` matches a deleted-player entry, as a restore asks (CL-JOU-24, CL-TRV-06). */
export async function isDeletedPlayer(db: Reader, playerId: string): Promise<boolean> {
  const hash = keyedHash(ledgerKey(), playerKey(playerId));
  const rows = await db
    .select({ id: deletedPlayerEntries.id })
    .from(deletedPlayerEntries)
    .where(eq(deletedPlayerEntries.fingerprint, hash));
  return rows.length > 0;
}
