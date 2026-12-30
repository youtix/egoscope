// The read of the classification queue screen, /collection/queue (IHM-71): one page of the
// waiting articles in the order of classification, then of those whose classification
// failed, each with what names it and its recognized players with their next game.
import 'server-only';

import { inArray } from 'drizzle-orm';

import { articles, followedPlayers, getDb } from '@/lib/db';
import { queue } from '@/lib/detection';
import { withNextGame } from '@/lib/games';
import { getParam } from '@/lib/params';
import { now, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { ClassificationQueue, QueueEntryKind, QueueItem } from '@/lib/detection';
import type { NextGame, NoGameScheduled } from '@/lib/stats-engine';
import type { EpochMs, TipOff } from '@/lib/time';

/** The names of the parameters of the screen's address: the page. */
export const PARAMS = { page: 'page' } as const;

/** The first page, which an address without a readable page shows. */
export const FIRST_PAGE = 1;

/** A recognized player of a waiting article, with his next game, null while none is known. */
type QueuePlayer = Readonly<{ id: string; displayName: string; nextGame: TipOff | null }>;

/** What names a waiting article: its title, its outlet and how precise its date is (COL-21). */
type ArticleNames = Readonly<
  Pick<typeof articles.$inferSelect, 'title' | 'outletName' | 'retainedPublishedAtPrecision'>
>;

/** An item of the whole sequence: a waiting one, or a failed one with the instant of its mark. */
type SequenceItem = QueueItem & Readonly<{ failedAt: EpochMs | null }>;

/** A line of the queue: an article with the players of one of its two lists (IHM-71, CL-DET-04). */
export type WaitingArticle = ArticleNames &
  Readonly<{
    articleId: number;
    retainedPublishedAt: EpochMs;
    entryKind: QueueEntryKind;
    queuedAt: EpochMs;
    /** When the classification failed (DET-22), null for an article that waits. */
    failedAt: EpochMs | null;
    players: readonly QueuePlayer[];
  }>;

/** What the classification queue shows for an address. */
export type QueueScreen = Readonly<{
  /** The owner's zone, in which the instants are written. */
  zone: string;
  page: number;
  articles: readonly WaitingArticle[];
  hasNextPage: boolean;
}>;

/** The screen's address parameters, as Next.js gives them. */
type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/** The page that the address names, else the first one; a repeated parameter is no number. */
function pageOf(value: string | string[] | undefined): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= FIRST_PAGE ? page : FIRST_PAGE;
}

/** The waiting items, then the failed ones, each list in the order of `queue` (CL-DET-04). */
function sequenceOf({ eligible, failed }: ClassificationQueue): readonly SequenceItem[] {
  return [...eligible.map((item) => ({ ...item, failedAt: null })), ...failed];
}

/**
 * The lines of a page: its items with what names their article and their players (IHM-71).
 * The queue and the names are read one after the other, so an article deleted in between
 * is left out of the page, and so is a deleted player from an article.
 */
export function namedArticles(
  items: readonly SequenceItem[],
  articleById: ReadonlyMap<number, ArticleNames>,
  playerById: ReadonlyMap<string, QueuePlayer>,
): readonly WaitingArticle[] {
  return items.flatMap(
    ({ articleId, retainedPublishedAt, entryKind, queuedAt, failedAt, playerIds }) => {
      const names = articleById.get(articleId);
      if (names === undefined) {
        return [];
      }
      const players = playerIds.flatMap((playerId) => playerById.get(playerId) ?? []);
      return { articleId, ...names, retainedPublishedAt, entryKind, queuedAt, failedAt, players };
    },
  );
}

/** What names each of the articles `ids`, in one query. */
async function articleNamesOf(
  db: Database,
  ids: readonly number[],
): Promise<ReadonlyMap<number, ArticleNames>> {
  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      outletName: articles.outletName,
      retainedPublishedAtPrecision: articles.retainedPublishedAtPrecision,
    })
    .from(articles)
    .where(inArray(articles.id, ids));
  return new Map(rows.map(({ id, ...names }) => [id, names]));
}

/** The next game as a time to write: none scheduled gives null. */
function tipOffOf(next: NextGame | NoGameScheduled): TipOff | null {
  return next.kind === 'game'
    ? {
        scheduledStartAt: toEpochMs(next.scheduledStartAt),
        isStartTimeTbd: next.isStartTimeTbd,
      }
    : null;
}

/**
 * Each of the players `ids` with his name and his next game at `at`, whatever his status
 * (STA-26), in one query and one call; no next game while the schedule of the day is not read.
 */
async function queuePlayersOf(
  db: Database,
  ids: readonly string[],
  at: EpochMs,
): Promise<ReadonlyMap<string, QueuePlayer>> {
  const rows = await db
    .select({ id: followedPlayers.id, displayName: followedPlayers.displayName })
    .from(followedPlayers)
    .where(inArray(followedPlayers.id, ids));
  const withGames = await withNextGame(db, rows, at);
  const players: readonly QueuePlayer[] = withGames.ok
    ? withGames.value.map(({ nextGame, ...player }) => ({
        ...player,
        nextGame: tipOffOf(nextGame),
      }))
    : rows.map((player) => ({ ...player, nextGame: null }));
  return new Map(players.map((player) => [player.id, player]));
}

/**
 * What /collection/queue shows for the address `params` (IHM-71, IHM-18, DET-09, DET-22,
 * CL-DET-04, CL-DET-13, STA-26): the waiting articles in the order of classification, then
 * those whose classification failed, as `queue` gives them, cut in pages of
 * `display.listPageSize`; an article with a waiting part and a failed one stands in both.
 * The names and next games are read for the page shown alone.
 */
export async function readQueue(db: Database, params: AddressParams): Promise<QueueScreen> {
  const [zone, pageSize] = await Promise.all([
    getParam(db, 'display.timeZone'),
    getParam(db, 'display.listPageSize'),
  ]);
  const page = pageOf(params[PARAMS.page]);
  const sequence = sequenceOf(await queue(db));
  const start = (page - FIRST_PAGE) * pageSize;
  const items = sequence.slice(start, start + pageSize);
  const [articleById, playerById] = await Promise.all([
    articleNamesOf(
      db,
      items.map((item) => item.articleId),
    ),
    queuePlayersOf(
      db,
      items.flatMap((item) => item.playerIds),
      now(),
    ),
  ]);
  return {
    zone,
    page,
    articles: namedArticles(items, articleById, playerById),
    hasNextPage: sequence.length > start + pageSize,
  };
}

/**
 * The classification queue of an address, read from the application's database (IHM-71). A
 * server without a database is a deployment fault, which the error screen shows: it throws.
 */
export async function readQueueScreen(params: AddressParams): Promise<QueueScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the classification queue: ${database.error.kind}.`);
  }
  return readQueue(database.db, params);
}
