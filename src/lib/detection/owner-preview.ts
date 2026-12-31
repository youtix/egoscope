// What a form shows before the owner classifies or rescues an article by hand (DET-13,
// DET-49): the detected events that the article could join (DET-28), and whether the fact
// looks already reported by a historical event (DET-58). It writes nothing.
import 'server-only';

import { eq } from 'drizzle-orm';

import { articleAttachments, articles } from '@/lib/db';
import { eventsOfPlayer } from '@/lib/events';
import { getParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { toEpochMs } from '@/lib/time';

import { historicalCheck, historicalEvents } from './grouping-checks';
import { settingsOf } from './grouping-create';

import type { Database, Transaction } from '@/lib/db';
import type {
  DateOrInstant,
  DetectedEvent,
  DetectedReference,
  DetectedState,
  HistoricalEvent,
  PlayerEvent,
} from '@/lib/events';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

const MS_PER_HOUR = 3_600_000;

/** The owner's choice for one article: a followed player and a validated type. */
export type OwnerClassificationChoice = Readonly<{
  articleId: number;
  playerId: string;
  eventTypeId: string;
}>;

/** A detected event that the article could join (DET-28). */
export type JoinableEvent = Readonly<{
  playerEventId: number;
  description: string;
  referenceDate: Pick<DetectedReference, 'at' | 'precision'>;
  detectedStatus: DetectedState['detectedStatus'];
  /** A save then supersedes the fact into the event and attaches nothing (CL-DET-03). */
  isSourcedByArticle: boolean;
}>;

/** The historical event that reports the same fact, its public date as recorded (DET-58). */
export type ReportedEvent = Readonly<{
  playerEventId: number;
  description: string;
  referenceDate: DateOrInstant;
}>;

/** What the owner is shown before the choice is saved (DET-28, DET-58, CL-DET-10). */
export type OwnerClassificationPreview = Readonly<{
  joinable: readonly JoinableEvent[];
  sameFactAs: ReportedEvent | null;
  possibleDuplicate: boolean;
}>;

/** Why there is nothing to propose, in the order judged. */
export type OwnerPreviewRefusal = 'article_not_found' | 'player_not_active' | 'type_not_validated';

/** The article as the proposals and the correspondence read it, and the latter's window. */
type Context = Readonly<{ at: EpochMs; link: string; windowDays: number }>;

/** The context of a choice that is not refused (DET-49, ADR 0015). */
async function contextOf(
  tx: Transaction,
  { articleId, playerId, eventTypeId }: OwnerClassificationChoice,
): Promise<Result<Context, OwnerPreviewRefusal>> {
  const [article] = await tx
    .select({ link: articles.link, at: articles.retainedPublishedAt })
    .from(articles)
    .where(eq(articles.id, articleId));
  if (article === undefined) {
    return err('article_not_found');
  }
  const player = await getPlayer(tx, playerId);
  if (player?.status !== 'active') {
    return err('player_not_active');
  }
  const { sheets, windowDays } = await settingsOf(tx);
  return sheets.has(eventTypeId)
    ? ok({ at: toEpochMs(article.at.getTime()), link: article.link, windowDays })
    : err('type_not_validated');
}

/** The later reference first, then the lower identifier. */
function mostRecentFirst(a: JoinableEvent, b: JoinableEvent): number {
  const later = b.referenceDate.at - a.referenceDate.at;
  return later === 0 ? a.playerEventId - b.playerEventId : later;
}

/**
 * The player's detected events of the type that the model would receive for the article
 * (DET-28, CL-DET-11): a dismissed one whatever its age, since a later article joins it
 * (DET-44), any other from the grouping window before the article on, with no upper bound
 * (DET-29). The most recent reference comes first, then the lower identifier.
 */
async function joinableEvents(
  tx: Transaction,
  { articleId, eventTypeId }: OwnerClassificationChoice,
  { recorded, at }: Readonly<{ recorded: readonly PlayerEvent[]; at: EpochMs }>,
): Promise<readonly JoinableEvent[]> {
  const cutoff = at - (await getParam(tx, 'detection.groupingWindowHours')) * MS_PER_HOUR;
  const attachments = await tx
    .select({ playerEventId: articleAttachments.playerEventId })
    .from(articleAttachments)
    .where(eq(articleAttachments.articleId, articleId));
  const sourced = new Set(attachments.map(({ playerEventId }) => playerEventId));
  return recorded
    .filter(
      (event): event is DetectedEvent =>
        event.origin === 'detected' &&
        event.eventTypeId === eventTypeId &&
        (event.detectedStatus === 'dismissed' || event.referenceDate.at >= cutoff),
    )
    .map(({ playerEventId, description, referenceDate, detectedStatus }) => ({
      playerEventId,
      description,
      referenceDate: { at: referenceDate.at, precision: referenceDate.precision },
      detectedStatus,
      isSourcedByArticle: sourced.has(playerEventId),
    }))
    .toSorted(mostRecentFirst);
}

/**
 * What the player's historical events are to the fact, by grouping's own rule (DET-58,
 * CL-DET-10): the one that reports it, if any, and whether it would be marked a possible
 * duplicate. No coverage group dates an event of the owner's choice (CL-DET-27).
 */
async function correspondenceOf(
  tx: Transaction,
  { playerId, eventTypeId }: OwnerClassificationChoice,
  { recorded, at, link, windowDays }: Context & Readonly<{ recorded: readonly PlayerEvent[] }>,
): Promise<Pick<OwnerClassificationPreview, 'sameFactAs' | 'possibleDuplicate'>> {
  const source = { playerId, at, link };
  const { sameFactAs, possibleDuplicate } = historicalCheck(
    await historicalEvents(tx, playerId),
    { source, eventTypeId, group: null },
    windowDays,
  );
  const [reported = null] = recorded
    .filter(
      (event): event is HistoricalEvent =>
        event.origin === 'historical' && event.playerEventId === sameFactAs,
    )
    .map(({ playerEventId, description, referenceDate }) => ({
      playerEventId,
      description,
      referenceDate,
    }));
  return { sameFactAs: reported, possibleDuplicate };
}

/**
 * What to show the owner before an article is classified or rescued by hand for one
 * player, who need not be one that the article recognizes (DET-49), and one validated
 * type: the detected events that the article could join, the most recent first (DET-28,
 * DET-29, DET-44, CL-DET-11), and the historical event that reports the same fact, or
 * whether the new event would be marked a possible duplicate (DET-58, CL-DET-10). Refused
 * when the article is no longer kept, the player is not active or the type is not a
 * validated one that classification serves, in that order (ADR 0015). It writes nothing
 * and permits nothing: an event may go before the save, so the operation that records the
 * owner's choice judges it again in its own transaction.
 */
export async function previewOwnerClassification(
  db: Database,
  choice: OwnerClassificationChoice,
): Promise<Result<OwnerClassificationPreview, OwnerPreviewRefusal>> {
  return db.transaction(async (tx) => {
    const context = await contextOf(tx, choice);
    if (!context.ok) {
      return context;
    }
    const recorded = await eventsOfPlayer(tx, choice.playerId);
    const joinable = await joinableEvents(tx, choice, { recorded, at: context.value.at });
    const correspondence = await correspondenceOf(tx, choice, { ...context.value, recorded });
    return ok({ joinable, ...correspondence });
  });
}
