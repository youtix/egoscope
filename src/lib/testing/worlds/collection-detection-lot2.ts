// The detection half of the Lot 2 world of collection and detection (module map, testing):
// the classification queue with its open incident and a player's exposure counts;
// `collectionDetectionLot2` gathers all six scenarios. Every outlet, title and player is
// invented (ADR 0006).
import { and, eq } from 'drizzle-orm';

import { articles, classificationIncidentDetails, exposureCounts, incidents } from '@/lib/db';
import { open, updateQuotaCauses } from '@/lib/incidents';
import { getParam } from '@/lib/params';

import { insertArticlePart, insertExposureCount } from '../factories/detection';
import { insertPlayer } from '../factories/players';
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
import { detectedEventsWithEveryMark } from './collection-detection-lot2-events';
import { collectionRunsWithAFailedSource } from './collection-detection-lot2-runs';

import type { LeaguePlayer } from '../factories/players';
import type { World } from '../scenarios';
import type { Database, Transaction } from '@/lib/db';

type QueueKind = 'owner_request' | 'automatic_reclassification' | 'first_classification';

// The invented player of each scenario (the events' is in its own file): none is a player of
// the common scenarios or of the Lot 1 world, no two scenarios share one, and none has a
// namesake in the league (`p02` and `p03` share a name), so that a journey finds the rows of
// its scenario by the player's name.
const QUEUE_PLAYER: LeaguePlayer = 'p07';
const EXPOSURE_PLAYER: LeaguePlayer = 'p10';
// The classification attempts of a cycle that ended in failure (DET-22).
const CLASSIFICATION_ATTEMPTS = 3;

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

// The instants of the article of the item that entered the queue `hours` ago: collected an
// hour before it entered, and published an hour before that.
const collectedAt = (hours: number): Date => ago((hours + 1) * HOUR_MS);
const publishedAt = (hours: number): Date => ago((hours + 2) * HOUR_MS);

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
 * for an invented player of its own, followed an hour before the oldest of his articles was
 * published, two items requested by the owner at distinct instants, one automatic
 * reclassification and one first classification, all eligible, and one item whose
 * classification failed, listed apart; the language model's incident of a limit reached,
 * open, with the four articles waiting. Once applied, it is left as it is and gives null.
 */
export async function classificationQueueWithIncident(db: Database): Promise<number | null> {
  const source = await ownSource(db, 'queued', collectedAt(1));
  const player = await insertPlayer(db, {
    source: QUEUE_PLAYER,
    overrides: { addedAt: publishedAt(QUEUE_ITEMS.length + 1) },
  });
  if ((await db.$count(articles, eq(articles.link, story(FIRST_QUEUED)))) > 0) {
    return null;
  }
  for (const [index, { title, kind, isFailed }] of QUEUE_ITEMS.entries()) {
    const hours = index + 1;
    const queuedAt = ago(hours * HOUR_MS);
    const processingStatus = 'awaiting_classification';
    const dated = { retainedPublishedAt: publishedAt(hours), firstCollectedAt: collectedAt(hours) };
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

/**
 * A player with exposure counts (DET-06, DET-57, JOU-03): an invented player of its own,
 * followed since four days ago, with the number of articles that cited him on each of the
 * last three days of the owner's zone, 1, 2 and 3 from the oldest. Once applied, it is left
 * as it is and gives null.
 */
export async function playerWithExposureCounts(db: Database): Promise<number | null> {
  const player = await insertPlayer(db, {
    source: EXPOSURE_PLAYER,
    // Followed before the first counted day began, whatever the hour of the day.
    overrides: { addedAt: ago((COUNTED_DAYS + 1) * DAY_MS) },
  });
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
