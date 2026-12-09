// The collection half of the Lot 2 world of collection and detection (module map,
// testing): press sources in each health and activation status, collection runs and the
// articles kept as not relevant. Every outlet and title is invented (ADR 0006).
import { eq, inArray } from 'drizzle-orm';

import { articles, collectionSourceReads, pressSources } from '@/lib/db';
import { getParam } from '@/lib/params';
import { now, toEpochMs, userDay } from '@/lib/time';

import {
  insertArticle,
  insertCollectionRun,
  insertDailyCount,
  insertDeactivation,
  insertGap,
  insertPressSource,
  insertSourceRead,
} from '../factories/collection';
import { firstRow } from '../rows';

import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

type SourceRow = typeof pressSources.$inferSelect;
type ArticleRow = typeof articles.$inferSelect;
type ArticleColumns = Partial<typeof articles.$inferInsert>;
type ReadColumns = Partial<typeof collectionSourceReads.$inferInsert>;

export const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 604_800_000;
const MONTH_MS = 2_592_000_000;
// The counters of each of the last days of the working source, and how many days it keeps.
export const COUNTED_DAYS = 3;
const NEW_PER_DAY = 12;
const KEPT_PER_DAY = 4;
const DATED_PER_DAY = 10;
// The failed runs of the down source and the attempts of a failed read, and the silence period.
export const FAILED_ATTEMPTS = 3;
const SILENCE_PERIOD_DAYS = 7;

/** The instant `ms` before the clock, as a column takes it. */
export const ago = (ms: number): Date => new Date(now() - ms);
const feed = (name: string): string => `https://feeds.example.test/${name}.xml`;
/** The address of the invented story with the title. */
export const story = (title: string): string =>
  `https://news.example.test/stories/${title.toLowerCase().replaceAll(' ', '-')}`;
/** The owner's day `days` days before the clock, in the owner's zone. */
export const dayAgo = (zone: string, days: number): IsoDate =>
  userDay(toEpochMs(now() - days * DAY_MS), zone);

// The invented sources: the statuses, in the order they are written, and the outlet and the
// feed of each.
const STATUSES = ['working', 'neverRead', 'down', 'silent', 'deactivated', 'withdrawn'] as const;
/** The status of a source of `pressSourcesInEveryStatus`. */
export type SourceStatus = (typeof STATUSES)[number];
const SOURCES: Readonly<Record<SourceStatus, Readonly<{ outlet: string; name: string }>>> = {
  working: { outlet: 'Harbor City Hoops Daily', name: 'harbor-city-hoops' },
  neverRead: { outlet: 'Lakefront Ledger Sports', name: 'lakefront-ledger' },
  down: { outlet: 'Bayview Herald Sports', name: 'bayview-herald' },
  silent: { outlet: 'Quarry Hill Courier', name: 'quarry-hill' },
  deactivated: { outlet: 'Pinecrest Press Box', name: 'pinecrest' },
  withdrawn: { outlet: 'Old Mill Gazette', name: 'old-mill' },
};
/** What `pressSourcesInEveryStatus` gives: one source per status. */
export type SourcesByStatus = Readonly<Record<SourceStatus, SourceRow>>;

