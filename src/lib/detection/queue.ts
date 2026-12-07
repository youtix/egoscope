// The classification queue (DET-09, DET-10, CL-DET-04, CL-DET-13): the pending parts of
// the articles, grouped by article into the items of the queue, which of them are
// eligible and in which order they are classified, and when the queue resumes. The
// items are derived at each read, never stored (detection data model §1.5).
import 'server-only';

import { and, asc, countDistinct, eq, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';

import {
  articleParts,
  articles,
  classificationIncidentDetails,
  incidents,
  taskRuns,
} from '@/lib/db';
import { nextGame } from '@/lib/games';
import { getParam } from '@/lib/params';
import { variantsOfActivePlayers } from '@/lib/players';
import { nextAvailableAt } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import type { ArticlePartRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type { ProviderName } from '@/lib/language-model';
import type { NextGame } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

type Reader = Database | Transaction;

/** How a part entered the queue, the glossary's `QueueEntryKind` (DET-09, CL-DET-13). */
export type QueueEntryKind = NonNullable<ArticlePartRow['queueEntryKind']>;

/**
 * An item of the classification queue: an article with its pending parts of one list,
 * eligible or failed, their players, the kind and instant of its entry, and the
 * article's instants that break ties (detection data model §1.5; CL-DET-13).
 */
export type QueueItem = Readonly<{
  articleId: number;
  partIds: readonly number[];
  playerIds: readonly string[];
  entryKind: QueueEntryKind;
  queuedAt: EpochMs;
  retainedPublishedAt: EpochMs;
  firstCollectedAt: EpochMs;
}>;

/** An item whose parts are marked « classification en échec », with its latest mark (DET-22). */
export type FailedQueueItem = QueueItem & Readonly<{ failedAt: EpochMs }>;

/**
 * The queue as its view shows it (IHM-71, CL-DET-04): the eligible items in the order of
 * classification, and the items holding a failed part with their mark.
 */
export type ClassificationQueue = Readonly<{
  eligible: readonly QueueItem[];
  failed: readonly FailedQueueItem[];
}>;

/** An active player of the queue with his next game, which is known (STA-26). */
export type PlayerGame = Readonly<{ playerId: string; displayName: string; game: NextGame }>;

/**
 * The classification incident while it is open: its current cause, every cause it had,
 * and since when it is open (CL-DET-04, CL-DET-05).
 */
export type OpenClassificationIncident = Readonly<{
  id: number;
  cause: QuotaIncidentCause;
  quotaCauses: readonly QuotaIncidentCause[];
  openedAt: EpochMs;
}>;

const HOUR_MS = 3_600_000;
// The task that resumes the queue, and the tasks whose runs process it (CL-DET-04).
const RESUME_TASK = 'classification-resume';
const QUEUE_TASKS = ['detection', RESUME_TASK] as const;
// The order of the entry kinds: the owner's requests, then the automatic
// reclassifications, then the first classifications (CL-DET-13).
const KIND_ORDER: readonly QueueEntryKind[] = [
  'owner_request',
  'automatic_reclassification',
  'first_classification',
];
// The groups of the queue's order, the first classifications split by a game within the horizon.
const REQUEST_RANK = 0;
const RECLASSIFICATION_RANK = 1;
const SOON_RANK = 2;
const OTHER_RANK = 3;

/** A pending part with what orders its article. */
type PendingPart = Readonly<{
  id: number;
  articleId: number;
  playerId: string;
  entryKind: QueueEntryKind;
  queuedAt: EpochMs;
  retainedPublishedAt: EpochMs;
  firstCollectedAt: EpochMs;
}>;
type FailedPart = PendingPart & Readonly<{ failedAt: EpochMs }>;
type Group<P> = readonly [P, ...P[]];

const instant = (date: Date): EpochMs => toEpochMs(date.getTime());

/** The first of `differences` that is not zero: the first key that tells two items apart. */
const firstDifference = (differences: readonly number[]): number =>
  differences.find((difference) => difference !== 0) ?? 0;

/** The pending parts, each with its mark when it is marked « classification en échec ». */
async function pendingParts(db: Reader) {
  const rows = await db
    .select({
      id: articleParts.id,
      articleId: articleParts.articleId,
      playerId: articleParts.playerId,
      // A pending part has its queue fields (article_parts_queue_entry_check, article_parts_queued_check).
      entryKind: sql<QueueEntryKind>`${articleParts.queueEntryKind}`,
      queuedAt: sql<Date>`${articleParts.queuedAt}`.mapWith(articleParts.queuedAt),
      failedAt: articleParts.classificationFailedAt,
      retainedPublishedAt: articles.retainedPublishedAt,
      firstCollectedAt: articles.firstCollectedAt,
    })
    .from(articleParts)
    .innerJoin(articles, eq(articles.id, articleParts.articleId))
    .where(eq(articleParts.status, 'pending'))
    .orderBy(asc(articleParts.id));
  return rows.map((row) => ({
    ...row,
    queuedAt: instant(row.queuedAt),
    failedAt: row.failedAt === null ? null : instant(row.failedAt),
    retainedPublishedAt: instant(row.retainedPublishedAt),
    firstCollectedAt: instant(row.firstCollectedAt),
  }));
}

/** `parts` grouped by article, in the order of their first part. */
function byArticle<P extends PendingPart>(parts: readonly P[]): readonly Group<P>[] {
  const groups: Group<P>[] = [];
  const groupOf = new Map<number, [P, ...P[]]>();
  for (const part of parts) {
    const group = groupOf.get(part.articleId);
    if (group === undefined) {
      const opened: [P, ...P[]] = [part];
      groupOf.set(part.articleId, opened);
      groups.push(opened);
    } else {
      group.push(part);
    }
  }
  return groups;
}

/**
 * The item of an article's parts: its strongest entry kind, entered at the owner's latest
 * request for an owner's request, so that the owner's newest request comes first, and
 * otherwise when its first part of that kind entered, the oldest trigger (CL-DET-13).
 */
function itemOf(parts: Group<PendingPart>): QueueItem {
  const [{ articleId, retainedPublishedAt, firstCollectedAt, entryKind: firstKind }] = parts;
  const entryKind =
    KIND_ORDER.find((kind) => parts.some((part) => part.entryKind === kind)) ?? firstKind;
  const entries = parts.filter((part) => part.entryKind === entryKind).map((part) => part.queuedAt);
  return {
    articleId,
    partIds: parts.map((part) => part.id),
    playerIds: parts.map((part) => part.playerId),
    entryKind,
    queuedAt: toEpochMs(
      entryKind === 'owner_request' ? Math.max(...entries) : Math.min(...entries),
    ),
    retainedPublishedAt,
    firstCollectedAt,
  };
}

/** The failed item of an article's failed parts, with its latest mark. */
function failedItemOf(parts: Group<FailedPart>): FailedQueueItem {
  return { ...itemOf(parts), failedAt: toEpochMs(Math.max(...parts.map((part) => part.failedAt))) };
}

/** The tie-breaks of the queue: the older retained instant, the older first collection, the lower article identifier (CL-DET-13). */
function byTies(left: QueueItem, right: QueueItem): number {
  return firstDifference([
    left.retainedPublishedAt - right.retainedPublishedAt,
    left.firstCollectedAt - right.firstCollectedAt,
    left.articleId - right.articleId,
  ]);
}

/** The group of `item` in the queue's order, then its key within that group (CL-DET-13). */
function rankOf(
  item: QueueItem,
  gameStarts: ReadonlyMap<string, EpochMs>,
  horizonEnd: EpochMs,
): readonly [number, number] {
  if (item.entryKind === 'owner_request') {
    // The most recent request first.
    return [REQUEST_RANK, 0 - item.queuedAt];
  }
  if (item.entryKind === 'automatic_reclassification') {
    return [RECLASSIFICATION_RANK, item.queuedAt];
  }
  const soon = item.playerIds
    .map((playerId) => gameStarts.get(playerId))
    .filter((start): start is EpochMs => start !== undefined && start <= horizonEnd);
  return soon.length > 0 ? [SOON_RANK, Math.min(...soon)] : [OTHER_RANK, item.retainedPublishedAt];
}

/**
 * The eligible items in the order of classification (DET-09, CL-DET-13): the owner's
 * requests, the most recent first; the automatic reclassifications, the oldest trigger
 * first; the items with a player whose next game, in `gameStarts` for the active players
 * whose next game is known, starts by `horizonEnd`, the earliest such game first, an
 * article taking its earliest; then all others, the oldest retained instant first. Ties
 * go to the older retained instant, the older first collection, then the lower article
 * identifier.
 */
export function orderQueue(
  items: readonly QueueItem[],
  gameStarts: ReadonlyMap<string, EpochMs>,
  horizonEnd: EpochMs,
): readonly QueueItem[] {
  const ranked = items.map((item) => ({ item, rank: rankOf(item, gameStarts, horizonEnd) }));
  return ranked
    .toSorted((left, right) =>
      firstDifference([
        left.rank[0] - right.rank[0],
        left.rank[1] - right.rank[1],
        byTies(left.item, right.item),
      ]),
    )
    .map(({ item }) => item);
}

/**
 * The next game, when it is known, of each active player among `playerIds`, in name
 * order: a paused or withdrawn player gives no priority (STA-26, JOU-18, CL-DET-13).
 */
async function nextGamesOf(
  db: Reader,
  playerIds: ReadonlySet<string>,
  at: EpochMs,
): Promise<readonly PlayerGame[]> {
  const active = await variantsOfActivePlayers(db);
  const queued = active.filter(({ playerId }) => playerIds.has(playerId));
  const games = await Promise.all(
    queued.map(async ({ playerId, displayName }) => ({
      playerId,
      displayName,
      next: await nextGame(db, playerId, at),
    })),
  );
  const known: PlayerGame[] = [];
  for (const { next, ...player } of games) {
    if (next.ok && next.value.kind === 'game') {
      known.push({ ...player, game: next.value });
    }
  }
  return known;
}

/** The pending parts split between the eligible ones and those marked « classification en échec » (DET-22). */
function splitFailed(parts: Awaited<ReturnType<typeof pendingParts>>) {
  const eligible: PendingPart[] = [];
  const failed: FailedPart[] = [];
  for (const { failedAt, ...part } of parts) {
    if (failedAt === null) {
      eligible.push(part);
    } else {
      failed.push({ ...part, failedAt });
    }
  }
  return { eligible: byArticle(eligible), failed: byArticle(failed) };
}

/** The queue and the next games of the active players of its eligible items, at `at`. */
export async function readQueue(
  db: Reader,
  at: EpochMs,
): Promise<ClassificationQueue & Readonly<{ games: readonly PlayerGame[] }>> {
  const { eligible, failed } = splitFailed(await pendingParts(db));
  const items = eligible.map((group) => itemOf(group));
  const games = await nextGamesOf(db, new Set(items.flatMap((item) => item.playerIds)), at);
  const horizonHours = await getParam(db, 'detection.priorityHorizonHours');
  const gameStarts = new Map(
    games.map(({ playerId, game }) => [playerId, toEpochMs(game.scheduledStartAt)]),
  );
  return {
    eligible: orderQueue(items, gameStarts, toEpochMs(at + horizonHours * HOUR_MS)),
    failed: failed.map((group) => failedItemOf(group)).toSorted(byTies),
    games,
  };
}

/**
 * The classification queue as its view shows it (IHM-71, DET-09, CL-DET-04, CL-DET-13):
 * the eligible items, those holding a pending part not marked « classification en
 * échec », in the order of the next run; then the items holding a failed part, with
 * their mark, which no run submits again (DET-22). An article holding both appears in
 * both lists, each with its own parts.
 */
export async function queue(db: Reader): Promise<ClassificationQueue> {
  const { eligible, failed } = await readQueue(db, now());
  return { eligible, failed };
}

/** The number of articles holding a pending part whose mark of failure meets `mark`. */
async function pendingArticleCount(db: Reader, mark: SQL): Promise<number> {
  const [row] = await db
    .select({ count: countDistinct(articleParts.articleId) })
    .from(articleParts)
    .where(and(eq(articleParts.status, 'pending'), mark));
  return row?.count ?? 0;
}

/** The number of eligible items, articles holding a pending part not marked failed (CL-DET-04, DET-11). */
export async function eligibleCount(db: Reader): Promise<number> {
  return pendingArticleCount(db, isNull(articleParts.classificationFailedAt));
}

/** The number of failed items, articles holding a pending part marked « classification en échec » (DET-22, TRV-46). */
export async function failedCount(db: Reader): Promise<number> {
  return pendingArticleCount(db, isNotNull(articleParts.classificationFailedAt));
}

/** The classification incident while it is open, with its current cause (CL-DET-04, CL-DET-05). */
export async function openIncident(db: Reader): Promise<OpenClassificationIncident | null> {
  const [row] = await db
    .select({
      id: incidents.id,
      cause: classificationIncidentDetails.cause,
      quotaCauses: incidents.quotaCauses,
      openedAt: incidents.openedAt,
    })
    .from(classificationIncidentDetails)
    .innerJoin(incidents, eq(incidents.id, classificationIncidentDetails.incidentId))
    .where(eq(incidents.status, 'open'));
  return row === undefined ? null : { ...row, openedAt: instant(row.openedAt) };
}

/** The end of the last run of `detection` or `classification-resume`, null before the first. */
async function lastQueueRunEnd(db: Reader): Promise<EpochMs | null> {
  const [row] = await db
    .select({ at: max(taskRuns.finishedAt) })
    .from(taskRuns)
    .where(inArray(taskRuns.taskKey, QUEUE_TASKS));
  const at = row?.at ?? null;
  return at === null ? null : instant(at);
}

/**
 * The earliest instant at which a provider of `chain` takes calls again, when the
 * classification incident is open for a provider's quota: its declared boundary, 00:00
 * UTC for Workers AI's day, or the delay of its refusal, Groq's from its headers
 * (CL-DET-04, CL-TRV-12); null otherwise, and for a service not answering.
 */
export async function quotaResetAt(
  db: Reader,
  chain: readonly ProviderName[],
): Promise<EpochMs | null> {
  const incident = await openIncident(db);
  if (incident === null || incident.cause === 'not_answering') {
    return null;
  }
  const resets = await Promise.all(chain.map(async (provider) => nextAvailableAt(db, provider)));
  const known = resets.filter((reset) => reset !== null);
  return known.length === 0 ? null : toEpochMs(Math.min(...known));
}

/**
 * When the `classification-resume` task is due (DET-10, CL-DET-04): null while no item is
 * eligible; at once before any run of `detection` or `classification-resume`; otherwise
 * `detection.queueResumeIntervalHours` after the end of the last such run, or at the
 * quota reset of a provider of `chain`, the providers of the language model's chain,
 * when the classification incident is open for their quota and the reset comes first.
 * The end of a run moves it on, so that it is never due at every tick; an owner's
 * request is an on-demand run, never a rule of this instant.
 */
export async function nextDueAt(
  db: Reader,
  chain: readonly ProviderName[],
): Promise<EpochMs | null> {
  if ((await eligibleCount(db)) === 0) {
    return null;
  }
  const lastEnd = await lastQueueRunEnd(db);
  if (lastEnd === null) {
    return now();
  }
  const intervalHours = await getParam(db, 'detection.queueResumeIntervalHours');
  const afterInterval = lastEnd + intervalHours * HOUR_MS;
  const reset = await quotaResetAt(db, chain);
  return toEpochMs(reset === null ? afterInterval : Math.min(afterInterval, reset));
}

/**
 * Pulls the wake plan after items join the queue (module map §1.9, DET-10): the
 * `classification-resume` task is woken at `nextDueAt`, when an item is eligible. Inside
 * a database pass, which rewrites the plan at its end, `wakeAt` writes nothing.
 */
export async function wakeQueue(db: Reader, chain: readonly ProviderName[]): Promise<void> {
  const dueAt = await nextDueAt(db, chain);
  if (dueAt !== null) {
    await wakeAt(dueAt, RESUME_TASK);
  }
}
