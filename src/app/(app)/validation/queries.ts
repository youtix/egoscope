import 'server-only';

import { lateSheets } from '@/lib/alerts';
import { eventTypes, followedPlayers, getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { listProfiles } from '@/lib/sensitivity';
import { validationTable } from '@/lib/tracking';

import { validationQueryOf } from './schema';

import type { RowDisplayParams } from './case-set-figures';
import type { ValidationQuery } from './schema';
import type { AlertSheetLine } from '@/lib/alerts';
import type { Database } from '@/lib/db';
import type { AddressParams } from '@/lib/screen-parts';
import type { ProfileLine } from '@/lib/sensitivity';
import type { OverallSubrowKind, ValidationRow } from '@/lib/stats-engine';
import type { ValidationTable, ValidationTableFilters } from '@/lib/tracking';

/** A player or a type of the table: its identifier and its name. */
export type NamedItem = Readonly<{ id: string; name: string }>;

/** What a row is the row of, with its names; a pair says whether its profile is stored, without which no page shows it. */
export type RowSubject =
  | Readonly<{ scope: 'overall' }>
  | Readonly<{ scope: 'overall_subrow'; subrowKind: OverallSubrowKind }>
  | Readonly<{ scope: 'type'; type: NamedItem }>
  | Readonly<{ scope: 'player'; player: NamedItem }>
  | Readonly<{
      scope: 'player_type_pair';
      player: NamedItem;
      type: NamedItem;
      hasProfile: boolean;
    }>;

/** A row of the table as the screen shows it: the engine's row, what it is the row of, and the numbers of its late sheets, the most recently produced first. */
export type ScreenRow = Readonly<{
  row: ValidationRow;
  subject: RowSubject;
  lateSheetNumbers: readonly number[];
}>;

/** What the validation screen shows: the header of the table, the filter applied, its rows and the total, the options of the filter, and the parameters it is written with. */
export type ValidationScreen = Readonly<{
  /** The filter applied, the address's without a player or a type that has no row of its own. */
  query: ValidationQuery;
  /** The rows that the filter keeps, in the order of the table. */
  rows: readonly ScreenRow[];
  /** The number of rows of the full table, whatever the filter. */
  total: number;
  /** Every player that has a row of his own, in the order of the table. */
  players: readonly NamedItem[];
  /** Every type that has a row of its own, in the order of the table. */
  types: readonly NamedItem[];
  withdrawnEventCount: number;
  lastCalculationChange: ValidationTable['lastCalculationChange'];
  display: RowDisplayParams;
  zone: string;
}>;

/** What the rows are completed with: the names, the stored profiles and the late sheets. */
type RowSources = Readonly<{
  players: readonly NamedItem[];
  types: readonly NamedItem[];
  profiles: readonly ProfileLine[];
  sheets: readonly AlertSheetLine[];
}>;

/** The item of `items` whose identifier is `id`, undefined when there is none. */
const itemOf = (items: readonly NamedItem[], id: string): NamedItem | undefined =>
  items.find((item) => item.id === id);

/** What `row` is the row of, or null when its player or its type was added or erased between the read of the table and that of the names. */
function subjectOf(row: ValidationRow, sources: RowSources): RowSubject | null {
  switch (row.scope) {
    case 'overall': {
      return { scope: row.scope };
    }
    case 'overall_subrow': {
      return { scope: row.scope, subrowKind: row.subrowKind };
    }
    case 'type': {
      const type = itemOf(sources.types, row.eventTypeId);
      return type === undefined ? null : { scope: row.scope, type };
    }
    case 'player': {
      const player = itemOf(sources.players, row.playerId);
      return player === undefined ? null : { scope: row.scope, player };
    }
    case 'player_type_pair': {
      const player = itemOf(sources.players, row.playerId);
      const type = itemOf(sources.types, row.eventTypeId);
      const hasProfile = sources.profiles.some(
        (line) => line.playerId === row.playerId && line.eventTypeId === row.eventTypeId,
      );
      return player === undefined || type === undefined
        ? null
        : { scope: row.scope, player, type, hasProfile };
    }
  }
}

/**
 * Whether `row` lists the late sheet (IHM-35): the overall row lists every one and its
 * sub-rows none, a player's row his, a type's row those that hold the type, and a pair's row
 * those of the player that hold the type.
 */
function isListedIn(row: ValidationRow, sheet: AlertSheetLine): boolean {
  const isOfPlayer = !('playerId' in row) || sheet.player.id === row.playerId;
  const isOfType =
    !('eventTypeId' in row) || sheet.eventTypes.some((type) => type.id === row.eventTypeId);
  return row.scope !== 'overall_subrow' && isOfPlayer && isOfType;
}

/** The rows of `table` with their names and late sheets, in its order. */
function screenRows(table: ValidationTable, sources: RowSources): readonly ScreenRow[] {
  return table.rows.flatMap((row) => {
    const subject = subjectOf(row, sources);
    const sheets = sources.sheets.filter((sheet) => isListedIn(row, sheet));
    return subject === null
      ? []
      : { row, subject, lateSheetNumbers: sheets.map((sheet) => sheet.number) };
  });
}

/** The filter of the table that `query` asks for. */
function filterOf({ playerId, eventTypeId }: ValidationQuery): ValidationTableFilters {
  return {
    ...(playerId !== null && { player: playerId }),
    ...(eventTypeId !== null && { type: eventTypeId }),
  };
}

/** The names, the stored profiles and the late sheets, each read whole in a number of statements that no row changes. */
async function rowSources(db: Database): Promise<RowSources> {
  const [players, types, stored, sheets] = await Promise.all([
    db.select({ id: followedPlayers.id, name: followedPlayers.displayName }).from(followedPlayers),
    db.select({ id: eventTypes.id, name: eventTypes.name }).from(eventTypes),
    listProfiles(db, {}),
    lateSheets(db),
  ]);
  return { players, types, profiles: stored.profiles, sheets };
}

/**
 * The validation table that `asked` filters (IHM-35, SUI-23 to SUI-28, DSN-29, IHM-51): the
 * rows of the read of `tracking`, each with its names, its late sheets and, for a pair,
 * whether its profile is stored; the options of the filters, the players and the types that
 * have a row of their own in the full table, so that the filter never hides a choice; the
 * filter applied, without a player or a type that no option names, which applies no filter;
 * and the number of rows of the full table. The table is read a second time only when a
 * filter applies.
 */
export async function readValidationScreen(
  db: Database,
  asked: ValidationQuery,
): Promise<ValidationScreen> {
  const [full, sources, zone, countsBelowCases, minTrackedCasesForAssessment] = await Promise.all([
    validationTable(db),
    rowSources(db),
    getParam(db, 'display.timeZone'),
    getParam(db, 'sensitivity.countsBelowCases'),
    getParam(db, 'tracking.minTrackedCasesForAssessment'),
  ]);
  const every = screenRows(full, sources);
  const subjects = every.map(({ subject }) => subject);
  const players = subjects.flatMap((subject) =>
    subject.scope === 'player' ? [subject.player] : [],
  );
  const types = subjects.flatMap((subject) => (subject.scope === 'type' ? [subject.type] : []));
  const query: ValidationQuery = {
    playerId: players.find(({ id }) => id === asked.playerId)?.id ?? null,
    eventTypeId: types.find(({ id }) => id === asked.eventTypeId)?.id ?? null,
  };
  const filter = filterOf(query);
  const isFiltered = Object.keys(filter).length > 0;
  return {
    query,
    rows: isFiltered ? screenRows(await validationTable(db, filter), sources) : every,
    total: every.length,
    players,
    types,
    withdrawnEventCount: full.withdrawnEventCount,
    lastCalculationChange: full.lastCalculationChange,
    display: { countsBelowCases, minTrackedCasesForAssessment },
    zone,
  };
}

/**
 * The validation screen of the address's parameters, for its page: `readValidationScreen` on
 * the database of the server. A server without a database is a deployment fault, which the
 * error screen shows.
 */
export async function validationScreen(params: AddressParams): Promise<ValidationScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the validation table: ${database.error.kind}.`);
  }
  return readValidationScreen(database.db, validationQueryOf(params));
}
