// The quota-free prefilter (DET-01 to DET-07): which active players each article to
// analyze cites, the pending part of each, the exposure counts, and the re-prefilter of
// the recent kept articles for one player or one variant. The name matcher sits in
// name-matcher.ts.
import 'server-only';

import { and, asc, eq, gte, isNull, ne, or, sql } from 'drizzle-orm';

import { articlesToAnalyze, countPrefilterKept } from '@/lib/collection';
import { articleParts, articles } from '@/lib/db';
import { teams } from '@/lib/games';
import { getParams } from '@/lib/params';
import { list, variantsOfActivePlayers } from '@/lib/players';
import { ok } from '@/lib/result';
import { now, toEpochMs, userDay } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { wakeQueue } from './classification-chain';
import { countExposure } from './exposure';
import { isNameCited, matchNames } from './name-matcher';

import type { SearchedPlayer } from './name-matcher';
import type { QueueEntryKind } from './queue';
import type { Article, ArticleStatusRefusal } from '@/lib/collection';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { IsoDate } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

const DAY_MS = 86_400_000;
const FIRST_PAGE = 1;

/**
 * What a prefilter run counted, per article, in the units of the detection journal's
 * columns `articles_received` and `articles_not_prefiltered_in` (DET-55, CL-DET-25).
 */
export type PrefilterCounters = Readonly<{
  articlesReceived: number;
  articlesNotPrefilteredIn: number;
}>;

/** What a re-prefilter did: the number of articles that joined the queue for the player (DET-07). */
export type Reprefiltered = Readonly<{ articlesQueued: number }>;

/**
 * The players that a prefilter searches, the owner's zone that dates its exposure counts,
 * and the age past which a re-prefilter leaves an article alone (DET-07).
 */
type Search = Readonly<{ players: readonly SearchedPlayer[]; zone: string; maxAgeDays: number }>;

/** What the prefilter reads of an article. */
type ArticleText = Pick<Article, 'id' | 'title' | 'excerpt' | 'firstCollectedAt'>;

/** The current team of each active player, read page by page from the follow list (CL-DET-29). */
async function currentTeamIds(db: Reader): Promise<ReadonlyMap<string, number | null>> {
  const teamOf = new Map<string, number | null>();
  let page = FIRST_PAGE;
  let hasNextPage = true;
  while (hasNextPage) {
    const listed = await list(db, { page });
    for (const player of listed.players) {
      teamOf.set(player.id, player.currentTeamId);
    }
    ({ hasNextPage } = listed);
    page += 1;
  }
  return teamOf;
}

/**
 * The active players as the prefilter searches them, and no paused or withdrawn one
 * (DET-02, JOU-18, H-DET-01): his display name, his variants with their ambiguous marks
 * (JOU-09), and the name of the team his record holds now, among the current teams
 * (CL-DET-29). With the parameters that the prefilter reads.
 */
async function searchOf(db: Reader): Promise<Search> {
  const params = await getParams(db);
  const names = await variantsOfActivePlayers(db);
  const teamOf = await currentTeamIds(db);
  const currentTeams = await teams(db);
  const teamNames = new Map(currentTeams.map((team) => [team.teamId, team.name]));
  const players = names.map(({ playerId, displayName, variants }) => {
    const teamId = teamOf.get(playerId) ?? null;
    return {
      playerId,
      names: [{ text: displayName, isAmbiguous: false }, ...variants],
      teamName: teamId === null ? null : (teamNames.get(teamId) ?? null),
    };
  });
  return {
    players,
    zone: params.get('display.timeZone'),
    maxAgeDays: params.get('collection.maxArticleAgeDays'),
  };
}

/** The texts of an article that the prefilter searches: its title and its excerpt (DET-03). */
const textsOf = (article: ArticleText): readonly string[] => [article.title, article.excerpt ?? ''];

/** The article's first-collection day in the owner's zone, which its exposure counts take (CL-DET-14). */
const collectionDay = (article: ArticleText, zone: string): IsoDate =>
  userDay(toEpochMs(article.firstCollectedAt.getTime()), zone);

/** The queue columns of a part that the prefilter queues now, for its entry kind (CL-DET-13). */
function queuedNow(queueEntryKind: QueueEntryKind) {
  const at = new Date(now());
  return {
    recognizedBy: 'prefilter',
    recognizedAt: at,
    status: 'pending',
    queueEntryKind,
    queuedAt: at,
  } as const;
}

/**
 * Prefilters one article to analyze in the transaction `tx` (DET-03 to DET-06): a pending
 * part of first classification for each recognized player, one more article in his
 * exposure count and, once kept, in its first source's prefilter counter; then its state.
 * Gives whether it was kept.
 */
