// The detection half of the Lot 2 world of collection and detection (module map, testing):
// the classification queue with its open incident, detected events with each mark, and a
// player's exposure counts; `collectionDetectionLot2` gathers all six scenarios. Every
// outlet, title and player is invented (ADR 0006).
import { and, asc, eq } from 'drizzle-orm';

import {
  articles,
  boxScores,
  classificationIncidentDetails,
  events,
  exposureCounts,
  games,
  incidents,
} from '@/lib/db';
import { open, updateQuotaCauses } from '@/lib/incidents';
import { getParam } from '@/lib/params';
import { now } from '@/lib/time';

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
import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow, present } from '../rows';
import {
  ago,
  article,
  COUNTED_DAYS,
  DAY_MS,
  dayAgo,
  HOUR_MS,
  keptNotRelevantArticles,
  ownSource,
  pressSourcesInEveryStatus,
  story,
} from './collection-detection-lot2-collection';
import { collectionRunsWithAFailedSource } from './collection-detection-lot2-runs';

import type { EventRow } from '../factories/events';
import type { LeaguePlayer } from '../factories/players';
import type { World } from '../scenarios';
import type { SourceRow } from './collection-detection-lot2-collection';
import type { Database, Transaction } from '@/lib/db';

type EventColumns = Partial<typeof events.$inferInsert>;
type QueueKind = 'owner_request' | 'automatic_reclassification' | 'first_classification';

// The season of the invented league that holds the late event's game, and the invented
// player of each scenario: none is a player of the common scenarios or of the Lot 1 world,
// no two scenarios share one, and none has a namesake in the league (`p02` and `p03` share a
// name), so that a journey finds the rows of its scenario by the player's name.
const SEASON = '2026-27';
const QUEUE_PLAYER: LeaguePlayer = 'p07';
const EVENTS_PLAYER: LeaguePlayer = 'p05';
const EXPOSURE_PLAYER: LeaguePlayer = 'p10';
// The classification attempts of a cycle that ended in failure (DET-22).
const CLASSIFICATION_ATTEMPTS = 3;
// A detection confidence above the default threshold of 70 (DET-24).
const CONFIDENT = 88;

// The items of the queue in the order the next run takes them, each queued an hour before
// the one above it (CL-DET-13), after its article was collected an hour earlier and published
// an hour before that: the title, the kind of its entry, and whether its classification
// failed, an hour ago, which lists it apart (DET-22).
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

// The incident of the language model's quota, which detection calls the classification
// incident (CL-DET-04), and the cause that the scenario's stop gives it.
const CLASSIFICATION_INCIDENT = { kind: 'quota_reached', serviceRole: 'language_model' } as const;
const STOP_CAUSE = 'limit_reached';

/** The open classification incident takes the stop's cause first among its causes, and gives its id. */
async function adopt(tx: Transaction): Promise<number> {
  const { kind, serviceRole } = CLASSIFICATION_INCIDENT;
  const held = await tx
    .select({ causes: incidents.quotaCauses })
    .from(incidents)
    .where(
      and(
        eq(incidents.kind, kind),
        eq(incidents.serviceRole, serviceRole),
        eq(incidents.status, 'open'),
      ),
    );
  const { causes } = firstRow(held, 'the open classification incident');
  const others = causes.filter((cause) => cause !== STOP_CAUSE);
  const updated = await updateQuotaCauses(tx, serviceRole, [STOP_CAUSE, ...others]);
  return present(updated, 'the open classification incident');
}

/**
 * Opens the classification incident with the values that `recordStop` of `@/lib/detection`
 * writes, in the seed's transaction, or takes the one that is open: its cause joins its
 * causes as the current one, and the count it was opened with stays, since a second stop
 * changes nothing else. Gives its id (DET-11, CL-DET-04).
 */
async function openClassificationIncident(db: Database, waitingArticles: number): Promise<number> {
  return db.transaction(async (tx) => {
    const opened = await open(tx, {
      ...CLASSIFICATION_INCIDENT,
      quotaCauses: [STOP_CAUSE],
      waitingArticles,
    });
    const incidentId = opened ?? (await adopt(tx));
    await tx
      .insert(classificationIncidentDetails)
      .values({ incidentId, cause: STOP_CAUSE })
      .onConflictDoUpdate({
        target: classificationIncidentDetails.incidentId,
        set: { cause: STOP_CAUSE },
      });
    return incidentId;
  });
}

/**
 * The classification queue with its open incident (DET-09, DET-11, CL-DET-04, CL-DET-13):
 * for an invented player of its own, two items requested by the owner at distinct instants,
 * one automatic reclassification and one first classification, all eligible, and one item
 * whose classification failed, listed apart; the language model's incident of a limit
 * reached, open, with the four articles waiting. Once applied, it is left as it is and
 * gives null.
 */
