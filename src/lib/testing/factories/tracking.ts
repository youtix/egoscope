import { and, eq, or, sql } from 'drizzle-orm';

import {
  caseCategoryChanges,
  cases,
  events,
  forecastVersions,
  games,
  regroupingExits,
  teamSourceRefs,
  trackedCaseDecisions,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import { now, toEpochMs } from '@/lib/time';

import { firstRow } from '../rows';
import { insertDetectedEvent } from './events';
import { BIRTHDAY, insertCalendarType, insertEventType, MEDIA_STORM } from './taxonomy';

import type { EventRow } from './events';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';

/** A row of a tracking table, as the database holds it. */
type TrackingRow<T extends Table> = InferSelectModel<T>;

/** What a tracking factory takes besides its parent: the columns to write otherwise. */
export type TrackingFactoryOptions<T extends Table> = Readonly<{
  overrides?: Partial<InferInsertModel<T>>;
}>;

/** A case written with its one event. */
export type CaseWithEvent = Readonly<{ case: TrackingRow<typeof cases>; event: EventRow }>;

/** What `insertAwaitingCaseWithEvent` takes: the player, the case's creation instant, the instant its event became public, and the case's columns to write otherwise. */
export type AwaitingCaseWithEventOptions = Readonly<{
  playerId: string;
  createdAt: EpochMs;
  publishedAt: EpochMs;
  overrides?: Partial<typeof cases.$inferInsert>;
}>;

/** What `insertCalendarCase` takes: the player, the game his birthday derives, and the case's creation instant. */
export type CalendarCaseOptions = Readonly<{
  playerId: string;
  derivedGameId: number;
  createdAt: EpochMs;
}>;

/** The parent tracked case of a forecast version, a category change, a result or a decision. */
type OfTrackedCase = Readonly<{ trackedCaseId: number }>;

// A case of origin tracked that waits for its game, not played yet (SUI-01, CL-SEN-05).
const AWAITING = {
  origin: 'tracked',
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
} as const;
// The calendar event of a birthday, under the first version of the type's sheet (TAX-20).
const OF_BIRTHDAY = {
  eventTypeId: BIRTHDAY,
  sheetEventTypeId: BIRTHDAY,
  sheetVersionNumber: 1,
  description: 'The player plays on his birthday.',
} as const;

/** The instant of the clock, as a column takes it. */
const nowDate = (): Date => new Date(now());

/**
 * Writes a media storm case of origin tracked, created now and awaiting its game, its
 * reference instant known and now, as a detected event's case starts (SUI-01, SUI-05);
 * `overrides` replaces any column, such as a measured game or another type.
 */
export async function insertAwaitingCase(
  db: Database,
  {
    playerId,
    overrides = {},
  }: TrackingFactoryOptions<typeof cases> & Readonly<{ playerId: string }>,
): Promise<TrackingRow<typeof cases>> {
  const at = nowDate();
  const rows = await db
    .insert(cases)
    .values({
      playerId,
      eventTypeId: MEDIA_STORM,
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      referenceInstantOrigin: 'known_instant',
      referenceInstantAt: at,
      createdAt: at,
      computedAt: at,
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the case written');
}

/**
 * Writes the tracked case of the case, which must be of origin tracked (SUI-01, SUI-05):
 * its forecast not chosen yet and no category, as while it awaits its game; `overrides`
 * replaces any column, such as the forecast columns of a freeze.
 */
export async function insertTrackedCase(
  db: Database,
  {
    caseId,
    overrides = {},
  }: TrackingFactoryOptions<typeof trackedCases> & Readonly<{ caseId: number }>,
): Promise<TrackingRow<typeof trackedCases>> {
  const rows = await db
    .insert(trackedCases)
    .values({ caseId, ...overrides })
    .returning();
  return firstRow(rows, 'the tracked case written');
}

/**
 * Writes a tracked case of a detected media storm (SUI-01, SUI-05): its case awaiting its
 * game as `insertAwaitingCase` writes it with `overrides`, then its detected event, recorded
 * at the case's creation and dated by the case's reference instant, then the tracked case.
 */
export async function insertDetectedTrackedCase(
  db: Database,
  {
    playerId,
    overrides = {},
  }: TrackingFactoryOptions<typeof cases> & Readonly<{ playerId: string }>,
): Promise<TrackingRow<typeof trackedCases>> {
  const row = await insertAwaitingCase(db, { playerId, overrides });
  await insertDetectedEvent(db, {
    playerId,
    overrides: {
      caseId: row.id,
      referenceAt: row.referenceInstantAt,
      createdAt: row.createdAt,
    },
  });
  return insertTrackedCase(db, { caseId: row.id });
}

/**
 * Writes a media-storm case of origin tracked of the player, created at `createdAt` and
 * awaiting its game, with the detected event that it holds, public at `publishedAt`, its
 * reference instant (SUI-01, SEN-01, TRV-76); the media storm is written first unless it
 * exists. The case is `insertAwaitingCase`'s, with its instants given; `overrides` replaces
 * any column of the case but its type, its origin included.
 */
export async function insertAwaitingCaseWithEvent(
  db: Database,
  { playerId, createdAt, publishedAt, overrides = {} }: AwaitingCaseWithEventOptions,
): Promise<CaseWithEvent> {
  await insertEventType(db, { id: MEDIA_STORM });
  const written = await insertAwaitingCase(db, {
    playerId,
    overrides: {
      createdAt: new Date(createdAt),
      referenceInstantAt: new Date(publishedAt),
      ...overrides,
      eventTypeId: MEDIA_STORM,
    },
  });
  const event = await insertDetectedEvent(db, {
    playerId,
    overrides: { caseId: written.id, referenceAt: new Date(publishedAt) },
  });
  return { case: written, event };
}

/**
 * Writes the player's upcoming birthday at the game `derivedGameId`: a case of origin
 * tracked, known in advance, created at `createdAt` and awaiting that game, with the
 * calendar event that the derivation gives, dated to the game's US day (CL-SUI-14, ADR
 * 0015, TRV-76); the birthday type is written first unless it exists.
 */
export async function insertCalendarCase(
  db: Database,
  { playerId, derivedGameId, createdAt }: CalendarCaseOptions,
): Promise<CaseWithEvent> {
  await insertCalendarType(db);
  const game = firstRow(
    await db.select({ day: games.gameDayOn }).from(games).where(eq(games.id, derivedGameId)),
    'the derived game',
  );
  const rows = await db
    .insert(cases)
    .values({
      ...AWAITING,
      playerId,
      eventTypeId: BIRTHDAY,
      createdAt: new Date(createdAt),
      referenceInstantOrigin: 'known_in_advance',
    })
    .returning();
  const written = firstRow(rows, 'the case written');
  const eventRows = await db
    .insert(events)
    .values({
      ...OF_BIRTHDAY,
      playerId,
      origin: 'calendar',
      referenceDateOn: game.day,
      derivedGameId,
      caseId: written.id,
    })
    .returning();
  return { case: written, event: firstRow(eventRows, 'the calendar event written') };
}

/**
 * The game that team 1 of the invented league plays on the US date `day`, with its scheduled
 * start and its mark "time TBD", once `insertLeagueSeason` has written its season (STA-31,
 * CL-SUI-13).
 */
export async function teamOneGameOn(
  db: Database,
  day: string,
): Promise<Readonly<{ gameId: number; scheduledStartAt: EpochMs; isStartTimeTbd: boolean }>> {
  const team = firstRow(
    await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1')),
    'team 1 of the league',
  );
  const ofTeam = or(eq(games.homeTeamId, team.id), eq(games.awayTeamId, team.id));
  const onDay = and(eq(games.gameDayOn, day), ofTeam);
  const game = firstRow(await db.select().from(games).where(onDay), `the game of team 1 on ${day}`);
  return {
    gameId: game.id,
    scheduledStartAt: toEpochMs(game.scheduledStartAt.getTime()),
    isStartTimeTbd: game.isStartTimeTbd,
  };
}

/**
 * Runs `read` in a transaction whose index scans are off, so that rows come in the order the
 * table stores them unless the read orders them: a test of an `ORDER BY` rewrites a row, which
 * stores it last, and an index in the order asked would otherwise hide a missing `ORDER BY`.
 */
export async function readInStorageOrder<T>(
  db: Database,
  read: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL enable_indexscan = off`);
    await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
    return read(tx);
  });
}

/**
 * Writes a forecast version of the tracked case, in force from now, with no forecast
 * (SUI-08, SUI-09); `overrides` replaces any column, such as a source and its fields.
 */
export async function insertForecastVersion(
  db: Database,
  {
    trackedCaseId,
    overrides = {},
  }: TrackingFactoryOptions<typeof forecastVersions> & OfTrackedCase,
): Promise<TrackingRow<typeof forecastVersions>> {
  const rows = await db
    .insert(forecastVersions)
    .values({ trackedCaseId, effectiveAt: nowDate(), source: 'none', ...overrides })
    .returning();
  return firstRow(rows, 'the forecast version written');
}

/**
 * Writes a change of the tracked case's category, now, to `no_forecast` with no gap
 * (SUI-21, SUI-22); `overrides` replaces any column.
 */
export async function insertCategoryChange(
  db: Database,
  {
    trackedCaseId,
    overrides = {},
  }: TrackingFactoryOptions<typeof caseCategoryChanges> & OfTrackedCase,
): Promise<TrackingRow<typeof caseCategoryChanges>> {
  const rows = await db
    .insert(caseCategoryChanges)
    .values({ trackedCaseId, changedAt: nowDate(), category: 'no_forecast', ...overrides })
    .returning();
  return firstRow(rows, 'the category change written');
}

/**
 * Writes a final result transmitted now about the tracked case, its content empty
 * (SUI-19); `overrides` replaces any column, such as the content of §5.1.
 */
export async function insertTrackedGameResult(
  db: Database,
  {
    trackedCaseId,
    overrides = {},
  }: TrackingFactoryOptions<typeof trackedGameResults> & OfTrackedCase,
): Promise<TrackingRow<typeof trackedGameResults>> {
  const rows = await db
    .insert(trackedGameResults)
    .values({ trackedCaseId, kind: 'final', transmittedAt: nowDate(), content: {}, ...overrides })
    .returning();
  return firstRow(rows, 'the tracked game result written');
}

/**
 * Writes a decision decided now on the tracked case: the case excluded, which takes it
 * out of the counts, about no event (SUI-17, CL-SUI-10); `overrides` replaces any column,
 * such as a measured-game change and the start of the game it replaced (CL-SUI-19).
 */
export async function insertTrackedDecision(
  db: Database,
  {
    trackedCaseId,
    overrides = {},
  }: TrackingFactoryOptions<typeof trackedCaseDecisions> & OfTrackedCase,
): Promise<TrackingRow<typeof trackedCaseDecisions>> {
  const rows = await db
    .insert(trackedCaseDecisions)
    .values({
      trackedCaseId,
      kind: 'case_excluded',
      effect: 'exit',
      decidedAt: nowDate(),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the tracked-case decision written');
}

/**
 * Writes the regrouping exit that a tracked case emptied after its game's start leaves,
 * tied to the event, its player and its type, with no forecast and no gap (SUI-17,
 * CL-SUI-16); `overrides` replaces any column.
 */
export async function insertRegroupingExit(
  db: Database,
  {
    playerEventId,
    playerId,
    eventTypeId,
    overrides = {},
  }: TrackingFactoryOptions<typeof regroupingExits> &
    Readonly<{ playerEventId: number; playerId: string; eventTypeId: string }>,
): Promise<TrackingRow<typeof regroupingExits>> {
  const rows = await db
    .insert(regroupingExits)
    .values({ playerEventId, playerId, eventTypeId, ...overrides })
    .returning();
  return firstRow(rows, 'the regrouping exit written');
}
