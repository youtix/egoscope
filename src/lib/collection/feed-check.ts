// The press feeds in the installation check (TRV-47, Lot 2 part): each active source read
// once through the press-feeds port and the quota guard, with one plain-English result per
// source and an overall one. Nothing is stored but the use that the quota guard counts.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import { pressSources } from '@/lib/db';
import { pressFeeds } from '@/lib/press-feeds';
import { withQuota } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { CallContext, PressFeeds, PressFeedsError } from '@/lib/press-feeds';

// The time that the owner waits for the whole check, which every read shares (TRV-47).
const CHECK_DEADLINE_MS = 20_000;

/** The overall result of the press feeds: every active source read, one failed, none active, or no reading possible. */
export type FeedCheckStatus = 'succeeded' | 'failed' | 'no_source' | 'not_configured';

/** The result of one active source: read, or the port's error, with its sentence. */
export type FeedCheckLine = Readonly<{
  pressSourceId: number;
  outletName: string;
  outcome: Readonly<{ ok: true }> | Readonly<{ ok: false; error: PressFeedsError }>;
  sentence: string;
}>;

/** The press feeds' part of the installation check: its overall line and one line per active source. */
export type FeedCheck = Readonly<{
  overall: Readonly<{ status: FeedCheckStatus; sentence: string }>;
  sources: readonly FeedCheckLine[];
}>;

type ActiveSource = Readonly<{ id: number; outletName: string; feedUrl: string }>;

/** What the owner reads of a failed read of a source in the check, and what to do about it. */
function failureSentence(error: PressFeedsError): string {
  switch (error.kind) {
    case 'unreachable': {
      return sentence('collection.feedCheckUnreachable');
    }
    case 'http_error': {
      return sentence('collection.feedCheckHttpError', { status: String(error.status) });
    }
    case 'requires_identification': {
      return sentence('collection.feedCheckRequiresIdentification');
    }
    case 'not_a_feed': {
      return sentence('collection.feedCheckNotAFeed');
    }
    case 'unreadable': {
      return sentence('collection.feedCheckUnreadable');
    }
  }
}

/** Reads the feed of `source` once, counted by the quota guard, which never defers the press feeds (C-10). */
async function checkSource(
  db: Database,
  { feeds, context }: Readonly<{ feeds: PressFeeds; context: CallContext }>,
  source: ActiveSource,
): Promise<FeedCheckLine> {
  const guarded = await withQuota(
    db,
    { service: 'pressFeeds', estimate: { requests: 1 }, priority: true },
    async () => feeds.readFeed(context, { url: source.feedUrl, knownVersion: null }),
  );
  if (!guarded.ok) {
    throw new Error('The quota guard deferred a read of the press feeds, which it never defers.');
  }
  const read = guarded.value;
  const named = { pressSourceId: source.id, outletName: source.outletName };
  return read.ok
    ? { ...named, outcome: { ok: true }, sentence: sentence('collection.feedCheckRead') }
    : {
        ...named,
        outcome: { ok: false, error: read.error },
        sentence: failureSentence(read.error),
      };
}

/** The overall line of the lines of the active sources. */
function overallOf(lines: readonly FeedCheckLine[]): FeedCheck['overall'] {
  if (lines.length === 0) {
    return { status: 'no_source', sentence: sentence('collection.feedCheckNoSource') };
  }
  return lines.every((line) => line.outcome.ok)
    ? { status: 'succeeded', sentence: sentence('collection.feedCheckAllRead') }
    : { status: 'failed', sentence: sentence('collection.feedCheckSomeFailed') };
}

/**
 * The press feeds' part of the installation check (TRV-47, section 1.10): reads each active
 * source once, all at the same time and within one shared deadline, through the press-feeds
 * port and `quotas.withQuota` (counted, never deferred), as a read without a known version,
 * and stores nothing else. Gives one line per active source, by outlet name, read or failed
 * with the port's error, each with its plain-English sentence and what to do, and an overall
 * line; with no active source the overall line says so without failing, and when this
 * installation reads no press feed it says so and nothing is read. A call that only answers
 * the owner writes no journal entry (CL-TRV-31).
 */
export async function checkFeeds(db: Database): Promise<FeedCheck> {
  const access = pressFeeds();
  if (!access.ok) {
    return {
      overall: {
        status: 'not_configured',
        sentence: sentence('collection.feedCheckNotConfigured'),
      },
      sources: [],
    };
  }
  const active = await db
    .select({
      id: pressSources.id,
      outletName: pressSources.outletName,
      feedUrl: pressSources.feedUrl,
    })
    .from(pressSources)
    .where(eq(pressSources.activationStatus, 'active'))
    .orderBy(asc(pressSources.outletName), asc(pressSources.id));
  const context: CallContext = {
    deadline: toEpochMs(now() + CHECK_DEADLINE_MS),
    signal: new AbortController().signal,
  };
  const lines = await Promise.all(
    active.map(async (source) => checkSource(db, { feeds: access.feeds, context }, source)),
  );
  return { overall: overallOf(lines), sources: lines };
}
