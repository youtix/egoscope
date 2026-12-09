import { events, eventSources } from '@/lib/db';
import { now } from '@/lib/time';

import { firstRow } from '../rows';
import { MEDIA_STORM } from './taxonomy';

import type { Database } from '@/lib/db';

/** An event as the database holds it. */
export type EventRow = typeof events.$inferSelect;

/** What an event factory takes: the player, and the columns to write otherwise. */
export type EventFactoryOptions = Readonly<{
  playerId: string;
  overrides?: Partial<typeof events.$inferInsert>;
}>;

// The type and the first version of its sheet that an event is written under by default.
const OF_MEDIA_STORM = {
  eventTypeId: MEDIA_STORM,
  sheetEventTypeId: MEDIA_STORM,
  sheetVersionNumber: 1,
  description: 'Every outlet covered the player on the same day.',
} as const;

/** Writes one event and gives it as the database holds it. */
async function insertEvent(db: Database, values: typeof events.$inferInsert): Promise<EventRow> {
  return firstRow(await db.insert(events).values(values).returning(), 'the event written');
}

/**
 * Writes a historical media storm of the player that `originImportId`, the import of a
 * research result, recorded (TRV-76): dated to the day, 20 November 2024 by default,
 * with high research confidence and an established precedence. `overrides` replaces
 * any column; `originImportId` is required.
 */
export async function insertHistoricalEvent(
  db: Database,
  {
    playerId,
    originImportId,
    overrides = {},
  }: EventFactoryOptions & Readonly<{ originImportId: number }>,
): Promise<EventRow> {
  return insertEvent(db, {
    ...OF_MEDIA_STORM,
    playerId,
    origin: 'historical',
    referenceDateOn: '2024-11-20',
    referenceDatePrecision: 'approximate',
    researchConfidence: 'high',
    precedence: 'established',
    originImportId,
    ...overrides,
  });
}

/** A source of an event as the database holds it. */
export type EventSourceRow = typeof eventSources.$inferSelect;

/** What `insertEventSource` takes: the event that the source is cited for, and the columns to write otherwise. */
export type SourceFactoryOptions = Readonly<{
  playerEventId: number;
  overrides?: Partial<typeof eventSources.$inferInsert>;
}>;

// The press article that a source cites by default: a report of the media storm's day.
const WIDE_COVERAGE_URL = 'https://news.example.com/media-storm';
const WIDE_COVERAGE = {
  position: 1,
  url: WIDE_COVERAGE_URL,
  cleanedUrl: WIDE_COVERAGE_URL,
  outlet: 'Courtside Daily',
  title: 'A day of wide coverage',
  publicationDateOn: '2024-11-20',
} as const;

/**
 * Writes a source of the event `playerEventId` (TRV-76): the first, a press article
 * of Courtside Daily published on 20 November 2024, dated to the day, added now by no
 * import, its link never checked nor spot-checked. `overrides` replaces any column.
 */
export async function insertEventSource(
  db: Database,
  { playerEventId, overrides = {} }: SourceFactoryOptions,
): Promise<EventSourceRow> {
  const addedAt = new Date(now());
  return firstRow(
    await db
      .insert(eventSources)
      .values({ ...WIDE_COVERAGE, playerEventId, addedAt, ...overrides })
      .returning(),
    'the source written',
  );
}

/**
 * Writes a detected media storm of the player (TRV-76), dated now by its earliest
 * source and classified by the model; `overrides` replaces any column.
 */
export async function insertDetectedEvent(
  db: Database,
  { playerId, overrides = {} }: EventFactoryOptions,
): Promise<EventRow> {
  return insertEvent(db, {
    ...OF_MEDIA_STORM,
    playerId,
    origin: 'detected',
    referenceAt: new Date(now()),
    referenceDatePrecision: 'exact',
    detectedStatus: 'detected',
    referenceDateRule: 'earliest_source',
    classificationOrigin: 'model',
    ...overrides,
  });
}
