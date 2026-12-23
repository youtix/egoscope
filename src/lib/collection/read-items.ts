// The items of a successful read of a source (COL-17 to COL-34, COL-45, COL-47, COL-48):
// each checked, dated, tested against the admitted age and deduplicated, in that order,
// and counted with the counters of the read.
import 'server-only';

import { checkItem, isWithinAdmittedAge, retainedInstant } from './dating';
import { recordItem } from './dedup';
import { plainExcerpt } from './item-forms';

import type { ItemCheck } from './dating';
import type { ItemRead } from './dedup';
import type { CollectionSourceReadRow, PressSourceRow } from './types';
import type { Transaction } from '@/lib/db';
import type { FeedItem } from '@/lib/press-feeds';

// The longest title kept, in characters, once its markup is stripped, as the trial read
// keeps it: a title is a line, and a longer text is cut there.
const TITLE_MAX_LENGTH = 500;

/** The counters of a source read (COL-48), as its row in `collection_source_reads` holds them. */
export type ReadCounters = Pick<
  CollectionSourceReadRow,
  | 'itemsRead'
  | 'newArticles'
  | 'duplicates'
  | 'tooOld'
  | 'incomplete'
  | 'unsupportedLanguage'
  | 'dateAnomalies'
>;

/**
 * A successful read whose items are recorded: its source, the run, the instant of the read,
 * which is each item's first collection, the parameters in force, and the admitted age,
 * lengthened by catch-up (COL-24, COL-45).
 */
export type ItemsRead = ItemRead &
  Readonly<{
    source: Pick<PressSourceRow, 'id' | 'outletName' | 'language' | 'outletTimeZone'>;
    admittedAgeMs: number;
  }>;

/** The counter that one item adds to, besides `itemsRead` and `dateAnomalies`. */
type Counted = 'newArticles' | 'duplicates' | 'tooOld' | 'incomplete' | 'unsupportedLanguage';

/** What became of one item: the counter it adds to, and whether its date is an anomaly (COL-22). */
type ItemVerdict = Readonly<{ counted: Counted; dateAnomaly: boolean }>;

type Refusal = Extract<ItemCheck, { ok: false }>['error']['kind'];

/** The counter of a refused item: an incomplete one, or one in another language (COL-17, COL-18). */
const refusalCounter = (refusal: Refusal): Counted =>
  refusal === 'incomplete' ? 'incomplete' : 'unsupportedLanguage';

/** Checks, dates, tests the age of and stores one item, in the order of `recordItems`. */
async function verdictOf(tx: Transaction, item: FeedItem, read: ItemsRead): Promise<ItemVerdict> {
  const title = plainExcerpt(item.title, TITLE_MAX_LENGTH);
  const { link } = item;
  if (link === null || title === null) {
    return { counted: 'incomplete', dateAnomaly: false };
  }
  const check = checkItem({ link, title, language: item.language }, read.source.language);
  if (!check.ok) {
    return { counted: refusalCounter(check.error.kind), dateAnomaly: false };
  }
  const retained = retainedInstant(item, read.source.outletTimeZone, read.collectedAt);
  const age = {
    retainedAt: retained.at,
    readAt: read.collectedAt,
    admittedAgeMs: read.admittedAgeMs,
  };
  if (!isWithinAdmittedAge(age)) {
    // An anomaly takes the instant of the read, which is never too old.
    return { counted: 'tooOld', dateAnomaly: false };
  }
  const { identifier, originOutlet, excerpt } = item;
  const collected = { identifier, link, title, originOutlet, excerpt, language: check.language };
  const outcome = await recordItem(tx, { ...collected, retained }, read);
  return {
    counted: outcome.kind === 'new' ? 'newArticles' : 'duplicates',
    dateAnomaly: retained.dateAnomaly,
  };
}

/**
 * Records the items of a successful read in the caller's transaction `tx`, in the feed's
 * order, and gives the read's counters (COL-48). For each item, in this order: its title
 * loses its markup and is cut to 500 characters (COL-27); an item without a link or a
 * title, or whose title is markup alone, is `incomplete` (COL-18), and one declared in a
 * language other than English or French is `unsupportedLanguage` (COL-17, CA-COL-12),
 * neither stored; the item is dated at the instant of the read, its first collection, an
 * announced publication after it counting as a date anomaly (COL-19 to COL-22, CA-COL-08);
 * one older than the admitted age, the maximum age or, during a catch-up, more, is `tooOld`
 * and not stored, a new source's first read included (COL-24, COL-45, CA-COL-13); any other
 * goes to deduplication, which stores it as a new article to analyze like any other, also
 * when catch-up admitted it (COL-47), or counts it among the `duplicates`, an article
 * already known (another source's in the same run too, CA-COL-09) or traced (COL-30 to
 * COL-34).
 */
export async function recordItems(
  tx: Transaction,
  items: readonly FeedItem[],
  read: ItemsRead,
): Promise<ReadCounters> {
  const counters = {
    itemsRead: items.length,
    newArticles: 0,
    duplicates: 0,
    tooOld: 0,
    incomplete: 0,
    unsupportedLanguage: 0,
    dateAnomalies: 0,
  };
  for (const item of items) {
    const verdict = await verdictOf(tx, item, read);
    counters[verdict.counted] += 1;
    if (verdict.dateAnomaly) {
      counters.dateAnomalies += 1;
    }
  }
  return counters;
}
