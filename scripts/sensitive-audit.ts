/**
 * The audit of what the application stores (DSN-14, DSN-15, DSN-18), run by the unit suite
 * alone: every column of the tables that the eight core files of the data model describe has
 * a sensitive-data class there, and none is meant for a forbidden kind of data. It reads the
 * data model and the catalog of a migrated database, so that a later column without a class
 * fails by itself. The tables of the five Lot 2 files have an audit of their own.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { asc, eq, sql } from 'drizzle-orm';
import { pgSchema, text } from 'drizzle-orm/pg-core';

import type { Database } from '@/lib/db';

/** A column of the database, with the SQL name of its type. */
export type SchemaColumn = Readonly<{ table: string; column: string; type: string }>;

/** A column as the data model describes it, with its classes. */
type ModelColumn = Readonly<{ table: string; column: string; classes: readonly string[] }>;

/** The texts of the data model that the audit reads. */
type ModelTexts = Readonly<{ readme: string; core: string; lot2: string }>;

/** What the data model says of the tables. */
export type DataModel = Readonly<{
  /** The classes that a core table may use. */
  classes: ReadonlySet<string>;
  columns: readonly ModelColumn[];
  /** The tables that have a section in a Lot 2 file. */
  lot2Tables: ReadonlySet<string>;
  /** Every name written as code, whichever file writes it. */
  names: ReadonlySet<string>;
}>;

type Section = Readonly<{ tables: readonly string[]; text: string }>;
type Meaning = Readonly<{ meaning: string; words: ReadonlySet<string> }>;

const MODEL = path.join(import.meta.dirname, '../docs/engineering/domain-model');
export const CORE_FILES = `players event-types events-and-cases games-and-statistics
  backtest-and-import sensitivity-and-profiles operations sensitive-data`.split(/\s+/u);
export const LOT2_FILES = `collection detection alert-sheets tracking-and-validation
  notifications`.split(/\s+/u);

const catalog = pgSchema('information_schema').table('columns', {
  tableSchema: text('table_schema').notNull(),
  tableName: text('table_name').notNull(),
  columnName: text('column_name').notNull(),
  udtName: text('udt_name').notNull(),
});

