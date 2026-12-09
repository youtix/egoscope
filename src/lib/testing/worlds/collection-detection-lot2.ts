// The detection half of the Lot 2 world of collection and detection (module map, testing):
// the classification queue with its open incident, detected events with each mark, and a
// player's exposure counts; `collectionDetectionLot2` gathers all six scenarios. Every
// outlet, title and player is invented (ADR 0006).
import { and, asc, eq, inArray } from 'drizzle-orm';

import {
  articles,
  classificationIncidentDetails,
  events,
  exposureCounts,
  games,
  teamSourceRefs,
} from '@/lib/db';
import { open } from '@/lib/incidents';
import { getParam } from '@/lib/params';

import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventMark,
  insertEventStatusChange,
  insertExposureCount,
} from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import { insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow, present } from '../rows';
import {
  ago,
  article,
  collectionRunsWithAFailedSource,
  COUNTED_DAYS,
  dayAgo,
  FAILED_ATTEMPTS,
  HOUR_MS,
  keptNotRelevantArticles,
  pressSourcesInEveryStatus,
  sourcesOf,
  story,
} from './collection-detection-lot2-collection';

import type { EventRow } from '../factories/events';
import type { World } from '../scenarios';
import type { Database } from '@/lib/db';

type EventColumns = Partial<typeof events.$inferInsert>;
type QueueKind = 'owner_request' | 'automatic_reclassification' | 'first_classification';

// The season of the invented league that holds the late event's game, and the source
// identifier of the team of the first invented player.
const SEASON = '2026-27';
const FIRST_TEAM = '1';
// A detection confidence above the default threshold of 70 (DET-24).
const CONFIDENT = 88;

// The items of the queue in the order the next run takes them, each queued an hour after
// the one before it was (CL-DET-13): the title, the kind of its entry, and whether its
// classification failed, which lists it apart (DET-22).
const FIRST_QUEUED = 'Second guard asks for the ball in the final minutes';
const QUEUE_ITEMS: readonly Readonly<{ title: string; kind: QueueKind; isFailed: boolean }>[] = [
  { title: FIRST_QUEUED, kind: 'owner_request', isFailed: false },
  {
    title: 'Second guard answers the critics after the win',
    kind: 'owner_request',
    isFailed: false,
  },
  {
    title: 'Second guard and the new offense of his team',
    kind: 'automatic_reclassification',
    isFailed: false,
  },
  { title: 'Second guard on the front page again', kind: 'first_classification', isFailed: false },
  { title: 'Second guard misses practice with a sore knee', kind: 'owner_request', isFailed: true },
];

/**
 * The classification queue with its open incident (DET-09, DET-11, CL-DET-04, CL-DET-13):
 * for the second invented player, two items requested by the owner at distinct instants,
 * one automatic reclassification and one first classification, all eligible, and one item
 * whose classification failed, listed apart; the language model's incident of a limit
 * reached, open, with the four articles waiting. Once applied, it is left as it is and
 * gives null.
 */
export async function classificationQueueWithIncident(db: Database): Promise<number | null> {
  const { working } = await sourcesOf(db);
  const player = await insertPlayer(db, { source: 'p02' });
  if ((await db.$count(articles, eq(articles.link, story(FIRST_QUEUED)))) > 0) {
    return null;
  }
  for (const [index, { title, kind, isFailed }] of QUEUE_ITEMS.entries()) {
    const written = await article(
      db,
      { sourceId: working.id, title },
      {
        processingStatus: 'awaiting_classification',
      },
    );
    await insertArticlePart(db, {
      articleId: written.id,
      playerId: player.id,
      overrides: {
        queueEntryKind: kind,
        queuedAt: ago((index + 1) * HOUR_MS),
        classificationFailedAt: isFailed ? ago(HOUR_MS) : null,
        cycleAttempts: isFailed ? FAILED_ATTEMPTS : 0,
      },
    });
  }
  const waitingArticles = QUEUE_ITEMS.filter(({ isFailed }) => !isFailed).length;
  const opening = {
    kind: 'quota_reached',
    serviceRole: 'language_model',
    waitingArticles,
  } as const;
  const opened = await db.transaction(async (tx) =>
    open(tx, { ...opening, quotaCauses: ['limit_reached'] }),
  );
  const incidentId = present(opened, 'the classification incident');
  await db.insert(classificationIncidentDetails).values({ incidentId, cause: 'limit_reached' });
  return incidentId;
}

/** What `detectedEventsWithEveryMark` wrote. */
export type DetectedEvents = Readonly<{
  marked: readonly EventRow[];
  afterTipOff: EventRow;
  dismissed: EventRow;
  ofThreeArticles: EventRow;
}>;

// The events that carry a stored mark, and the three articles that source another event.
const DATING_TO_VERIFY = 'Harbor City guard dated by a late report.';
const MARKED_EVENTS = [
  [DATING_TO_VERIFY, 'dating_to_verify'],
  ['Harbor City guard repeats an earlier storm.', 'possible_historical_duplicate'],
  ['Harbor City guard reported with a long description.', 'description_to_review'],
] as const;
const SOURCING_TITLES = [
  'Three outlets cover the guard, first report',
  'Three outlets cover the guard, second report',
  'Three outlets cover the guard, third report',
];

/** A detected event of the player, confident, its columns replaced by `overrides`. */
async function detectedOf(
  db: Database,
  of: Readonly<{ playerId: string; description: string }>,
  overrides: EventColumns = {},
): Promise<EventRow> {
  const { playerId, description } = of;
  const columns = { description, detectionConfidence: CONFIDENT, ...overrides };
  return insertDetectedEvent(db, { playerId, overrides: columns });
}

