// The background check of the links of saved sources (IMP-17, CL-IMP-25): each new or corrected
// link is opened once through the link-check port, one request at a time, inside the budget of
// the call that runs it; the source is marked "not found" only for a final 404 or 410 or a host
// name that does not resolve, and any other outcome marks nothing and is never retried.
import 'server-only';

import { recordLinkCheck, uncheckedSources } from '@/lib/events';
import { linkCheck } from '@/lib/link-check';
import { getParams } from '@/lib/params';
import { now } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { LinkStatus, UncheckedSource } from '@/lib/events';
import type { LinkVerdict } from '@/lib/link-check';
import type { EpochMs } from '@/lib/time';

/** How many unchecked sources one read gives: the probes of a read are made before the next one. */
const SOURCES_PER_READ = 25;

const MILLISECONDS_PER_SECOND = 1000;

/** The budget of one call: when it must have ended, and the signal that stops a probe in flight. */
export type LinkCheckRun = Readonly<{ endsAt: EpochMs; signal: AbortSignal }>;

/**
 * How a call ended and what it did: `more` when it stopped for its budget, or because its
 * signal stopped a probe, with sources still unchecked; `done` when none is left or the check
 * is off. The counts are those of this call alone.
 */
export type LinkCheckProgress = Readonly<{
  kind: 'more' | 'done';
  checked: number;
  notFound: number;
}>;

/** The stored mark of a verdict: only a page found missing is marked (CL-IMP-25). */
function markOf(verdict: LinkVerdict): LinkStatus | null {
  return verdict === 'not_found' ? 'not_found' : null;
}

/** What the checks of a call have recorded so far. */
type Tally = Readonly<{ checked: number; notFound: number }>;

/** What one call reads once, and uses for every probe. */
type Settings = Readonly<{ timeoutMs: number; run: LinkCheckRun }>;

const NOTHING: Tally = { checked: 0, notFound: 0 };

/**
 * Opens the link of `source` and records the check, unless the budget has no room for the
 * probe's whole timeout or its signal stops it: then nothing is made or recorded and the answer
 * is null. A source that no longer exists counts for nothing.
 */
async function checkSource(
  db: Database,
  settings: Settings,
  { sourceId, url }: UncheckedSource,
): Promise<Tally | null> {
  const { timeoutMs, run } = settings;
  if (now() + timeoutMs > run.endsAt) {
    return null;
  }
  const outcome = await linkCheck().probe(
    { deadline: run.endsAt, signal: run.signal },
    { url, timeoutMs },
  );
  if (!outcome.ok) {
    return null;
  }
  const status = markOf(outcome.value.verdict);
  const recorded = await recordLinkCheck(db, sourceId, status);
  return recorded.ok ? { checked: 1, notFound: status === null ? 0 : 1 } : NOTHING;
}

const sum = (left: Tally, right: Tally): Tally => ({
  checked: left.checked + right.checked,
  notFound: left.notFound + right.notFound,
});

/** What one read of unchecked sources came to: its tally, and how the call ends there, if it does. */
type ReadOutcome = Readonly<{ end: LinkCheckProgress['kind'] | null; tally: Tally }>;

/** Checks the sources of one read, in order, until the call must end. */
async function checkRead(db: Database, settings: Settings): Promise<ReadOutcome> {
  const sources = await uncheckedSources(db, SOURCES_PER_READ);
  if (sources.length === 0) {
    return { end: 'done', tally: NOTHING };
  }
  let tally = NOTHING;
  for (const source of sources) {
    const checked = await checkSource(db, settings, source);
    if (checked === null) {
      return { end: 'more', tally };
    }
    tally = sum(tally, checked);
  }
  return { end: null, tally };
}

/**
 * Opens the links of the sources that were never checked, oldest first, one request at a time,
 * for as long as `run.endsAt` leaves room for a probe's whole timeout, and records each check
 * once (IMP-17, CL-IMP-25, TRV-30): `not_found` for a page found missing, no mark for any other
 * outcome, which is never retried. A probe that `run.signal` stops is a check not made: the
 * source stays unchecked and the call ends with `more`. Nothing is deleted or blocked. With
 * `imports.linkCheckEnabled` off it makes no call. The resume is the sources' own state. It takes
 * the database, never a transaction, so that no caller holds one open across the probes.
 */
export async function processLinkChecks(
  db: Database,
  run: LinkCheckRun,
): Promise<LinkCheckProgress> {
  const params = await getParams(db);
  if (!params.get('imports.linkCheckEnabled')) {
    return { kind: 'done', ...NOTHING };
  }
  const timeoutMs = params.get('imports.linkCheckTimeoutSeconds') * MILLISECONDS_PER_SECOND;
  let tally = NOTHING;
  for (;;) {
    const read = await checkRead(db, { timeoutMs, run });
    tally = sum(tally, read.tally);
    if (read.end !== null) {
      return { kind: read.end, ...tally };
    }
  }
}

/**
 * The instant at which the link check is next due: `at` while `imports.linkCheckEnabled` is on
 * and at least one source is unchecked, and null otherwise (IMP-17, H-IMP-08).
 */
export async function nextDueAt(db: Database | Transaction, at: EpochMs): Promise<EpochMs | null> {
  const params = await getParams(db);
  if (!params.get('imports.linkCheckEnabled')) {
    return null;
  }
  const unchecked = await uncheckedSources(db, 1);
  return unchecked.length === 0 ? null : at;
}