const SECTION_START = /^(?=#{2,4} )/mu;
const CODE_NAME = /`([a-z][a-z0-9_]*)`/gu;
const CELL_BORDER = /(?<!\\)\|/u;
// The cells of the row of a column, and the place of its classes among them.
const COLUMN_CELLS = 7;
const CLASS_CELL = 5;
const SHARED_COLUMNS = /every\s+column\s+of\s+`(\w+)`\s+from\s+`(\w+)`\s+to\s+`(\w+)`/u;
export const LOT2_CLASSES: ReadonlySet<string> = new Set(['EX', 'OW']);
const BINARY = /^bytea(?:\[\])?$/u;
const BINARY_CLASSES: ReadonlySet<string> = new Set(['WL', 'SE']);
const BIRTHDAY_CLASS = 'BD';
// The day and the month of birth, whole numbers, and who gave them (CL-DSN-21).
const BIRTHDAY_COLUMNS: ReadonlyMap<string, string> = new Map([
  ['followed_players.birthday_month', 'smallint'],
  ['followed_players.birthday_day', 'smallint'],
  ['followed_players.birthday_origin', 'text'],
]);
// The statistics of a line, and nothing that says why a player missed a game (DSN-15).
const BOX_SCORES = 'box_scores';
const BOX_SCORE_COLUMNS: readonly string[] =
  `id player_id game_id stats_source source_player_ref status team_id minutes seconds
  has_rounded_minutes points field_goals_made field_goals_attempted three_pointers_made
  free_throws_made free_throws_attempted offensive_rebounds defensive_rebounds assists steals
  blocks turnovers personal_fouls ejected failed_checks fetched_at`.split(/\s+/u);

function meaning(requirement: string, name: string, words: string): Meaning {
  return { meaning: `${name} (${requirement})`, words: new Set(words.split(/\s+/u)) };
}

// The kinds of data that no column may be meant for, by the words, in the singular, that
// would name one: the bullets of DSN-18 in their order, then what DSN-14 adds.
const FORBIDDEN: readonly Meaning[] = [
  meaning('DSN-18', 'the body of an article', 'body excerpt html paragraph'),
  meaning(
    'DSN-18',
    'media',
    `image photo photograph picture portrait thumbnail avatar video clip audio sound recording
    media file attachment`,
  ),
  meaning(
    'DSN-18',
    'a private person',
    `relative parent mother father child children kid son daughter sibling brother sister wife
    husband spouse partner fiancee girlfriend boyfriend family friend spectator fan complainant
    victim deceased age`,
  ),
  meaning('DSN-18', 'an insult or its words', 'insult slur quote quotation'),
  meaning(
    'DSN-18',
    'an origin, a belief or a love life',
    `ethnicity ethnic race racial skin nationality citizenship religion religious faith belief
    opinion politics political sex sexual sexuality orientation gender relationship marriage
    marital divorce romance`,
  ),
  meaning(
    'DSN-15',
    'health',
    `health injury injured ill illness sick sickness disease diagnosis diagnoses treatment
    therapy medication medical surgery symptom mental concussion absence dnp death`,
  ),
  meaning(
    'DSN-18',
    'a legal fact',
    `legal judicial court lawsuit trial crime criminal offense accusation accused charge
    allegation arrest conviction plaintiff defendant police`,
  ),
  meaning(
    'DSN-18',
    'an address or a private trip',
    `address home house residence street city postcode location hometown travel trip destination
    latitude longitude`,
  ),
  meaning('DSN-18', 'feelings or intentions', 'feeling emotion mood sentiment intention motive'),
  meaning('DSN-18', 'a content that is not public', 'private confidential leak leaked'),
  meaning(
    'DSN-14',
    'money',
    'money salary wage income earning contract finance financial debt wealth',
  ),
  meaning('DSN-14', 'a birth', 'birth birthday birthdate birthyear born dob'),
];

// The endings of a plural, each with that of its singular. A plural that follows none of them,
// such as children or diagnoses, is a word of the list.
const PLURALS = Object.entries({ s: '', es: '', ies: 'y', ves: 'fe' });

/** The columns whose name holds a word of the list without its meaning, each with the reason. */
const EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ['games.home_team_id', 'the team that plays at home'],
  ['games.home_score', 'the points of the team that plays at home'],
  ['games.home_series_wins_before', 'the earlier wins of the team that plays at home'],
  ['games.home_lines_published', 'whether the lines of the team that plays at home are out'],
  ['team_seasons.location', 'the city or state in the name of a team'],
  ['stats_source_mappings.player_file_team_id', 'a team read in a file of the source'],
  ['stats_source_mappings.player_file_read_at', 'when a file of the source was read'],
  ['task_runs.parent_run_id', 'the run that started this one'],
  ['events.injury_return', 'the indicator that DSN-15 allows: yes, no or unknown'],
  ['events.injury_return_origin', 'who gave that indicator'],
]);

const namesIn = (written: string): readonly string[] =>
  [...written.matchAll(CODE_NAME)].flatMap(([, name]) => name ?? []);

/** The sections of `document`, each with the names that its heading writes as code. */
function sectionsOf(document: string): readonly Section[] {
  return document
    .split(SECTION_START)
    .filter((written) => written.startsWith('##'))
    .map((written) => ({
      tables: namesIn(written.slice(0, written.indexOf('\n'))),
      text: written,
    }));
}

/** The cells of a Markdown table row, split on the pipes that are not escaped. */
const cellsOf = (line: string): readonly string[] =>
  line
    .split(CELL_BORDER)
    .slice(1, -1)
    .map((cell) => cell.trim());

/** The rows of the table of `written` whose first column has the title `title`, its two title lines left out. */
function tableRows(written: string, title: string): readonly (readonly string[])[] {
  const lines = written.split('\n');
  const start = lines.findIndex((line) => cellsOf(line)[0] === title);
  const rows = start === -1 ? [] : lines.slice(start + 2);
  const end = rows.findIndex((line) => !line.startsWith('|'));
  return rows.slice(0, end === -1 ? rows.length : end).map((line) => cellsOf(line));
}

/**
 * The columns that a section describes, of the first table that its heading names. A row that
 * lacks a cell has no class, since the place of its classes is then unknown.
 */
