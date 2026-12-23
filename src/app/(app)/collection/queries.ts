import 'server-only';

import { sql } from 'drizzle-orm';

import { runs as collectionRuns, sources } from '@/lib/collection';
import { articles } from '@/lib/db';
import { classificationChain, runs as detectionRuns, queueSummary } from '@/lib/detection';
import { getParam } from '@/lib/params';

import type { CollectionRun, SourceOverview } from '@/lib/collection';
import type { Database } from '@/lib/db';
import type { QueueSummary } from '@/lib/detection';
import type { EpochMs } from '@/lib/time';

/** The press sources that are read, counted by health (COL-40). */
type SourceCounts = Readonly<{ active: number; down: number; silent: number }>;

/** The latest collection run: its start and its result, null while it runs (COL-48). */
type LastCollectionRun = Readonly<{
  startedAt: EpochMs;
  result: CollectionRun['result'];
}>;

/** The latest detection run: its start and the events it created (DET-55). */
type LastDetectionRun = Readonly<{ startedAt: EpochMs; eventsCreated: number }>;

/** What the status line of each entry of the collection and detection hub states (IHM-71). */
export type HubStatus = Readonly<{
  zone: string;
  /** Null while no source is active: withdrawn and deactivated sources are not read, so detection cannot work (IHM-56). */
  sources: SourceCounts | null;
  lastCollectionRun: LastCollectionRun | null;
  queue: Pick<QueueSummary, 'eligible' | 'failed'>;
  notRelevantCount: number;
  lastDetectionRun: LastDetectionRun | null;
}>;

/**
 * The active sources and how many of them are down or silent; withdrawn and deactivated
 * ones are not read, so not counted (COL-40). Null when no source is active, the empty
 * state of IHM-56.
 */
function countSources(overviews: readonly SourceOverview[]): SourceCounts | null {
  const active = overviews.filter(({ source }) => source.activationStatus === 'active');
  if (active.length === 0) {
    return null;
  }
  const withHealth = (health: SourceOverview['indicators']['health']) =>
    active.filter(({ indicators }) => indicators.health === health).length;
  return { active: active.length, down: withHealth('down'), silent: withHealth('silent') };
}

/** The order of the latest run first: the later start, and the higher run identifier at one instant. */
function latestFirst(left: CollectionRun, right: CollectionRun): number {
  return right.startedAt === left.startedAt
    ? right.taskRunId - left.taskRunId
    : right.startedAt - left.startedAt;
}

/**
 * The latest collection run: the one that started last, the highest run identifier on a
 * tie, since `runs` of `@/lib/collection` gives none (IHM-71, COL-48).
 */
async function lastCollectionRun(db: Database): Promise<LastCollectionRun | null> {
  const runs = await collectionRuns(db);
  const [latest] = runs.toSorted(latestFirst);
  return latest === undefined ? null : { startedAt: latest.startedAt, result: latest.result };
}

/**
 * The latest detection run, the first entry of the detection journal whatever its task:
 * a run that resumes after an interruption adds to the entry of the first run of its
 * chain, which keeps that run's start (IHM-71, DET-55).
 */
async function lastDetectionRun(db: Database): Promise<LastDetectionRun | null> {
  const [latest] = await detectionRuns(db);
  return latest === undefined
    ? null
    : { startedAt: latest.startedAt, eventsCreated: latest.counters.eventsCreated };
}

/** The eligible and failed items of the classification queue, read through the chain of the language model (DET-11, TRV-46). */
async function queueOf(db: Database): Promise<QueueSummary> {
  return queueSummary(db, await classificationChain(db));
}

/**
 * The articles that the not-relevant screen lists: those whose `not_relevant_reasons` is
 * not empty, whatever their processing status, as `notRelevant` of `@/lib/detection`
 * counts them (DET-24, CL-DET-01, IHM-71).
 */
async function countNotRelevant(db: Database): Promise<number> {
  return await db.$count(articles, sql`cardinality(${articles.notRelevantReasons}) > 0`);
}

/**
 * The status of the six entries of the collection and detection hub, read at the request
 * (IHM-71): the sources and their health, the latest collection run and its result, the
 * eligible and failed items of the classification queue, the kept not-relevant articles
 * and the latest detection run, with the zone that shows their instants.
 */
export async function hubStatus(db: Database): Promise<HubStatus> {
  const [zone, overviews, lastCollection, queue, notRelevantCount, lastDetection] =
    await Promise.all([
      getParam(db, 'display.timeZone'),
      sources(db),
      lastCollectionRun(db),
      queueOf(db),
      countNotRelevant(db),
      lastDetectionRun(db),
    ]);
  return {
    zone,
    sources: countSources(overviews),
    lastCollectionRun: lastCollection,
    queue: { eligible: queue.eligible, failed: queue.failed },
    notRelevantCount,
    lastDetectionRun: lastDetection,
  };
}