/** The columns that make a source what its status says, as of the clock (COL-09, COL-40 to COL-43). */
function statusColumns(status: SourceStatus): Partial<SourceRow> {
  const read = { firstSuccessfulReadAt: ago(MONTH_MS), lastSuccessfulReadAt: ago(HOUR_MS) };
  switch (status) {
    case 'working': {
      return { ...read, healthStatus: 'working', lastNewArticleAt: ago(HOUR_MS) };
    }
    case 'down': {
      return {
        ...read,
        healthStatus: 'down',
        consecutiveFailedRuns: FAILED_ATTEMPTS,
        failureStreakStartedAt: ago(DAY_MS),
        proposedFeedUrl: feed('bayview-herald-moved'),
      };
    }
    case 'silent': {
      const silence = { silencePeriodDays: SILENCE_PERIOD_DAYS, lastNewArticleAt: ago(MONTH_MS) };
      return { ...read, healthStatus: 'silent', ...silence };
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

// What a source of a status carries beside its columns: counters, a gap or a deactivation
// (COL-11, COL-46).
const COMPANIONS: Partial<
  Record<SourceStatus, (db: Database, pressSourceId: number) => Promise<unknown>>
> = {
  working: writeCounters,
  down: async (db, pressSourceId) => insertGap(db, { pressSourceId }),
  deactivated: async (db, pressSourceId) => insertDeactivation(db, { pressSourceId }),
};

/** Writes the six sources, each with what its status carries. */
async function writeSources(db: Database): Promise<void> {
  for (const status of STATUSES) {
    const { outlet, name } = SOURCES[status];
    const own = { outletName: outlet, feedUrl: feed(name), feedUrlKey: feed(name) };
    const written = await insertPressSource(db, {
      overrides: { ...own, ...statusColumns(status) },
    });
    await COMPANIONS[status]?.(db, written.id);
  }
}

/** The six sources of the world, by status, written first when none is there. */
export async function sourcesOf(db: Database): Promise<SourcesByStatus> {
  const addresses = STATUSES.map((status) => feed(SOURCES[status].name));
  const held = async () =>
    db.select().from(pressSources).where(inArray(pressSources.feedUrl, addresses));
  const before = await held();
  if (before.length === 0) {
    await writeSources(db);
  }
  const rows = await held();
  const pick = (status: SourceStatus): SourceRow =>
    firstRow(
      rows.filter(({ feedUrl }) => feedUrl === feed(SOURCES[status].name)),
      `the ${status} source`,
    );
  return {
    working: pick('working'),
    neverRead: pick('neverRead'),
    down: pick('down'),
    silent: pick('silent'),
    deactivated: pick('deactivated'),
    withdrawn: pick('withdrawn'),
  };
}

/**
 * Press sources in each health status (COL-40) and activation status (COL-09, COL-10): a
 * working one with three days of indicators (COL-11), one never read, one down for three
 * runs that proposes a new address (COL-41, COL-43) and shows a possible gap (COL-46), one
 * silent for its period (COL-42), one deactivated and one withdrawn. Once applied, it is
 * left as it is and gives the rows it found.
 */
export async function pressSourcesInEveryStatus(db: Database): Promise<SourcesByStatus> {
  return sourcesOf(db);
}

/** An article of the source, titled, its columns replaced by `overrides` (COL-25). */
export async function article(
  db: Database,
  of: Readonly<{ sourceId: number; title: string }>,
  overrides: ArticleColumns = {},
): Promise<ArticleRow> {
  const { sourceId, title } = of;
  const columns = { title, titleKey: title.toLowerCase(), link: story(title) };
  return insertArticle(db, { pressSourceId: sourceId, overrides: { ...columns, ...overrides } });
}

// The articles that the earlier run recorded, and the one that the later run's catch-up did.
const EARLIER_TITLES = [
  'Harbor City edges the Lakeshore team in overtime',
  'Guard from Harbor City returns after a short rest',
];
const CATCH_UP_TITLE = 'Coach praises the bench of Harbor City';
const FAILED_READ = { outcome: 'failure', failureReason: 'unreachable' } as const;

/** A run of `news-collection` that ended `ms` before the clock. */
async function runEndedAgo(db: Database, ms: number) {
  const at = ago(ms);
  return insertCollectionRun(db, { overrides: { dueAt: at, startedAt: at, finishedAt: at } });
}

/** The read of the source in the run, one new item unless `overrides` says otherwise. */
async function readOf(
  db: Database,
  ids: Readonly<{ taskRunId: number; pressSourceId: number }>,
  overrides: ReadColumns,
): Promise<void> {
  await insertSourceRead(db, { ...ids, overrides: { itemsRead: 1, newArticles: 1, ...overrides } });
}

/** The reads of the two runs: the first one, the catch-up of the later one, and the failed read. */
async function writeReads(
  db: Database,
  ids: Readonly<{ earlier: number; later: number; working: number; down: number }>,
): Promise<void> {
  const items = EARLIER_TITLES.length;
  const first = { readAt: ago(DAY_MS), itemsRead: items, newArticles: items };
  await readOf(db, { taskRunId: ids.earlier, pressSourceId: ids.working }, first);
  const catchUp = {
    readAt: ago(HOUR_MS),
    catchUpReferenceAt: ago(DAY_MS),
    uncollectedPeriodStartAt: ago(DAY_MS),
    uncollectedPeriodEndAt: ago(HOUR_MS),
  };
  await readOf(db, { taskRunId: ids.later, pressSourceId: ids.working }, catchUp);
  const none = { itemsRead: 0, newArticles: 0 };
  const failure = { readAt: ago(HOUR_MS), readAttempts: FAILED_ATTEMPTS, ...none, ...FAILED_READ };
  await readOf(db, { taskRunId: ids.later, pressSourceId: ids.down }, failure);
}

/**
 * Two collection runs of the press sources (COL-13, COL-45, COL-48, CL-COL-07): the
 * earlier one read the working source and recorded two articles; the later one found the
 * down source unreachable after three attempts and read the working one as a catch-up of
 * the period that no run had read, recording one more article. Once applied, it is left
 * as it is, and gives null.
 */
export async function collectionRunsWithAFailedSource(db: Database): Promise<number | null> {
  const { working, down } = await sourcesOf(db);
  const read = eq(collectionSourceReads.pressSourceId, down.id);
  if ((await db.$count(collectionSourceReads, read)) > 0) {
    return null;
  }
  const earlier = await runEndedAgo(db, DAY_MS);
  const later = await runEndedAgo(db, HOUR_MS);
  for (const title of EARLIER_TITLES) {
    await article(db, { sourceId: working.id, title }, { firstTaskRunId: earlier.id });
  }
  await article(db, { sourceId: working.id, title: CATCH_UP_TITLE }, { firstTaskRunId: later.id });
  await writeReads(db, {
    earlier: earlier.id,
    later: later.id,
    working: working.id,
    down: down.id,
  });
  return later.id;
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
const keptTitle = (reason: string): string =>
  `Kept article of the reason ${reason.replaceAll('_', ' ')}`;

/**
 * One kept article for each reason an article is not relevant (CL-DET-01, COL-33, DET-16):
 * of the working source, its processing status not relevant, its retention clock started
 * now. Once applied, it is left as it is and gives null.
 */
export async function keptNotRelevantArticles(db: Database): Promise<number | null> {
  const { working } = await sourcesOf(db);
  const first = eq(articles.link, story(keptTitle('no_followed_player')));
  if ((await db.$count(articles, first)) > 0) {
    return null;
  }
  for (const reason of REASONS) {
    await article(
      db,
      { sourceId: working.id, title: keptTitle(reason) },
      {
        processingStatus: 'not_relevant',
        notRelevantReasons: [reason],
        retentionClockStartedAt: ago(HOUR_MS),
      },
    );
  }
  return REASONS.length;
}
