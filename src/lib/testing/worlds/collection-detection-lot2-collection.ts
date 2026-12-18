// The collection half of the Lot 2 world of collection and detection (module map,
// testing): press sources in each health and activation status, collection runs and the
// articles kept as not relevant. Every outlet and title is invented (ADR 0006).
import { eq } from 'drizzle-orm';

import { articles, pressSources } from '@/lib/db';
import { getParam } from '@/lib/params';
import { now, toEpochMs, userDay } from '@/lib/time';

import {
  insertArticle,
  insertDailyCount,
  insertDeactivation,
  insertGap,
  insertPressSource,
} from '../factories/collection';

import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

/** A press source as the database holds it. */
export type SourceRow = typeof pressSources.$inferSelect;
type ArticleRow = typeof articles.$inferSelect;
type ArticleColumns = Partial<typeof articles.$inferInsert>;

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const WEEK_MS = 604_800_000;
export const MONTH_MS = 2_592_000_000;
// The counters of each of the last days of the working source, and how many days it keeps.
export const COUNTED_DAYS = 3;
const NEW_PER_DAY = 12;
const KEPT_PER_DAY = 4;
const DATED_PER_DAY = 10;
// The consecutive failed runs of the down source of the status scenario (COL-41), and the
// silence period of the silent one (COL-42).
const FAILED_RUNS = 3;
const SILENCE_PERIOD_DAYS = 7;
// The down source of the status scenario was read until four days ago and failed from three
// days ago, down since the second failed run; the gap that its last read found began a day
// before that read (COL-41, COL-46).
const LAST_READ_DAYS_AGO = 4;
const STREAK_DAYS_AGO = 3;
const DOWN_SINCE_DAYS_AGO = 2;

/** The instant `ms` before the clock, as a column takes it. */
export const ago = (ms: number): Date => new Date(now() - ms);
const feed = (name: string): string => `https://feeds.example.test/${name}.xml`;
/** The address of the invented story with the title. */
export const story = (title: string): string =>
  `https://news.example.test/stories/${title.toLowerCase().replaceAll(' ', '-')}`;
/** The owner's day `days` days before the clock, in the owner's zone. */
export const dayAgo = (zone: string, days: number): IsoDate =>
  userDay(toEpochMs(now() - days * DAY_MS), zone);

// The invented sources: the outlet and the feed of each status.
/** The status of a source of `pressSourcesInEveryStatus`. */
export type SourceStatus =
  'working' | 'neverRead' | 'down' | 'silent' | 'deactivated' | 'withdrawn';
export type Outlet = Readonly<{ outlet: string; name: string }>;
const SOURCES: Readonly<Record<SourceStatus, Outlet>> = {
  working: { outlet: 'Harbor City Hoops Daily', name: 'harbor-city-hoops' },
  neverRead: { outlet: 'Lakefront Ledger Sports', name: 'lakefront-ledger' },
  down: { outlet: 'Bayview Herald Sports', name: 'bayview-herald' },
  silent: { outlet: 'Quarry Hill Courier', name: 'quarry-hill' },
  deactivated: { outlet: 'Pinecrest Press Box', name: 'pinecrest' },
  withdrawn: { outlet: 'Old Mill Gazette', name: 'old-mill' },
};
/** What `pressSourcesInEveryStatus` gives: one source per status. */
export type SourcesByStatus = Readonly<Record<SourceStatus, SourceRow>>;

// The outlets of the other scenarios, each its own, so that no scenario writes on the source
// of another: the one of the kept, queued and sourcing articles (the runs have theirs).
const OWN_SOURCES = {
  kept: { outlet: 'Copperfield Courier Sports', name: 'copperfield-courier' },
  queued: { outlet: 'Summit Lane Sports Desk', name: 'summit-lane' },
  sourcing: { outlet: 'Marlow Bay Sports Wire', name: 'marlow-bay' },
} as const satisfies Readonly<Record<string, Outlet>>;
// The source that a scenario other than the status one writes its articles on.
type OwnSource = keyof typeof OWN_SOURCES;

/** The columns of a source that is read and brings articles, since `since` (COL-40). */
export const workingColumns = (since: Date, lastReadAt: Date): Partial<SourceRow> => ({
  healthStatus: 'working',
  firstSuccessfulReadAt: since,
  lastSuccessfulReadAt: lastReadAt,
  lastNewArticleAt: lastReadAt,
  healthStatusChangedAt: since,
});

