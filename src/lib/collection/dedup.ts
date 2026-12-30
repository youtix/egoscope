import 'server-only';

import { createHash } from 'node:crypto';

import { and, eq, gt, lt, sql } from 'drizzle-orm';

import { articles, articleSightings, dedupTraces, pressSourceDailyCounts } from '@/lib/db';
import { cleanLink } from '@/lib/stats-engine';
import { userDay } from '@/lib/time';

import { plainExcerpt, titleKey } from './item-forms';
import { storableIdentifier, storableOutlet, storableTitleKey } from './item-limits';

import type { Language, RetainedInstant } from './dating';
import type { PressSourceRow } from './types';
import type { Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

/**
 * A feed item that passed the checks of COL-17 and COL-18 and was dated (COL-19 to
 * COL-22): its feed identifier, trimmed, and origin outlet as the feed gives them, its
 * link and title as published, its excerpt with the feed's markup, its language, and its
 * retained instant with its precision. Its link is one that can be stored (`checkItem`);
 * an identifier or an origin outlet may still be too long to be (`recordItem`).
 */
export type CollectedItem = Readonly<{
  identifier: string | null;
  link: string;
  title: string;
  originOutlet: string | null;
  excerpt: string | null;
  language: Language;
  retained: Pick<RetainedInstant, 'at' | 'precision'>;
}>;

/**
 * The read that found an item: its source, the collection run, the instant of the read,
 * which is the item's first collection, and the parameters in force.
 */
export type ItemRead = Readonly<{
  source: Pick<PressSourceRow, 'id' | 'outletName'>;
  taskRunId: number | null;
  collectedAt: EpochMs;
  params: ParamReader;
}>;

/**
 * What became of an item: a new article stored, an article already known, or an item
 * whose cleaned link a deduplication trace holds, not stored (COL-30, COL-34).
 */
export type ItemOutcome =
  Readonly<{ kind: 'new' | 'known'; articleId: number }> | Readonly<{ kind: 'traced' }>;

const HOUR_MS = 3_600_000;

/**
 * An item as deduplication compares and stores it: its link cleaned (COL-28), its feed
 * identifier, its outlet (COL-06) and its title key (COL-30), each as its index can hold
 * it, with the item and the read that found it.
 */
type Candidate = Readonly<{
  link: string;
  identifier: string | null;
  outletName: string;
  key: string;
  item: CollectedItem;
  read: ItemRead;
}>;

/**
 * The SHA-256 of a cleaned link, as a deduplication trace keeps it in `link_sha256`
 * (COL-34): a plain `Uint8Array`, the column's data type. It is the one digest that every
 * reader and writer of a trace uses.
 */
export const linkDigest = (link: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(link).digest());

/** The article that holds the cleaned link (COL-28, COL-30). */
async function articleWithLink(tx: Transaction, { link }: Candidate): Promise<number | undefined> {
  const [row] = await tx.select({ id: articles.id }).from(articles).where(eq(articles.link, link));
  return row?.id;
}

/**
 * The article that the source saw with the same feed identifier (COL-30, CL-COL-01); none
 * for an item without one, since no identifier equals a missing one.
 */
async function articleWithIdentifier(
  tx: Transaction,
  { identifier, read }: Candidate,
): Promise<number | undefined> {
  if (identifier === null) {
    return undefined;
  }
  const [row] = await tx
    .select({ id: articleSightings.articleId })
    .from(articleSightings)
    .where(
      and(
        eq(articleSightings.pressSourceId, read.source.id),
        eq(articleSightings.feedItemId, identifier),
      ),
    );
  return row?.id;
}

/**
 * The article of the same outlet and title key whose retained instant is less than
 * `collection.titleDedupWindowHours` from the item's (COL-30), the nearest when several
 * are. An item whose title key is empty is never known by its title, since an empty key
 * says nothing about the article: no query is made.
 */
async function articleWithTitle(
  tx: Transaction,
  { outletName, key, item, read }: Candidate,
): Promise<number | undefined> {
  if (key === '') {
    return undefined;
  }
  const window = read.params.get('collection.titleDedupWindowHours') * HOUR_MS;
  const instant = sql.param(new Date(item.retained.at), articles.retainedPublishedAt);
  const after = new Date(item.retained.at - window);
  const before = new Date(item.retained.at + window);
  const [row] = await tx
    .select({ id: articles.id })
    .from(articles)
    .where(
      and(
        eq(articles.outletName, outletName),
        eq(articles.titleKey, key),
        gt(articles.retainedPublishedAt, after),
        lt(articles.retainedPublishedAt, before),
      ),
    )
    .orderBy(
      sql`abs(extract(epoch from ${articles.retainedPublishedAt} - ${instant}::timestamptz))`,
    );
  return row?.id;
}

/** Whether a deduplication trace holds the cleaned link (COL-34). */
async function isTraced(tx: Transaction, { link }: Candidate): Promise<boolean> {
  const [row] = await tx
    .select({ id: dedupTraces.id })
    .from(dedupTraces)
    .where(eq(dedupTraces.linkSha256, linkDigest(link)));
  return row !== undefined;
}

/**
 * Records that the source saw the article, with the item's feed identifier, unless it
 * already did, or its identifier already names another of its articles (COL-31,
 * CL-COL-01).
 */
async function addSighting(
  tx: Transaction,
  articleId: number,
  { identifier, read }: Candidate,
): Promise<void> {
  await tx
    .insert(articleSightings)
    .values({
      articleId,
      pressSourceId: read.source.id,
      feedItemId: identifier,
      firstSeenAt: new Date(read.collectedAt),
    })
    .onConflictDoNothing();
}

/**
 * Adds a new article to its first source's counts of the day of first collection, in the
 * owner's zone: one more new article, and one more exactly dated when it is (CL-COL-21).
 */
async function countNewArticle(tx: Transaction, { item, read }: Candidate): Promise<void> {
  const exactlyDated = item.retained.precision === 'exact' ? 1 : 0;
  await tx
    .insert(pressSourceDailyCounts)
    .values({
      pressSourceId: read.source.id,
      collectedOn: userDay(read.collectedAt, read.params.get('display.timeZone')),
      newArticles: 1,
      exactlyDated,
    })
    .onConflictDoUpdate({
      target: [pressSourceDailyCounts.pressSourceId, pressSourceDailyCounts.collectedOn],
      set: {
        newArticles: sql`${pressSourceDailyCounts.newArticles} + 1`,
        exactlyDated: sql`${pressSourceDailyCounts.exactlyDated} + ${exactlyDated}`,
      },
    });
}

/** Stores a new article with the COL-25 minimum, its first sighting and its counts. */
async function storeArticle(tx: Transaction, candidate: Candidate): Promise<number> {
  const { link, outletName, key, item, read } = candidate;
  const [row] = await tx
    .insert(articles)
    .values({
      title: item.title,
      titleKey: key,
      outletName,
      link,
      retainedPublishedAt: new Date(item.retained.at),
      retainedPublishedAtPrecision: item.retained.precision,
      firstCollectedAt: new Date(read.collectedAt),
      language: item.language,
      excerpt: plainExcerpt(item.excerpt, read.params.get('collection.excerptMaxLength')),
      firstPressSourceId: read.source.id,
      firstTaskRunId: read.taskRunId,
    })
    .returning({ id: articles.id });
  if (row === undefined) {
    throw new Error('The insert of an article returned no row.');
  }
  await addSighting(tx, row.id, candidate);
  await countNewArticle(tx, candidate);
  return row.id;
}

/**
 * Deduplicates a feed item before detection sees it (COL-30 to COL-34), in the run's
 * transaction `tx`. The item is a known article when its link cleaned of the ad-tracking
 * parameters (COL-28, CL-COL-23) is an article's, or its source already saw an article
 * with the same feed identifier (CL-COL-01), or its outlet has an article of the same
 * title key whose retained instant is less than `collection.titleDedupWindowHours` from
 * its own; an item whose title key is empty is never known by its title. A known article
 * only gains a sighting in a new source (COL-31) and is never changed (COL-23), so it
 * never goes back to detection (COL-33). Otherwise an item whose
 * cleaned link a deduplication trace holds is not stored (COL-34); any other becomes a
 * new article to analyze, reduced to the COL-25 minimum, with its origin outlet when the
 * feed names one, else its source's name (COL-06), its first sighting and its source's
 * daily counts (CL-COL-21). Distinct articles about one fact all stay (COL-32), and
 * nothing beyond the feed is read (COL-26). An identifier, an origin outlet or a title key
 * too long for its index (`item-limits.ts`) is taken as none: the item has no identifier
 * (CL-COL-01), its source's name is its outlet (COL-06), and it is never known by its
 * title (CL-COL-25).
 */
export async function recordItem(
  tx: Transaction,
  item: CollectedItem,
  read: ItemRead,
): Promise<ItemOutcome> {
  const candidate: Candidate = {
    link: cleanLink(item.link),
    identifier: storableIdentifier(item.identifier),
    outletName: storableOutlet(item.originOutlet) ?? read.source.outletName,
    key: storableTitleKey(titleKey(item.title)),
    item,
    read,
  };
  const known =
    (await articleWithLink(tx, candidate)) ??
    (await articleWithIdentifier(tx, candidate)) ??
    (await articleWithTitle(tx, candidate));
  if (known !== undefined) {
    await addSighting(tx, known, candidate);
    return { kind: 'known', articleId: known };
  }
  return (await isTraced(tx, candidate))
    ? { kind: 'traced' }
    : { kind: 'new', articleId: await storeArticle(tx, candidate) };
}
