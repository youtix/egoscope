// The reads of one source in a collection run (COL-13, CL-COL-09): up to
// `collection.readAttempts` reads of its stored address, the first included, each through
// the press-feeds port and the quota guard, counted and never deferred, with a short pause
// before each retry; and the time that a chunk keeps for them before it starts (TRV-30).
import 'server-only';

import { setTimeout as pause } from 'node:timers/promises';

import { withQuota } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type {
  CallContext,
  Feed,
  FeedRead,
  PressFeeds,
  PressFeedsError,
  PressFeedsOutcome,
} from '@/lib/press-feeds';
import type { EpochMs } from '@/lib/time';

// The longest that one read waits for the feed's server: past it the read fails as
// unreachable, and a retry follows if one is left.
const READ_TIMEOUT_MS = 15_000;
// The pause before the second read of a source; each later retry waits that much longer:
// 3, 6, 9 then 12 seconds, so 30 seconds in all at the five reads that the parameter allows
// at most, and 9 seconds at its default of three (CL-COL-09).
const RETRY_PAUSE_STEP_MS = 3000;

/**
 * The address of a source to read, the end of the run's budget, the signal of its calls and
 * the reads allowed in the run.
 */
export type FeedReadRequest = Readonly<{
  url: string;
  endsAt: EpochMs;
  signal: AbortSignal;
  attempts: number;
}>;

/**
 * How the reads of a source ended: its feed with the address that a permanent redirect
 * announced (CL-COL-19), or the last read's error once every read failed; and the reads made.
 */
export type FeedReads =
  | Readonly<{ ok: true; feed: Feed; movedTo: string | null; attempts: number }>
  | Readonly<{ ok: false; error: PressFeedsError; attempts: number }>;

/**
 * The longest that the reads of one source can take at `attempts` reads (COL-13,
 * CL-COL-09, TRV-30): each read's timeout and the pauses before the retries, 3 seconds
 * times 1 + 2 + … + (`attempts` − 1). A chunk starts a source only when that much time is
 * left before the end of its budget, so that every read's deadline falls before it.
 */
export function readsDurationMs(attempts: number): number {
  return attempts * READ_TIMEOUT_MS + (RETRY_PAUSE_STEP_MS * attempts * (attempts - 1)) / 2;
}

/**
 * One read of `request.url` without a known version, counted by the quota guard, which never
 * defers the press feeds (C-10), its deadline 15 seconds away and never past the end of the
 * run's budget (TRV-30).
 */
async function readOnce(
  db: Database,
  feeds: PressFeeds,
  request: FeedReadRequest,
): Promise<PressFeedsOutcome<FeedRead>> {
  const context: CallContext = {
    deadline: toEpochMs(Math.min(now() + READ_TIMEOUT_MS, request.endsAt)),
    signal: request.signal,
  };
  const guarded = await withQuota(
    db,
    { service: 'pressFeeds', estimate: { requests: 1 }, priority: false },
    async () => feeds.readFeed(context, { url: request.url, knownVersion: null }),
  );
  if (!guarded.ok) {
    throw new Error('The quota guard deferred a read of the press feeds, which it never defers.');
  }
  return guarded.value;
}

/**
 * Reads the feed at `request.url` up to `request.attempts` times in all, the first read
 * included (COL-13, CL-COL-09): each read goes through the press-feeds port and
 * `quotas.withQuota` (counted, never deferred) as a read without a known version, with a
 * deadline 15 seconds away and never past `request.endsAt`; after a failed read a retry follows the pause of its rank, 3
 * seconds before the second read, then 3 seconds more before each next one. The first read
 * that succeeds ends them; when every read failed, the last error is the read's. A
 * deferral, and a `not_modified` answer to a read without a known version, are bugs that
 * throw.
 */
export async function readFeed(
  db: Database,
  feeds: PressFeeds,
  request: FeedReadRequest,
): Promise<FeedReads> {
  const readFrom = async (attempt: number): Promise<FeedReads> => {
    const outcome = await readOnce(db, feeds, request);
    if (outcome.ok) {
      if (outcome.value.kind === 'not_modified') {
        throw new Error('A read without a known version came back as not modified.');
      }
      const { feed, movedTo } = outcome.value;
      return { ok: true, feed, movedTo, attempts: attempt };
    }
    if (attempt === request.attempts) {
      return { ok: false, error: outcome.error, attempts: attempt };
    }
    await pause(RETRY_PAUSE_STEP_MS * attempt);
    return readFrom(attempt + 1);
  };
  return readFrom(1);
}
