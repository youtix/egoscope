// The detected events of the Lot 2 world of collection and detection (module map, testing):
// events with each stored mark, a dismissed one and one born of three articles, of an invented
// player of their own. Every outlet, title and player is invented (ADR 0006).
import { and, asc, eq, min } from 'drizzle-orm';

import { boxScores, events, games } from '@/lib/db';
import { now } from '@/lib/time';

import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventMark,
  insertEventStatusChange,
} from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import { insertBoxScores, insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow, present } from '../rows';
import { ago, article, DAY_MS, HOUR_MS, ownSource } from './collection-detection-lot2-collection';

import type { EventRow } from '../factories/events';
import type { LeaguePlayer } from '../factories/players';
import type { SourceRow } from './collection-detection-lot2-collection';
import type { Database } from '@/lib/db';

type EventColumns = Partial<typeof events.$inferInsert>;

// The season of the invented league that holds the late event's game, and the invented
// player of the scenario, whose name no other followed player of the league has.
const SEASON = '2026-27';
const EVENTS_PLAYER: LeaguePlayer = 'p05';
// A detection confidence above the default threshold of 70 (DET-24).
const CONFIDENT = 88;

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

/** The instant an hour before the day before the first game of the season, from which the player is followed: the late event's reference date, the oldest of his rows, comes after it. */
async function followedSince(db: Database): Promise<Date> {
  const rows = await db
    .select({ start: min(games.scheduledStartAt) })
    .from(games)
    .where(eq(games.season, SEASON));
  const { start } = firstRow(rows, 'the first game of the season');
  return new Date(present(start, 'the first game of the season').getTime() - DAY_MS - HOUR_MS);
}

/** The event that three articles source, each attached by a fact of its own, published an hour apart, the first and earliest giving the event's reference date (DET-27, DET-30). */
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
 * is followed since a day before the season's first game, has his box scores of the season,
 * which his expected game is read from. Once applied, it
 * is left as it is and gives null.
 */
export async function detectedEventsWithEveryMark(db: Database): Promise<DetectedEvents | null> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  // Its third and latest article was published and first collected an hour ago.
  const source = await ownSource(db, 'sourcing', ago(HOUR_MS));
  const player = await insertPlayer(db, {
    source: EVENTS_PLAYER,
    overrides: { addedAt: await followedSince(db) },
  });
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
