import { eq } from 'drizzle-orm';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  games,
} from '@/lib/db';
import { now } from '@/lib/time';

import { firstRow } from '../rows';
import { MEDIA_STORM } from './taxonomy';

import type { Database } from '@/lib/db';
import type { InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';

/** A row of an alert table, as the database holds it. */
type AlertRow<T extends Table> = InferSelectModel<T>;

/** What an alert factory takes besides its parents: the columns to write otherwise. */
export type AlertFactoryOptions<T extends Table> = Readonly<{
  overrides?: Partial<InferInsertModel<T>>;
}>;

// A frozen profile of an invented player: seven valid cases, all historical, one
// excluded, a mean gap of 0.42 in a range from 0.1 to 0.74, a possible increase of medium
// confidence, above the default case threshold of five (SEN-19 to SEN-27).
const MEAN_GAP = 0.42;
const RANGE_LOW = 0.1;
const RANGE_HIGH = 0.74;
const VALID_CASES = 7;
const CASE_THRESHOLD = 5;
const FROZEN_PROFILE = {
  kind: 'profile',
  meanGap: MEAN_GAP,
  rangeLow: RANGE_LOW,
  rangeHigh: RANGE_HIGH,
  validCount: VALID_CASES,
  historicalCount: VALID_CASES,
  trackedCount: 0,
  excludedCount: 1,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
  fragile: false,
  validCaseThreshold: CASE_THRESHOLD,
} as const;
// A detection confidence above the default threshold of 70 (DET-24).
const ISSUED_CONFIDENCE = 85;
// The values a closed sheet last showed of a measured case: a final gap of 0.5 above a
// final baseline of 12.4 with a deviation of 3.1, which confirmed the forecast (SUI-22).
const SHOWN_GAP = 0.5;
const SHOWN_BASELINE_MEAN = 12.4;
const SHOWN_BASELINE_DEVIATION = 3.1;
const SHOWN_OUTCOME = {
  shownGap: SHOWN_GAP,
  shownGapStatus: 'final',
  shownBaselineMean: SHOWN_BASELINE_MEAN,
  shownBaselineDeviation: SHOWN_BASELINE_DEVIATION,
  shownBaselineStatus: 'final',
  shownCategory: 'confirmed',
} as const;

/** The instant of the clock, as a column takes it. */
const nowDate = (): Date => new Date(now());

/** Writes an open sheet of the player, produced now (ALE-01, ALE-04); `overrides` replaces any column. */
export async function insertAlertSheet(
  db: Database,
  {
    playerId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheets> & Readonly<{ playerId: string }>,
): Promise<AlertRow<typeof alertSheets>> {
  const rows = await db
    .insert(alertSheets)
    .values({ playerId, producedAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the alert sheet written');
}

/**
 * Writes the initial section of the sheet, of the media storm, its profile frozen now
 * (ALE-05, ALE-19); `overrides` replaces any column, the kind and the type included.
 */
export async function insertSheetSection(
  db: Database,
  {
    alertSheetId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetSections> & Readonly<{ alertSheetId: number }>,
): Promise<AlertRow<typeof alertSheetSections>> {
  const rows = await db
    .insert(alertSheetSections)
    .values({
      alertSheetId,
      kind: 'initial',
      eventTypeId: MEDIA_STORM,
      addedAt: nowDate(),
      profileState: 'frozen',
      frozenAt: nowDate(),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the sheet section written');
}

/**
 * Writes a frozen profile computed now, that of a section or of an outcome, the profile
 * after its case (ALE-09, ALE-27): seven valid cases and a possible increase;
 * `overrides` replaces any column, the kind included.
 */
export async function insertSheetSnapshot(
  db: Database,
  {
    owner,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetSnapshots> &
    Readonly<{ owner: Readonly<{ sectionId: number }> | Readonly<{ outcomeId: number }> }>,
): Promise<AlertRow<typeof alertSheetSnapshots>> {
  const rows = await db
    .insert(alertSheetSnapshots)
    .values({
      ...('sectionId' in owner
        ? { alertSheetSectionId: owner.sectionId }
        : { alertSheetOutcomeId: owner.outcomeId }),
      ...FROZEN_PROFILE,
      computedAt: nowDate(),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the sheet snapshot written');
}

/**
 * Writes the event on the section, added now with its detection confidence as issued
 * (ALE-08); `overrides` replaces any column.
 */
export async function insertSheetEvent(
  db: Database,
  {
    sectionId,
    playerEventId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetEvents> &
    Readonly<{ sectionId: number; playerEventId: number }>,
): Promise<AlertRow<typeof alertSheetEvents>> {
  const rows = await db
    .insert(alertSheetEvents)
    .values({
      alertSheetSectionId: sectionId,
      playerEventId,
      addedAt: nowDate(),
      detectionConfidenceAtIssue: ISSUED_CONFIDENCE,
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the sheet event written');
}

/** The scheduled start, its to-be-determined flag and the visiting team of a game, as a home entry records them. */
async function homeEntryOf(db: Database, gameId: number) {
  const game = firstRow(
    await db
      .select({
        scheduledStartAt: games.scheduledStartAt,
        isStartTimeTbd: games.isStartTimeTbd,
        opponentTeamId: games.awayTeamId,
      })
      .from(games)
      .where(eq(games.id, gameId)),
    `the game ${String(gameId)}`,
  );
  return { state: 'current', gameId, ...game, isHome: true } as const;
}

/**
 * Writes the live expected-game entry of the sheet, recorded now (ALE-15, ALE-23): the
 * game `gameId`, played at home against its visiting team, at its scheduled start and with
 * the flag of its time still to be determined, both as the game holds them (CL-STA-14), or,
 * when `gameId` is null, an unknown game whose schedule is not published; `overrides`
 * replaces any column, a superseded state with its instant and reason included.
 */
export async function insertExpectedGame(
  db: Database,
  {
    alertSheetId,
    gameId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetExpectedGames> &
    Readonly<{ alertSheetId: number; gameId: number | null }>,
): Promise<AlertRow<typeof alertSheetExpectedGames>> {
  const entry =
    gameId === null
      ? ({ state: 'unknown', unknownReason: 'schedule_not_published' } as const)
      : await homeEntryOf(db, gameId);
  const rows = await db
    .insert(alertSheetExpectedGames)
    .values({ alertSheetId, ...entry, recordedAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the expected-game entry written');
}

/** Writes a small-sample caveat of the sheet, computed now (ALE-16); `overrides` replaces any column. */
export async function insertSheetCaveat(
  db: Database,
  {
    alertSheetId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetCaveats> & Readonly<{ alertSheetId: number }>,
): Promise<AlertRow<typeof alertSheetCaveats>> {
  const rows = await db
    .insert(alertSheetCaveats)
    .values({ alertSheetId, kind: 'small_sample', computedAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the sheet caveat written');
}

/**
 * Writes an entry of the sheet's update journal, an event added now (ALE-20);
 * `overrides` replaces any column, the kind and the event it names included.
 */
export async function insertSheetUpdate(
  db: Database,
  {
    alertSheetId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetUpdates> & Readonly<{ alertSheetId: number }>,
): Promise<AlertRow<typeof alertSheetUpdates>> {
  const rows = await db
    .insert(alertSheetUpdates)
    .values({ alertSheetId, occurredAt: nowDate(), kind: 'event_added', ...overrides })
    .returning();
  return firstRow(rows, 'the sheet update written');
}

/**
 * Writes the outcome of a sheet event's case, recorded now with the values it shows, a
 * confirmed final gap, and the journal entry that records it, which names the event and
 * never a case (ALE-27, CL-ALE-12); `overrides` replaces any column of the outcome.
 */
export async function insertSheetOutcome(
  db: Database,
  {
    sheetEventId,
    overrides = {},
  }: AlertFactoryOptions<typeof alertSheetOutcomes> & Readonly<{ sheetEventId: number }>,
): Promise<AlertRow<typeof alertSheetOutcomes>> {
  const sheetEvent = firstRow(
    await db
      .select({
        alertSheetId: alertSheetSections.alertSheetId,
        playerEventId: alertSheetEvents.playerEventId,
      })
      .from(alertSheetEvents)
      .innerJoin(
        alertSheetSections,
        eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId),
      )
      .where(eq(alertSheetEvents.id, sheetEventId)),
    `the sheet event ${String(sheetEventId)}`,
  );
  const outcome = firstRow(
    await db
      .insert(alertSheetOutcomes)
      .values({
        alertSheetEventId: sheetEventId,
        recordedAt: nowDate(),
        ...SHOWN_OUTCOME,
        ...overrides,
      })
      .returning(),
    'the sheet outcome written',
  );
  await insertSheetUpdate(db, {
    alertSheetId: sheetEvent.alertSheetId,
    overrides: {
      kind: 'outcome_recorded',
      occurredAt: outcome.recordedAt,
      playerEventId: sheetEvent.playerEventId,
    },
  });
  return outcome;
}