/** The columns that make a source what its status says, as of the clock (COL-09, COL-40 to COL-43). */
function statusColumns(status: SourceStatus): Partial<SourceRow> {
  switch (status) {
    case 'working': {
      return workingColumns(ago(MONTH_MS), ago(HOUR_MS));
    }
    case 'down': {
      return {
        healthStatus: 'down',
        firstSuccessfulReadAt: ago(MONTH_MS),
        lastSuccessfulReadAt: ago(LAST_READ_DAYS_AGO * DAY_MS),
        consecutiveFailedRuns: FAILED_RUNS,
        failureStreakStartedAt: ago(STREAK_DAYS_AGO * DAY_MS),
        healthStatusChangedAt: ago(DOWN_SINCE_DAYS_AGO * DAY_MS),
        proposedFeedUrl: feed('bayview-herald-moved'),
      };
    }
    case 'silent': {
      // Read without a new article for the whole silence period: silent since it ended.
      return {
        healthStatus: 'silent',
        firstSuccessfulReadAt: ago(MONTH_MS),
        lastSuccessfulReadAt: ago(HOUR_MS),
        silencePeriodDays: SILENCE_PERIOD_DAYS,
        lastNewArticleAt: ago(MONTH_MS),
        healthStatusChangedAt: ago(MONTH_MS - SILENCE_PERIOD_DAYS * DAY_MS),
      };
    }
    case 'deactivated': {
      return { activationStatus: 'deactivated' };
    }
    case 'withdrawn': {
      return { activationStatus: 'withdrawn', withdrawnAt: ago(WEEK_MS) };
    }
    case 'neverRead': {
      return {};
    }
  }
}

/** The counters of the last days of the working source (COL-11). */
async function writeCounters(db: Database, pressSourceId: number): Promise<void> {
  const zone = await getParam(db, 'display.timeZone');
  const overrides = {
    newArticles: NEW_PER_DAY,
    prefilterKept: KEPT_PER_DAY,
    exactlyDated: DATED_PER_DAY,
  };
  for (let days = 0; days < COUNTED_DAYS; days += 1) {
    const collectedOn = dayAgo(zone, days);
    await insertDailyCount(db, { pressSourceId, collectedOn, overrides });
  }
}

// The gap that the down source's last read found: its feed's oldest item is an hour older (COL-46).
const GAP_START_MS = (LAST_READ_DAYS_AGO + 1) * DAY_MS;
const GAP_END_MS = LAST_READ_DAYS_AGO * DAY_MS + HOUR_MS;
const GAP_DETECTED_MS = LAST_READ_DAYS_AGO * DAY_MS;

// What a source of a status carries beside its columns: counters, a gap or a deactivation
// (COL-11, COL-46).
const COMPANIONS: Partial<
  Record<SourceStatus, (db: Database, pressSourceId: number) => Promise<unknown>>
> = {
  working: writeCounters,
  down: async (db, pressSourceId) => {
    const overrides = {
      gapStartAt: ago(GAP_START_MS),
      gapEndAt: ago(GAP_END_MS),
      detectedAt: ago(GAP_DETECTED_MS),
    };
    return insertGap(db, { pressSourceId, overrides });
  },
  deactivated: async (db, pressSourceId) => insertDeactivation(db, { pressSourceId }),
};

/**
 * The source of the outlet under its feed address: the one that is there already, or the
 * one written with `columns`, which says so.
 */
export async function sourceWritten(
  db: Database,
  { outlet, name }: Outlet,
  columns: Partial<SourceRow>,
): Promise<Readonly<{ source: SourceRow; isNew: boolean }>> {
  const [held] = await db
    .select()
    .from(pressSources)
    .where(eq(pressSources.feedUrl, feed(name)));
  if (held !== undefined) {
    return { source: held, isNew: false };
  }
  const own = { outletName: outlet, feedUrl: feed(name), feedUrlKey: feed(name) };
  const source = await insertPressSource(db, { overrides: { ...own, ...columns } });
  return { source, isNew: true };
}