export async function classificationQueueWithIncident(db: Database): Promise<number | null> {
  const source = await ownSource(db, 'queued');
  const player = await insertPlayer(db, { source: QUEUE_PLAYER });
  if ((await db.$count(articles, eq(articles.link, story(FIRST_QUEUED)))) > 0) {
    return null;
  }
  for (const [index, { title, kind, isFailed }] of QUEUE_ITEMS.entries()) {
    const hours = index + 1;
    const queuedAt = ago(hours * HOUR_MS);
    const processingStatus = 'awaiting_classification';
    const dated = {
      retainedPublishedAt: ago((hours + 2) * HOUR_MS),
      firstCollectedAt: ago((hours + 1) * HOUR_MS),
    };
    const written = await article(db, { source, title }, { processingStatus, ...dated });
    await insertArticlePart(db, {
      articleId: written.id,
      playerId: player.id,
      overrides: {
        queueEntryKind: kind,
        recognizedAt: queuedAt,
        queuedAt,
        classificationFailedAt: isFailed ? ago(HOUR_MS) : null,
        cycleAttempts: isFailed ? CLASSIFICATION_ATTEMPTS : 0,
      },
    });
  }
  return openClassificationIncident(db, QUEUE_ITEMS.filter(({ isFailed }) => !isFailed).length);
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
  const columns = {
    description,
    detectionConfidence: CONFIDENT,
    createdAt: new Date(now()),
    ...overrides,
  };
  return insertDetectedEvent(db, { playerId, overrides: columns });
}

/** The tip-off of the first game of the season in which the player has a box score. */
async function firstTipOff(db: Database, playerId: string): Promise<Date> {
  const rows = await db
    .select({ tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, playerId), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  return firstRow(rows, 'the first game of the player').tipOff;
}

/** The event that three articles source, each attached by a fact of its own, published an hour apart, the first and earliest giving the event's reference date (DET-27, DET-30, CA-DET-15). */
async function eventOfThreeArticles(
  db: Database,
  source: SourceRow,
  playerId: string,
): Promise<EventRow> {
  const event = await detectedOf(
    db,
    { playerId, description: 'Harbor City guard covered by three outlets.' },
    { referenceAt: ago(SOURCING_TITLES.length * HOUR_MS) },
  );
  for (const [index, title] of SOURCING_TITLES.entries()) {
    const publishedAt = ago((SOURCING_TITLES.length - index) * HOUR_MS);
    const sourcing = await article(
      db,
      { source, title },
      {
        processingStatus: 'attached',
        retainedPublishedAt: publishedAt,
        firstCollectedAt: publishedAt,
      },
    );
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

/**
 * The event dated a day before the tip-off of the first game of the player in the season,
 * so that this game is its expected game, created an hour after that tip-off and classified
 * by the owner, who gives no confidence (CL-DET-07); and the dismissed one, created two hours
 * ago and dismissed an hour ago, the dismissal recorded when it was made.
 */
async function lateAndDismissed(
  db: Database,
  playerId: string,
): Promise<Readonly<{ afterTipOff: EventRow; dismissed: EventRow }>> {
  const tipOffAt = await firstTipOff(db, playerId);
  const tipOff = tipOffAt.getTime();
  const afterTipOff = await detectedOf(
    db,
    { playerId, description: 'Harbor City guard noticed after his game began.' },
    {
      referenceAt: new Date(tipOff - DAY_MS),
      createdAt: new Date(tipOff + HOUR_MS),
      classificationOrigin: 'user',
      detectionConfidence: null,
    },
  );
  const createdAt = ago(2 * HOUR_MS);
  const dismissedAt = ago(HOUR_MS);
  const dismissed = await detectedOf(
    db,
    { playerId, description: 'Harbor City guard mentioned in passing.' },
    {
      referenceAt: createdAt,
      createdAt,
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt,
    },
  );
  await insertEventStatusChange(db, {
    playerEventId: dismissed.id,
    overrides: { changedAt: dismissedAt },
  });
  return { afterTipOff, dismissed };
}

/** The events that carry a stored mark, each with its mark set now. */
async function markedEvents(db: Database, playerId: string): Promise<readonly EventRow[]> {
  const marked: EventRow[] = [];
  for (const [description, mark] of MARKED_EVENTS) {
    const event = await detectedOf(db, { playerId, description });
    await insertEventMark(db, { playerEventId: event.id, overrides: { mark } });
    marked.push(event);
  }
  return marked;
}

/**
 * The detected events of an invented player of their own with each mark (DET-21, DET-32, DET-33,
 * DET-43, DET-58, CL-DET-16): one with its dating to verify, one that may repeat a
 * historical event, one whose description is to review, one dated a day before the tip-off
 * of his team's first game of 2026-27, his expected game, and created an hour after it, and
 * classified by the owner (the mark "detected after tip-off" is derived, never stored), one
 * dismissed as not an event, and one born of three articles, of a source of their own. He
 * has his box scores of the season, which his expected game is read from. Once applied, it
 * is left as it is and gives null.
 */
export async function detectedEventsWithEveryMark(db: Database): Promise<DetectedEvents | null> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const source = await ownSource(db, 'sourcing');
  const player = await insertPlayer(db, { source: EVENTS_PLAYER });
  await insertBoxScores(db, { playerId: player.id, source: EVENTS_PLAYER, season: SEASON });
  const held = and(eq(events.playerId, player.id), eq(events.description, DATING_TO_VERIFY));
  if ((await db.$count(events, held)) > 0) {
    return null;
  }
  const marked = await markedEvents(db, player.id);
  const { afterTipOff, dismissed } = await lateAndDismissed(db, player.id);
  const ofThreeArticles = await eventOfThreeArticles(db, source, player.id);
  return { marked, afterTipOff, dismissed, ofThreeArticles };
}

/**
 * A player with exposure counts (DET-06, DET-57, JOU-03): an invented player of
 * its own, followed, with the number of articles that cited him on each of the last three days of
 * the owner's zone, 1, 2 and 3 from the oldest. Once applied, it is left as it is and
 * gives null.
 */
export async function playerWithExposureCounts(db: Database): Promise<number | null> {
  const player = await insertPlayer(db, { source: EXPOSURE_PLAYER });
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