async function prefilterArticle(
  tx: Transaction,
  article: ArticleText,
  search: Search,
): Promise<Result<boolean, ArticleStatusRefusal>> {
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
 * One transaction per article; the wake plan is pulled once parts joined the queue
 * (CL-DET-04). Gives the per-article counters of the run (CL-DET-25), or the refusal of
 * an article's state, the articles before it staying prefiltered.
 */
export async function prefilterNew(
  db: Database,
): Promise<Result<PrefilterCounters, ArticleStatusRefusal>> {
  const received = await articlesToAnalyze(db);
  const search = await searchOf(db);
  let notPrefilteredIn = 0;
  for (const article of received) {
    const kept = await db.transaction(async (tx) => prefilterArticle(tx, article, search));
    if (!kept.ok) {
      return kept;
    }
    notPrefilteredIn += kept.value ? 0 : 1;
  }
  if (notPrefilteredIn < received.length) {
    await wakeQueue(db);
  }
  return ok({ articlesReceived: received.length, articlesNotPrefilteredIn: notPrefilteredIn });
}

/** A recent kept article that the player has no live part of: none, or a closed one (CL-DET-23). */
type Candidate = ArticleText & Readonly<{ hasClosedPart: boolean; wasKeptBefore: boolean }>;

/**
 * The kept articles already prefiltered whose retained instant is no older than
 * `collection.maxArticleAgeDays` (DET-07), on which the player `playerId` has no part or a
 * closed one, oldest first collection first; each says whether the prefilter kept it
 * before, for any player.
 */
async function candidatesFor(
  tx: Transaction,
  playerId: string,
  maxAgeDays: number,
): Promise<readonly Candidate[]> {
  const keptBefore = sql<boolean>`exists (select 1 from ${articleParts} where ${articleParts.articleId} = ${articles.id} and ${articleParts.recognizedBy} = 'prefilter')`;
  const oldest = new Date(now() - maxAgeDays * DAY_MS);
  const withoutLivePart = or(isNull(articleParts.id), eq(articleParts.status, 'closed'));
  const recentAndPrefiltered = and(
    ne(articles.processingStatus, 'to_analyze'),
    gte(articles.retainedPublishedAt, oldest),
    withoutLivePart,
  );
  return tx
    .select({
      id: articles.id,
      title: articles.title,
      excerpt: articles.excerpt,
      firstCollectedAt: articles.firstCollectedAt,
      hasClosedPart: sql<boolean>`${articleParts.id} is not null`,
      wasKeptBefore: keptBefore,
    })
    .from(articles)
    .leftJoin(
      articleParts,
      and(eq(articleParts.articleId, articles.id), eq(articleParts.playerId, playerId)),
    )
    .where(recentAndPrefiltered)
    .orderBy(asc(articles.firstCollectedAt), asc(articles.id));
}

/**
 * Queues the article for the player `playerId` alone, as an automatic reclassification
 * (DET-07, CL-DET-14, CL-DET-23): his closed part reopens, with no new exposure count;
 * otherwise a new part, one more article in his exposure count and, for an article the
 * prefilter never kept, one in its first source's prefilter counter. Then its state.
 */
async function queueFor(
  tx: Transaction,
  candidate: Candidate,
  { playerId, zone }: Readonly<{ playerId: string; zone: string }>,
): Promise<Result<unknown, ArticleStatusRefusal>> {
  const queued = queuedNow('automatic_reclassification');
  if (candidate.hasClosedPart) {
    await tx
      .update(articleParts)
      .set({ ...queued, notRelevantReason: null, cycleAttempts: 0 })
      .where(and(eq(articleParts.articleId, candidate.id), eq(articleParts.playerId, playerId)));
  } else {
    await tx.insert(articleParts).values({ articleId: candidate.id, playerId, ...queued });
    await countExposure(tx, [playerId], collectionDay(candidate, zone));
    if (!candidate.wasKeptBefore) {
      // An indicator only: a day whose counter is missing or full leaves the article as it is.
      await countPrefilterKept(tx, candidate.id);
    }
  }
  return deriveArticleStatus(tx, candidate.id);
}

/**
 * Re-prefilters, for the player `playerId` alone, the recent kept articles that
 * `isSelected` keeps, with the names of every active player so that a shared variant follows DET-04,
 * then pulls the wake plan once parts joined the queue.
 */
async function reprefilter(
  tx: Transaction,
  playerId: string,
  isSelected: (texts: readonly string[]) => boolean,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  const search = await searchOf(tx);
  const candidates = await candidatesFor(tx, playerId, search.maxAgeDays);
  const recognized = candidates.filter(
    (candidate) =>
      isSelected(textsOf(candidate)) &&
      matchNames(textsOf(candidate), search.players).includes(playerId),
  );
  for (const candidate of recognized) {
    const status = await queueFor(tx, candidate, { playerId, zone: search.zone });
    if (!status.ok) {
      return status;
    }
  }
  if (recognized.length > 0) {
    await wakeQueue(tx);
  }
  return ok({ articlesQueued: recognized.length });
}

/**
 * Re-prefilters, after the player `playerId` was added or reactivated, the kept articles
 * already prefiltered whose retained instant is no older than
 * `collection.maxArticleAgeDays`, for him alone (DET-07, JOU-09, JOU-18, JOU-20,
 * CL-DET-14, CL-DET-23), in the caller's transaction `tx`: each article that cites him
 * and holds no live part of his gets a pending part of automatic reclassification, his
 * closed part reopening; a « non pertinent » article becomes « en attente de
 * classification » and its retention clock stops. A paused or withdrawn player is never
 * recognized. Pulls the wake plan once parts joined the queue. Gives the number of
 * articles queued for him, or the refusal of an article's state.
 */
export async function reprefilterForPlayer(
  tx: Transaction,
  playerId: string,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  return reprefilter(tx, playerId, () => true);
}

/**
 * Re-prefilters, after the variant `variant` was saved for the player `playerId`, the
 * recent kept articles that cite that variant, for him alone (DET-07, JOU-09, CA-DET-05),
 * in the caller's transaction `tx`, as `reprefilterForPlayer` does: an ambiguous variant
 * still needs a clue, and a shared one follows DET-04.
 */
export async function reprefilterForVariant(
  tx: Transaction,
  playerId: string,
  variant: string,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  return reprefilter(tx, playerId, (texts) => isNameCited(texts, variant));
}