function columnsOf({ tables, text: written }: Section): readonly ModelColumn[] {
  const [table = 'no table'] = tables;
  return tableRows(written, 'column').map((cells) => ({
    table,
    column: cells[0]?.replaceAll('`', '') ?? '',
    classes: ((cells.length === COLUMN_CELLS ? cells[CLASS_CELL] : undefined) ?? '')
      .split(' ')
      .filter((one) => one !== ''),
  }));
}

/** The columns that a section says its table shares with another, with the classes they have there. */
function sharedColumns(
  { tables, text: written }: Section,
  described: readonly ModelColumn[],
): readonly ModelColumn[] {
  const [table = 'no table'] = tables;
  const [, from, first, last] = SHARED_COLUMNS.exec(written) ?? [];
  const columns = described.filter((one) => one.table === from);
  const start = columns.findIndex(({ column }) => column === first);
  const end = columns.findIndex(({ column }) => column === last);
  return start === -1 ? [] : columns.slice(start, end + 1).map((one) => ({ ...one, table }));
}

/** Reads the data model: the classes of section 3 of its README, and the tables of its files. */
export function parseModel({ readme, core, lot2 }: ModelTexts): DataModel {
  const sections = sectionsOf(core);
  const described = sections.flatMap((section) => columnsOf(section));
  return {
    classes: new Set(
      tableRows(readme, 'class').flatMap(([name = '']) => (LOT2_CLASSES.has(name) ? [] : name)),
    ),
    columns: [...described, ...sections.flatMap((section) => sharedColumns(section, described))],
    lot2Tables: new Set(sectionsOf(lot2).flatMap(({ tables }) => tables)),
    names: new Set(namesIn(core + lot2)),
  };
}

/** The texts of files of the data model, one after the other. */
export const read = (names: readonly string[]): string =>
  names.map((name) => readFileSync(path.join(MODEL, `${name}.md`), 'utf8')).join('\n');

/** Reads the data model of the repository. */
export function readModel(): DataModel {
  return parseModel({ readme: read(['README']), core: read(CORE_FILES), lot2: read(LOT2_FILES) });
}

/** Every column of the tables of the application, as the migrations built them. */
export async function readColumns(db: Database): Promise<readonly SchemaColumn[]> {
  return db
    .select({
      table: catalog.tableName,
      column: catalog.columnName,
      type: sql<string>`${catalog.udtName}::regtype::text`,
    })
    .from(catalog)
    .where(eq(catalog.tableSchema, 'public'))
    .orderBy(asc(catalog.tableName), asc(catalog.columnName));
}

const nameOf = ({ table, column }: Readonly<{ table: string; column: string }>): string =>
  `${table}.${column}`;

/** Why a table of the database is not audited although no Lot 2 file describes it, if so. */
function tableFinding(model: DataModel, table: string): readonly string[] {
  const fault = model.names.has(table)
    ? 'the data model names this table without a column table'
    : 'no file of the data model names this table';
  return model.lot2Tables.has(table) ? [] : [`${table}: ${fault}`];
}

/** The classes that a column of the model has and no core table may use, or its lack of any. */
function classFindings(model: DataModel, column: ModelColumn): readonly string[] {
  return column.classes.length === 0
    ? [`${nameOf(column)}: no class`]
    : column.classes
        .filter((one) => !model.classes.has(one))
        .map((one) => `${nameOf(column)}: ${one} is not a class of the core tables`);
}

/**
 * Compares the columns of the database with the data model, both ways (DSN-18): a table that
 * no file describes, a column without a class or with an unknown one, a row of the model
 * without its column, and a binary column that is no hash of the ledger or of a credential.
 */
export function auditClasses(
  model: DataModel,
  columns: readonly SchemaColumn[],
): readonly string[] {
  const described = new Map(model.columns.map((column) => [nameOf(column), column]));
  const tables = new Set(model.columns.map(({ table }) => table));
  const stored = new Set(columns.map((column) => nameOf(column)));
  const undescribed = new Set(columns.flatMap(({ table }) => (tables.has(table) ? [] : table)));
  return [
    ...[...undescribed].flatMap((table) => tableFinding(model, table)),
    ...columns
      .filter((column) => tables.has(column.table) && !described.has(nameOf(column)))
      .map((column) => `${nameOf(column)}: the data model does not describe this column`),
    ...model.columns
      .filter((column) => !stored.has(nameOf(column)))
      .map((column) => `${nameOf(column)}: the database has no such column`),
    ...model.columns.flatMap((column) => classFindings(model, column)),
    ...columns
      .filter(({ type }) => BINARY.test(type))
      .filter(
        (column) =>
          described.get(nameOf(column))?.classes.every((one) => !BINARY_CLASSES.has(one)) === true,
      )
      .map((column) => `${nameOf(column)}: a binary column that is no hash of class WL or SE`),
  ];
}

