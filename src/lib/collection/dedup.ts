import 'server-only';

import { createHash } from 'node:crypto';

import { and, eq, gt, lt, sql } from 'drizzle-orm';

import { articles, articleSightings, dedupTraces, pressSourceDailyCounts } from '@/lib/db';
import { cleanLink } from '@/lib/stats-engine';
import { userDay } from '@/lib/time';

import type { Language, RetainedInstant } from './dating';
import type { PressSourceRow } from './types';
import type { Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

/**
 * A feed item that passed the checks of COL-17 and COL-18 and was dated (COL-19 to
 * COL-22): its feed identifier, trimmed, and origin outlet as the feed gives them, its
 * link and title as published, its excerpt with the feed's markup, its language, and its
 * retained instant with its precision.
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

// The markup of an excerpt (COL-27): a comment; a script or a style with its content; a
// tag that ends a line or a block, which separates words; any other tag, which does not.
const COMMENT = /<!--[\s\S]*?-->/gu;
const SCRIPT_OR_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const BLOCK_TAG = /<\/?(?:p|br|hr|div|li|ul|ol|h[1-6]|blockquote|table|tr|td|th)\b[^>]*>/giu;
const OTHER_TAG = /<\/?[a-z][^>]*>/giu;
// The character references an excerpt may carry: in decimal, in hexadecimal or by name.
const CHARACTER_REFERENCE = /&(?:#\d+|#x[\da-f]+|[a-z]+);/giu;
const NAMED_CHARACTERS: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u{A0}'],
]);
const HEXADECIMAL = 16;
// The code points a character reference may name: Unicode scalar values, no surrogate.
const LAST_CODE_POINT = 0x10_ff_ff;
const FIRST_SURROGATE = 0xd8_00;
const LAST_SURROGATE = 0xdf_ff;
const WHITE_SPACE = /\s+/gu;
// One character as Postgres counts it (`char_length`, COL-27): a code point, a surrogate
// pair kept whole.
const CHARACTER = /./gsu;
// The title key of COL-30: the marks that NFKD splits from their letters, and punctuation.
const MARKS = /\p{M}/gu;
const PUNCTUATION = /\p{P}/gu;

/**
 * An item as deduplication compares it: its link cleaned (COL-28), its outlet (COL-06)
 * and its title key (COL-30), with the item and the read that found it.
 */
type Candidate = Readonly<{
  link: string;
  outletName: string;
  key: string;
  item: CollectedItem;
  read: ItemRead;
}>;

/**
 * The comparison form of a feed address (CL-COL-18, COL-07): the cleaning of COL-28,
 * which lower-cases the scheme and the host and removes a default port, the fragment and
 * the ad-tracking parameters, the path and the remaining query compared exactly. No
 * redirect is followed.
 */
export function feedUrlKey(feedUrl: string): string {
  return cleanLink(feedUrl);
}

/**
 * The form in which COL-30 compares titles: decomposed (NFKD), its diacritics removed,
 * in lower case, its punctuation removed and its white space collapsed.
 */
export function titleKey(title: string): string {
  return title
    .normalize('NFKD')
    .replaceAll(MARKS, '')
    .toLowerCase()
    .replaceAll(PUNCTUATION, '')
    .replaceAll(WHITE_SPACE, ' ')
    .trim();
}

/** The character a reference `&…;` names, or the reference as written when it names none. */
function decodeReference(reference: string): string {
  const body = reference.slice(1, -1);
  if (!body.startsWith('#')) {
    return NAMED_CHARACTERS.get(body.toLowerCase()) ?? reference;
  }
  const isHexadecimal = body.slice(1, 2).toLowerCase() === 'x';
  const codePoint = isHexadecimal
    ? Number.parseInt(body.slice(2), HEXADECIMAL)
    : Number(body.slice(1));
  const isScalar =
    codePoint <= LAST_CODE_POINT && (codePoint < FIRST_SURROGATE || codePoint > LAST_SURROGATE);
  return isScalar ? String.fromCodePoint(codePoint) : reference;
}

/**
 * A text without its markup, removed again until none is left, since a removal can join
 * the pieces of another tag, as `<<b>i>` gives `<i>`.
 */
function withoutMarkup(markup: string): string {
  let text = markup;
  let previous: string;
  do {
    previous = text;
    text = text
      .replaceAll(COMMENT, ' ')
      .replaceAll(SCRIPT_OR_STYLE, ' ')
      .replaceAll(BLOCK_TAG, ' ')
      .replaceAll(OTHER_TAG, '');
  } while (text !== previous);
  return text;
}

/**
 * An excerpt as COL-27 keeps it: its markup removed, its character references decoded,
 * its white space collapsed, then cut to `maxLength` characters
 * (`collection.excerptMaxLength`); null when the feed gives none or only markup, so that
 * the article keeps its title alone.
 */
export function plainExcerpt(excerpt: string | null, maxLength: number): string | null {
  const text = withoutMarkup(excerpt ?? '')
    .replaceAll(CHARACTER_REFERENCE, (reference) => decodeReference(reference))
    .replaceAll(WHITE_SPACE, ' ')
    .trim();
  const characters = text.match(CHARACTER) ?? [];
  return characters.length === 0 ? null : characters.slice(0, maxLength).join('');
}

/** The SHA-256 of a cleaned link, as a deduplication trace keeps it (COL-34). */
const linkDigest = (link: string): Uint8Array => createHash('sha256').update(link).digest();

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
  { item, read }: Candidate,
): Promise<number | undefined> {
  if (item.identifier === null) {
    return undefined;
  }
  const [row] = await tx
    .select({ id: articleSightings.articleId })
    .from(articleSightings)
    .where(
      and(
        eq(articleSightings.pressSourceId, read.source.id),
        eq(articleSightings.feedItemId, item.identifier),
      ),
    );
  return row?.id;
}

/**
 * An article of the same outlet and title key whose retained instant is less than
 * `collection.titleDedupWindowHours` from the item's (COL-30).
 */
async function articleWithTitle(
  tx: Transaction,
  { outletName, key, item, read }: Candidate,
): Promise<number | undefined> {
  const window = read.params.get('collection.titleDedupWindowHours') * HOUR_MS;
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
  { item, read }: Candidate,
): Promise<void> {
  await tx
    .insert(articleSightings)
    .values({
      articleId,
      pressSourceId: read.source.id,
      feedItemId: item.identifier,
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
 * its own; a known article only gains a sighting in a new source (COL-31) and is never
 * changed (COL-23), so it never goes back to detection (COL-33). Otherwise an item whose
 * cleaned link a deduplication trace holds is not stored (COL-34); any other becomes a
 * new article to analyze, reduced to the COL-25 minimum, with its origin outlet when the
 * feed names one, else its source's name (COL-06), its first sighting and its source's
 * daily counts (CL-COL-21). Distinct articles about one fact all stay (COL-32), and
 * nothing beyond the feed is read (COL-26).
 */
export async function recordItem(
  tx: Transaction,
  item: CollectedItem,
  read: ItemRead,
): Promise<ItemOutcome> {
  const candidate: Candidate = {
    link: cleanLink(item.link),
    outletName: item.originOutlet ?? read.source.outletName,
    key: titleKey(item.title),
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
