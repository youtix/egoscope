// The world of the sensitive-crosscutting area, Lot 2 (module map, testing): the state of
// the whole installation that the status journey reads, a news collection that has not
// succeeded for three days. The event that every Lot 2 module holds rows of, which the
// withdrawal journey and the cascade tests change, is a per-caller scenario of
// src/lib/testing/instances/: own-lot2-event-everywhere.
import { and, eq } from 'drizzle-orm';

import { taskRuns } from '@/lib/db';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';

import { insertCollectionRun } from '../factories/collection';

import type { World } from '../scenarios';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The last collection that succeeded started at noon US Eastern on 16 November 2026 and
// took three minutes.
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const MS_PER_HOUR = MINUTES_PER_HOUR * MS_PER_MINUTE;
const COLLECTION_HOUR_EASTERN = 12;
const COLLECTION_MINUTES = 3;
const COLLECTION_DURATION_MS = COLLECTION_MINUTES * MS_PER_MINUTE;
const COLLECTION_START_MS = COLLECTION_HOUR_EASTERN * MS_PER_HOUR;

/**
 * When the last successful collection of `noNewsCollectionForThreeDays` finished: three
 * minutes after its start at noon US Eastern on 16 November 2026. A journey sets the clock
 * three days later, through `/api/test/clock`.
 */
export const NEWS_COLLECTED_AT: EpochMs = toEpochMs(
  gameDayStart(toIsoDate('2026-11-16')) + COLLECTION_START_MS + COLLECTION_DURATION_MS,
);

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own (TRV-27, TRV-32, TRV-46, CA-TRV-27): a news collection that has not succeeded
 * for three days because the host was down. One scheduled run of `news-collection`, due and
 * started three minutes before `NEWS_COLLECTED_AT` and finished then, which succeeded; no
 * run follows it, a stopped host starting none, so that the clock set three days after
 * `NEWS_COLLECTED_AT` leaves it the last run and the last success. It is no scenario of a
 * server that other journeys share: those run collections, and a world that writes a run
 * of its own, the collection and detection world of Lot 2 among them, writes later ones.
 * It writes no source and no article, and loads no season. Once applied, it is left as it
 * is.
 */
export async function noNewsCollectionForThreeDays(db: Database): Promise<void> {
  const finishedAt = new Date(NEWS_COLLECTED_AT);
  const held = await db.$count(
    taskRuns,
    and(eq(taskRuns.taskKey, 'news-collection'), eq(taskRuns.finishedAt, finishedAt)),
  );
  if (held > 0) {
    return;
  }
  const startedAt = new Date(NEWS_COLLECTED_AT - COLLECTION_DURATION_MS);
  await insertCollectionRun(db, { overrides: { dueAt: startedAt, startedAt, finishedAt } });
}

/** The scenarios of the sensitive-crosscutting area, Lot 2, by name: each starts with the area's name. */
export const sensitiveCrosscuttingLot2: World = {
  'sensitive-crosscutting-no-news-collection-for-three-days': noNewsCollectionForThreeDays,
};
