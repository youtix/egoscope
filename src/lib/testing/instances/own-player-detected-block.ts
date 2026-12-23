import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { getParam } from '@/lib/params';
import { addDays, now, userDay } from '@/lib/time';

import { insertEventMark, insertExposureCount } from '../factories/detection';
import { insertDetectedEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownPlayerDetectedBlock` wrote under one key: the paused player and what the block must show of him. */
export type OwnPlayerDetectedBlock = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  eventType: Readonly<{ id: string; name: string }>;
  /** The articles of the exposure indicator and the days it counts them over. */
  exposure: Readonly<{ articleCount: number; windowDays: number }>;
  /** The event of the model, with its confidence and its one stored mark, newest. */
  modelEvent: Readonly<{ id: number; confidence: number }>;
  /** The event that the owner dismissed, with its reason, which has no game to place it. */
  dismissedEvent: Readonly<{ id: number; confidence: number }>;
  /** The event that the owner classified, with no confidence. */
  ownEvent: Readonly<{ id: number }>;
}>;

// The days before the owner's day on which the player's counts stand, with their articles:
// two inside the default period of `players.exposureWindowDays`, 30 days, and one before it,
// all within the 90 days that the counts are kept, so that the purge that runs at the app's
// opening keeps them. The indicator shows the sum of those inside the period in force.
const RECENT_DAYS_AGO = 1;
const RECENT_ARTICLES = 5;
const EARLIER_DAYS_AGO = 10;
const EARLIER_ARTICLES = 7;
const BEFORE_THE_WINDOW_DAYS_AGO = 45;
const BEFORE_THE_WINDOW_ARTICLES = 100;
const COUNTS = [
  { daysAgo: RECENT_DAYS_AGO, articleCount: RECENT_ARTICLES },
  { daysAgo: EARLIER_DAYS_AGO, articleCount: EARLIER_ARTICLES },
  { daysAgo: BEFORE_THE_WINDOW_DAYS_AGO, articleCount: BEFORE_THE_WINDOW_ARTICLES },
] as const;
// The detection confidences of the two model events.
const MODEL_CONFIDENCE = 88;
const DISMISSED_CONFIDENCE = 70;
// The events are created one hour apart, the model's the newest.
const HOUR_MS = 3_600_000;
const MODEL_HOURS_AGO = 1;
const DISMISSED_HOURS_AGO = 2;
const OWN_HOURS_AGO = 3;

/** The name of the player of the instance `key`, an invented one. */
const nameOf = (key: InstanceKey): string => `Orrin Pellew ${key}`;

/** Whether the player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, nameOf(key)));
  return players.length > 0;
}

/** The instant `hours` hours before the server's clock, as a column takes it. */
const hoursAgo = (hours: number): Date => new Date(now() - hours * HOUR_MS);

/**
 * Writes the instance `key`: the shared media storm, a paused player `Orrin Pellew <key>`
 * with exposure counts on two days inside the period and one before it, and three
 * detected events of his, each created in the last hours of the server's clock: one of the
 * model with a confidence and the mark "dating to verify", one dismissed as an old fact,
 * and one that the owner classified. Answers what the block shows of them.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnPlayerDetectedBlock> {
  const eventType = await insertEventType(db);
  const player = await insertUnmappedPlayer(db, { displayName: nameOf(key), status: 'paused' });
  const [zone, windowDays] = await Promise.all([
    getParam(db, 'display.timeZone'),
    getParam(db, 'players.exposureWindowDays'),
  ]);
  const today = userDay(now(), zone);
  for (const { daysAgo, articleCount } of COUNTS) {
    await insertExposureCount(db, {
      playerId: player.id,
      countedOn: addDays(today, -daysAgo),
      overrides: { articleCount },
    });
  }
  const model = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: { createdAt: hoursAgo(MODEL_HOURS_AGO), detectionConfidence: MODEL_CONFIDENCE },
  });
  await insertEventMark(db, {
    playerEventId: model.id,
    overrides: { setAt: hoursAgo(MODEL_HOURS_AGO) },
  });
  const dismissed = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: {
      createdAt: hoursAgo(DISMISSED_HOURS_AGO),
      detectionConfidence: DISMISSED_CONFIDENCE,
      detectedStatus: 'dismissed',
      dismissalReason: 'old_fact',
      dismissedAt: hoursAgo(0),
    },
  });
  const own = await insertDetectedEvent(db, {
    playerId: player.id,
    overrides: {
      createdAt: hoursAgo(OWN_HOURS_AGO),
      classificationOrigin: 'user',
      detectionConfidence: null,
    },
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    eventType: { id: eventType.id, name: eventType.name },
    exposure: {
      // A count of `daysAgo` days ago is in the period of `windowDays` days ending today.
      articleCount: COUNTS.filter(({ daysAgo }) => daysAgo < windowDays).reduce(
        (total, { articleCount }) => total + articleCount,
        0,
      ),
      windowDays,
    },
    modelEvent: { id: model.id, confidence: MODEL_CONFIDENCE },
    dismissedEvent: { id: dismissed.id, confidence: DISMISSED_CONFIDENCE },
    ownEvent: { id: own.id },
  };
}

/**
 * The rows of the player page's detected-events journey (JOU-03, JOU-26, DET-57, DET-43,
 * DET-25, DET-32): a paused player of the key, whose exposure counts the indicator sums over
 * its period, and his three detected events, one of the model with a confidence and a mark,
 * one dismissed with its reason and one that the owner classified, so that the journey reads
 * every kind on his page and no other journey touches them. He is paused, so that the
 * instance takes no place under `players.maxActive`. It needs no world scenario first: it
 * writes the media storm when no scenario has, and reads it unchanged otherwise.
 */
export const ownPlayerDetectedBlock: InstanceScenario<OwnPlayerDetectedBlock> = {
  exists: isWritten,
  write,
};