/** The source of a status, written first with what its status carries when none is there. */
async function statusSource(db: Database, status: SourceStatus): Promise<SourceRow> {
  const { source, isNew } = await sourceWritten(db, SOURCES[status], statusColumns(status));
  if (isNew) {
    await COMPANIONS[status]?.(db, source.id);
  }
  return source;
}

/**
 * Press sources in each health status (COL-40) and activation status (COL-09, COL-10): a
 * working one with three days of indicators (COL-11), one never read, one down for three
 * runs that proposes a new address (COL-41, COL-43) and shows a possible gap (COL-46), one
 * silent for its period (COL-42), one deactivated and one withdrawn, the dates of each
 * agreeing with its status. It writes no incident: the incident that COL-41 opens when a
 * source goes down and the warning of COL-42 for a silent one are left out of this world.
 * Once applied, it is left as it is and gives the rows it found.
 */
export async function pressSourcesInEveryStatus(db: Database): Promise<SourcesByStatus> {
  return {
    working: await statusSource(db, 'working'),
    neverRead: await statusSource(db, 'neverRead'),
    down: await statusSource(db, 'down'),
    silent: await statusSource(db, 'silent'),
    deactivated: await statusSource(db, 'deactivated'),
    withdrawn: await statusSource(db, 'withdrawn'),
  };
}

/**
 * The working source of the scenario that owns it, written first when none is there: read
 * an hour ago and bringing articles for a month, its last new article the instant that its
 * latest article was first collected, `lastNewArticleAt`, so that its articles agree with
 * its dates (COL-40).
 */
export async function ownSource(
  db: Database,
  which: OwnSource,
  lastNewArticleAt: Date,
): Promise<SourceRow> {
  const columns = { ...workingColumns(ago(MONTH_MS), ago(HOUR_MS)), lastNewArticleAt };
  const { source } = await sourceWritten(db, OWN_SOURCES[which], columns);
  return source;
}

/** An article of the source, titled with its outlet, its columns replaced by `overrides` (COL-25). */
export async function article(
  db: Database,
  of: Readonly<{ source: SourceRow; title: string }>,
  overrides: ArticleColumns = {},
): Promise<ArticleRow> {
  const { source, title } = of;
  const columns = {
    title,
    titleKey: title.toLowerCase(),
    outletName: source.outletName,
    link: story(title),
  };
  return insertArticle(db, { pressSourceId: source.id, overrides: { ...columns, ...overrides } });
}

// Every reason that an article is kept as not relevant (CL-DET-01, CL-DET-12, CL-DET-27).
const REASONS: readonly ArticleRow['notRelevantReasons'][number][] = [
  'no_followed_player',
  'no_fact',
  'below_threshold',
  'below_coverage_threshold',
  'old_fact',
  'already_reported_by_backtest',
  'type_rejected_or_withdrawn',
  'proposal_rejected',
  'detached_by_user',
];
// A kept article was published three hours ago, collected two hours ago and judged not
// relevant an hour ago, when its retention clock started.
const KEPT_PUBLISHED_HOURS_AGO = 3;
const KEPT_COLLECTED_HOURS_AGO = 2;
const keptTitle = (reason: string): string =>
  `Kept article of the reason ${reason.replaceAll('_', ' ')}`;

/**
 * One kept article for each reason an article is not relevant (CL-DET-01, DET-16): of a
 * source of their own, published three hours ago and collected two hours ago, their processing
 * status not relevant, their retention clock started an hour ago. Once applied, it is left as it is and gives null.
 */
export async function keptNotRelevantArticles(db: Database): Promise<number | null> {
  const source = await ownSource(db, 'kept', ago(KEPT_COLLECTED_HOURS_AGO * HOUR_MS));
  const first = eq(articles.link, story(keptTitle('no_followed_player')));
  if ((await db.$count(articles, first)) > 0) {
    return null;
  }
  for (const reason of REASONS) {
    const kept: ArticleColumns = {
      processingStatus: 'not_relevant',
      notRelevantReasons: [reason],
      retainedPublishedAt: ago(KEPT_PUBLISHED_HOURS_AGO * HOUR_MS),
      firstCollectedAt: ago(KEPT_COLLECTED_HOURS_AGO * HOUR_MS),
      retentionClockStartedAt: ago(HOUR_MS),
    };
    await article(db, { source, title: keptTitle(reason) }, kept);
  }
  return REASONS.length;
}