/** `word` and each singular of which it could be the plural: injuries gives injury, wives wife. */
const singularsOf = (word: string): readonly string[] => [
  word,
  ...PLURALS.filter(([plural]) => word.endsWith(plural)).map(
    ([plural, singular]) => word.slice(0, -plural.length) + singular,
  ),
];

/** The forbidden meanings of a snake_case name, by its whole words, singular or plural. */
function meaningsOf(name: string): readonly string[] {
  const words = name.split('_').flatMap((word) => singularsOf(word));
  return FORBIDDEN.filter((one) => words.some((word) => one.words.has(word))).map(
    (one) => one.meaning,
  );
}

/**
 * Refuses a column, or a table, whose name is meant for a kind of data that the application
 * never stores (DSN-14, DSN-15, DSN-18), except the columns of the birthday and those of
 * `exceptions`, each of which must name a column that would be refused.
 */
export function auditMeanings(
  columns: readonly SchemaColumn[],
  exceptions: ReadonlyMap<string, string> = EXCEPTIONS,
): readonly string[] {
  const isAllowed = (name: string) => exceptions.has(name) || BIRTHDAY_COLUMNS.has(name);
  const refused = columns.filter(({ column }) => meaningsOf(column).length > 0);
  const refusedNames = new Set(refused.map((column) => nameOf(column)));
  return [
    ...[...new Set(columns.map(({ table }) => table))].flatMap((table) =>
      meaningsOf(table).map((one) => `${table}: a table meant for ${one}`),
    ),
    ...refused
      .filter((column) => !isAllowed(nameOf(column)))
      .flatMap((column) =>
        meaningsOf(column.column).map((one) => `${nameOf(column)}: a column meant for ${one}`),
      ),
    ...[...exceptions.keys()]
      .filter((name) => !refusedNames.has(name))
      .map((name) => `${name}: an exception for no refused column`),
  ];
}

/**
 * Holds the class of the birthday to its three columns, none of a type that could hold a
 * year or a date (DSN-14, CL-DSN-21).
 */
export function auditBirthday(
  model: DataModel,
  columns: readonly SchemaColumn[],
): readonly string[] {
  const classed = new Set(
    model.columns
      .filter(({ classes }) => classes.includes(BIRTHDAY_CLASS))
      .map((column) => nameOf(column)),
  );
  const types = new Map(columns.map((column) => [nameOf(column), column.type]));
  return [
    ...[...classed]
      .filter((name) => !BIRTHDAY_COLUMNS.has(name))
      .map((name) => `${name}: a birthday outside its three columns`),
    ...[...BIRTHDAY_COLUMNS]
      .filter(([name, type]) => !classed.has(name) || types.get(name) !== type)
      .map(([name, type]) => `${name}: not a ${type} of class ${BIRTHDAY_CLASS}`),
  ];
}

/** Holds `box_scores` to its columns of today, none of which gives a reason for an absence (DSN-15). */
export function auditBoxScores(columns: readonly SchemaColumn[]): readonly string[] {
  const stored = columns.filter(({ table }) => table === BOX_SCORES).map(({ column }) => column);
  return [
    ...stored.filter((column) => !BOX_SCORE_COLUMNS.includes(column)),
    ...BOX_SCORE_COLUMNS.filter((column) => !stored.includes(column)),
  ].map((column) => `${BOX_SCORES}.${column}: not the columns that the audit knows`);
}

/** Audits the columns of every table that the core files describe, whatever its lot. */
export function auditColumns(
  model: DataModel,
  columns: readonly SchemaColumn[],
): readonly string[] {
  const tables = new Set(model.columns.map(({ table }) => table));
  const audited = columns.filter(({ table }) => tables.has(table));
  return [
    ...auditClasses(model, columns),
    ...auditMeanings(audited),
    ...auditBirthday(model, audited),
    ...auditBoxScores(audited),
  ];
}