/** The tip-off of the first game of the first invented player's team in the season. */
async function firstTipOff(db: Database): Promise<Date> {
  const team = db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, FIRST_TEAM));
  const rows = await db
    .select({ tipOff: games.scheduledStartAt })
    .from(games)
    .where(and(eq(games.season, SEASON), inArray(games.homeTeamId, team)))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  return firstRow(rows, 'the first game of the first team').tipOff;
}

/** The event that three articles source, each attached by a fact of its own, the first giving the date (DET-27, DET-30). */
async function eventOfThreeArticles(
  db: Database,
  sourceId: number,
  playerId: string,
): Promise<EventRow> {
  const event = await detectedOf(db, {
    playerId,
    description: 'Harbor City guard covered by three outlets.',
  });
  for (const [index, title] of SOURCING_TITLES.entries()) {
    const sourcing = await article(db, { sourceId, title }, { processingStatus: 'attached' });
    const part = await insertArticlePart(db, {
      articleId: sourcing.id,
      playerId,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null, detectionConfidence: CONFIDENT },
    });
    await insertArticleAttachment(db, {
      articleId: sourcing.id,
      playerEventId: event.id,
      classificationFactId: fact.id,
      overrides: { isReference: index === 0 },
    });
  }
  return event;
}

/** The event created an hour after the tip-off and classified by the owner, and the dismissed one. */
async function lateAndDismissed(
  db: Database,
  playerId: string,
): Promise<Readonly<{ afterTipOff: EventRow; dismissed: EventRow }>> {
  const tipOff = await firstTipOff(db);
  const afterTipOff = await detectedOf(
    db,
    { playerId, description: 'Harbor City guard noticed after his game began.' },
    {
      referenceAt: tipOff,
      createdAt: new Date(tipOff.getTime() + HOUR_MS),
      classificationOrigin: 'user',
    },
  );
  const dismissed = await detectedOf(
    db,
    { playerId, description: 'Harbor City guard mentioned in passing.' },
    {
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: ago(HOUR_MS),
    },
  );
  await insertEventStatusChange(db, { playerEventId: dismissed.id });
  return { afterTipOff, dismissed };
}

/**
 * The detected events of the first invented player with each mark (DET-21, DET-32,
 * DET-33, DET-43, DET-58, CL-DET-16): one with its dating to verify, one that may repeat a
 * historical event, one whose description is to review, one created an hour after the
 * tip-off of his team's first game of 2026-27 and classified by the owner (the mark
 * "detected after tip-off" is derived, never stored), one dismissed as not an event, and
 * one born of three articles. Once applied, it is left as it is and gives null.
 */
export async function detectedEventsWithEveryMark(db: Database): Promise<DetectedEvents | null> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const { working } = await sourcesOf(db);
  const player = await insertPlayer(db, { source: 'p01' });
  const held = and(eq(events.playerId, player.id), eq(events.description, DATING_TO_VERIFY));
  if ((await db.$count(events, held)) > 0) {
    return null;
  }
  const marked: EventRow[] = [];
  for (const [description, mark] of MARKED_EVENTS) {
    const event = await detectedOf(db, { playerId: player.id, description });
    await insertEventMark(db, { playerEventId: event.id, overrides: { mark } });
    marked.push(event);
  }
  const { afterTipOff, dismissed } = await lateAndDismissed(db, player.id);
  const ofThreeArticles = await eventOfThreeArticles(db, working.id, player.id);
  return { marked, afterTipOff, dismissed, ofThreeArticles };
}

/**
 * A player with exposure counts (DET-06, DET-57, JOU-03): the second invented player,
 * followed, with the number of articles that cited him on each of the last three days of
 * the owner's zone, 1, 2 and 3 from the oldest. Once applied, it is left as it is and
 * gives null.
 */
export async function playerWithExposureCounts(db: Database): Promise<number | null> {
  const player = await insertPlayer(db, { source: 'p02' });
  if ((await db.$count(exposureCounts, eq(exposureCounts.playerId, player.id))) > 0) {
    return null;
  }
  const zone = await getParam(db, 'display.timeZone');
  for (let days = 0; days < COUNTED_DAYS; days += 1) {
    const countedOn = dayAgo(zone, days);
    await insertExposureCount(db, {
      playerId: player.id,
      countedOn,
      overrides: { articleCount: COUNTED_DAYS - days },
    });
  }
  return COUNTED_DAYS;
}

/**
 * The world of collection and detection, Lot 2, which `scenarios.ts` registers: the
 * scenarios `press-sources-in-every-status`, `collection-runs-with-a-failed-source`,
 * `classification-queue-with-incident`, `kept-not-relevant-articles`,
 * `detected-events-with-every-mark` and `player-with-exposure-counts`. Each writes the
 * sources it needs when no scenario did, and leaves the rows it wrote as they are.
 */
export const collectionDetectionLot2: World = {
  'press-sources-in-every-status': pressSourcesInEveryStatus,
  'collection-runs-with-a-failed-source': collectionRunsWithAFailedSource,
  'classification-queue-with-incident': classificationQueueWithIncident,
  'kept-not-relevant-articles': keptNotRelevantArticles,
  'detected-events-with-every-mark': detectedEventsWithEveryMark,
  'player-with-exposure-counts': playerWithExposureCounts,
};
