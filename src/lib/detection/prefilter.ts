// The quota-free prefilter (DET-01 to DET-06): which active players each article to
// analyze cites, the pending part of each and the exposure counts. The re-prefilter of the
// recent kept articles for one player or one variant (DET-07) sits in reprefilter.ts, the
// name matcher in name-matcher.ts, and the read of the searched names in
// prefilter-search.ts.
import 'server-only';

import { articlesToAnalyze, countPrefilterKept } from '@/lib/collection';
import { articleParts } from '@/lib/db';
import { ok } from '@/lib/result';
import { now, toEpochMs, userDay } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { wakeQueue } from './classification-chain';
import { countExposure } from './exposure';
import { matchNames } from './name-matcher';
import { searchUnderLock } from './prefilter-search';

import type { QueueEntryKind } from './queue';
import type { Article, ArticleStatusRefusal } from '@/lib/collection';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { IsoDate } from '@/lib/time';

/**
 * What a prefilter run counted, per article, in the units of the detection journal's
 * columns `articles_received` and `articles_not_prefiltered_in` (DET-55, CL-DET-25).
 */
export type PrefilterCounters = Readonly<{
  articlesReceived: number;
  articlesNotPrefilteredIn: number;
}>;

/** What the prefilter, and the re-prefilter, read of an article. */
export type ArticleText = Pick<Article, 'id' | 'title' | 'excerpt' | 'firstCollectedAt'>;

/** The texts of an article that the prefilter searches: its title and its excerpt (DET-03). */
export const textsOf = (article: ArticleText): readonly string[] => [
  article.title,
  article.excerpt ?? '',
];

/** The article's first-collection day in the owner's zone, which its exposure counts take (CL-DET-14). */
export const collectionDay = (article: ArticleText, zone: string): IsoDate =>
  userDay(toEpochMs(article.firstCollectedAt.getTime()), zone);

/** The queue columns of a part that the prefilter queues now. */
type QueuedColumns = Readonly<{
  recognizedBy: 'prefilter';
  recognizedAt: Date;
  status: 'pending';
  queueEntryKind: QueueEntryKind;
  queuedAt: Date;
}>;

/** The queue columns of a part that the prefilter queues now, for its entry kind (CL-DET-13). */
export function queuedNow(queueEntryKind: QueueEntryKind): QueuedColumns {
  const at = new Date(now());
  return {
    recognizedBy: 'prefilter',
    recognizedAt: at,
    status: 'pending',
    queueEntryKind,
    queuedAt: at,
  };
}

/**
 * Prefilters one article to analyze in the transaction `tx` (DET-02 to DET-06), with the
 * names read under the prefilter's lock, so that a player or a variant added since the run
 * began is searched too: a pending part of first classification for each recognized
 * player, one more article in his exposure count and, once kept, in its first source's
 * prefilter counter; then its state. Gives whether it was kept.
 */
async function prefilterArticle(
  tx: Transaction,
  article: ArticleText,
): Promise<Result<boolean, ArticleStatusRefusal>> {
  const search = await searchUnderLock(tx);
  const recognized = matchNames(textsOf(article), search.players);
  const isKept = recognized.length > 0;
  if (isKept) {
    const queued = queuedNow('first_classification');
    await tx
      .insert(articleParts)
      .values(recognized.map((playerId) => ({ articleId: article.id, playerId, ...queued })));
    await countExposure(tx, recognized, collectionDay(article, search.zone));
    // An indicator only: a day whose counter is missing or full leaves the article as it is.
    await countPrefilterKept(tx, article.id);
  }
  const status = await deriveArticleStatus(tx, article.id);
  return status.ok ? ok(isKept) : status;
}

/**
 * Prefilters every article still to analyze, oldest first collection first, before any
 * call to the model and with no quota (DET-01 to DET-06, DET-57, CL-DET-14, CL-COL-21): in
 * its title and excerpt, the names and variants of the active players alone, as whole
 * words whatever the case, the accents and the punctuation, an ambiguous variant only
 * with a clue and a shared one for each holder unless a clue singles one out. An article
 * that cites nobody becomes « non pertinent » with the reason « aucun joueur suivi », its
 * clock at its first collection; any other gets a pending part of first classification
 * per recognized player and becomes « en attente de classification ». Each recognized
 * player's exposure count gains the article on its first-collection day in
 * `display.timeZone`, and each kept article its first source's prefilter counter, once.
 * One transaction per article, which reads the names afresh under the prefilter's lock
 * (DET-07); the wake plan is pulled once parts joined the queue, even by a run that an
 * article's state refuses (CL-DET-04). Gives the per-article counters of the run
 * (CL-DET-25), or the refusal of an article's state, the articles before it staying
 * prefiltered.
 */
export async function prefilterNew(
  db: Database,
): Promise<Result<PrefilterCounters, ArticleStatusRefusal>> {
  const received = await articlesToAnalyze(db);
  let keptCount = 0;
  let outcome: Result<boolean, ArticleStatusRefusal> = ok(false);
  for (const article of received) {
    outcome = await db.transaction(async (tx) => prefilterArticle(tx, article));
    if (!outcome.ok) {
      break;
    }
    keptCount += outcome.value ? 1 : 0;
  }
  if (keptCount > 0) {
    await wakeQueue(db);
  }
  return outcome.ok
    ? ok({
        articlesReceived: received.length,
        articlesNotPrefilteredIn: received.length - keptCount,
      })
    : outcome;
}
