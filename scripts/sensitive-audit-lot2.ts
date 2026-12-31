/**
 * The audit of what the application stores for Lot 2 (DSN-09, DSN-14, DSN-15, DSN-18), run by
 * the unit suite alone: it holds the columns of the tables that the five Lot 2 files of the data
 * model describe to the rules of the audit of the core tables, with what Lot 2 alone may store:
 * the classes EX and OW, two digests and the excerpt of an article. A later column of those
 * tables without a class of theirs there fails by itself, as does any new column of `articles`.
 */
import { eq, sql } from 'drizzle-orm';
import { integer, pgSchema, text } from 'drizzle-orm/pg-core';

import {
  auditClasses,
  auditMeanings,
  CORE_FILES,
  LOT2_CLASSES,
  LOT2_FILES,
  parseModel,
  read,
} from './sensitive-audit';
import { auditTexts } from './sensitive-audit-texts';

import type { DataModel, SchemaColumn } from './sensitive-audit';
import type { Database } from '@/lib/db';

const constraints = pgSchema('pg_catalog').table('pg_constraint', {
  oid: integer('oid').notNull(),
  conname: text('conname').notNull(),
  contype: text('contype').notNull(),
});

// The classes that the tables of Lot 2 use. A birthday, a secret, the withdrawal ledger and a
// draft stay in the core tables, which the other audit holds.
const CLASSES: ReadonlySet<string> = new Set(['—', 'PR', 'PI', 'EV', 'TX', ...LOT2_CLASSES]);

// The title that the Lot 2 files give the first column of their tables; the reader knows the
// lower case of the core files.
const TITLE = /^\| Column /gmu;

/** The columns whose name holds a forbidden word without its meaning, each with the reason. */
const EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ['press_sources.health_status', 'the state of a feed, not of a person'],
  ['press_sources.health_status_changed_at', 'when the state of a feed changed'],
  ['articles.excerpt', 'the one text of an article that DSN-09 allows'],
  ['classification_facts.injury_return', 'the indicator that DSN-15 allows: yes, no or unknown'],
  ['alert_sheet_expected_games.is_home', 'whether the team plays at home'],
]);

// The one table of Lot 2 whose name holds a word of the list without its meaning: it links an
// article to an event and holds no file. The rules take no exception for a table.
const ATTACHMENTS = 'article_attachments: a table meant for media (DSN-18)';

const BINARY = /^bytea(?:\[\])?$/u;
// The binary columns of Lot 2, each a SHA-256 digest, with the class that the model gives it.
const DIGESTS: ReadonlyMap<string, string> = new Map([
  ['dedup_traces.link_sha256', 'PR'],
  ['telegram_link_codes.code_sha256', 'OW'],
]);
// What the rules of the core tables say of a digest of Lot 2, whose class they do not take.
const REFUSED_DIGESTS: ReadonlySet<string> = new Set(
  [...DIGESTS.keys()].map((name) => `${name}: a binary column that is no hash of class WL or SE`),
);

// The checks that hold a column to its length or to its closed values.
const CHECKS: ReadonlyMap<string, string> = new Map([
  ['dedup_traces_link_sha256_check', 'CHECK ((octet_length(link_sha256) = 32))'],
  ['telegram_link_codes_code_sha256_check', 'CHECK ((octet_length(code_sha256) = 32))'],
  [
    'articles_excerpt_check',
    'CHECK (((char_length(excerpt) >= 1) AND (char_length(excerpt) <= 1000)))',
  ],
  [
    'classification_facts_injury_return_check',
    "CHECK ((injury_return = ANY (ARRAY['yes'::text, 'no'::text, 'unknown'::text])))",
  ],
]);

// What may come from the text of an article, by class: its excerpt and its press references
// (DSN-09).
const ARTICLE_TEXTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['EX', ['articles.excerpt']],
  [
    'PR',
    `articles.title articles.title_key articles.outlet_name articles.link
    articles.retained_published_at article_sightings.feed_item_id dedup_traces.link_sha256`.split(
      /\s+/u,
    ),
  ],
]);
// All that an article keeps (DSN-09, COL-27, COL-36).
const ARTICLES = 'articles';
const ARTICLE_COLUMNS: readonly string[] =
  `id title title_key outlet_name link retained_published_at retained_published_at_precision
  first_collected_at language excerpt processing_status not_relevant_reasons
  retention_clock_started_at first_press_source_id first_task_run_id row_version`.split(/\s+/u);
// The free texts of Lot 2: those of a classification fact and of a Telegram message.
const TEXTS: readonly string[] =
  `classification_facts.description classification_facts.justification
  classification_facts.suggested_type_name classification_facts.suggested_type_definition
  notification_messages.text`.split(/\s+/u);

/** The data model as the five Lot 2 files describe it, the tables of the core files left out. */
export function readLot2Model(): DataModel {
  const model = parseModel({
    readme: '',
    core: read(LOT2_FILES).replaceAll(TITLE, '| column '),
    lot2: read(CORE_FILES),
  });
  return { ...model, classes: CLASSES };
}

/** The definition of every `CHECK` of a migrated database, by the name of its constraint. */
export async function readChecks(db: Database): Promise<ReadonlyMap<string, string>> {
  const rows = await db
    .select({
      name: constraints.conname,
      definition: sql<string>`pg_get_constraintdef(${constraints.oid})`,
    })
    .from(constraints)
    .where(eq(constraints.contype, 'c'));
  return new Map(rows.map(({ name, definition }) => [name, definition]));
}

const nameOf = ({ table, column }: Readonly<{ table: string; column: string }>): string =>
  `${table}.${column}`;

/** What stands on one side only of `found` and `listed`. */
const differences = (found: readonly string[], listed: readonly string[]): readonly string[] => [
  ...found.filter((one) => !listed.includes(one)),
  ...listed.filter((one) => !found.includes(one)),
];

/** The forbidden meanings of the names, the table of the attachments set aside. */
function auditNames(columns: readonly SchemaColumn[]): readonly string[] {
  const findings = auditMeanings(columns, EXCEPTIONS);
  return findings.includes(ATTACHMENTS)
    ? findings.filter((one) => one !== ATTACHMENTS)
    : [...findings, 'article_attachments: an exception for no refused table'];
}

/** Refuses every binary column that is not one of the two digests, whatever its class. */
function auditBinaries(model: DataModel, columns: readonly SchemaColumn[]): readonly string[] {
  const types = new Map(columns.map((column) => [nameOf(column), column.type]));
  const classes = new Map(model.columns.map((one) => [nameOf(one), one.classes.join(' ')]));
  return [
    ...columns
      .filter((column) => BINARY.test(column.type) && !DIGESTS.has(nameOf(column)))
      .map((column) => `${nameOf(column)}: a binary column that is no digest of Lot 2`),
    ...[...DIGESTS]
      .filter(([name, own]) => types.get(name) !== 'bytea' || classes.get(name) !== own)
      .map(([name, own]) => `${name}: not a bytea of class ${own}`),
  ];
}

/** Holds the article text to the columns that may carry it, and `articles` to what it keeps. */
function auditArticles(model: DataModel, columns: readonly SchemaColumn[]): readonly string[] {
  const stored = columns.filter(({ table }) => table === ARTICLES).map(({ column }) => column);
  return [
    ...[...ARTICLE_TEXTS].flatMap(([own, listed]) => {
      const classed = model.columns.filter(({ classes }) => classes.includes(own));
      return differences(
        classed.map((column) => nameOf(column)),
        listed,
      ).map((name) => `${name}: not the columns of class ${own} that the audit knows`);
    }),
    ...differences(stored, ARTICLE_COLUMNS).map(
      (column) => `${ARTICLES}.${column}: not the columns that the audit knows`,
    ),
  ];
}

/**
 * Audits the columns of every table that the Lot 2 files describe (DSN-18): each has a class
 * there, both ways; none is meant for a forbidden kind of data (DSN-14, DSN-15); the binary ones
 * are the two digests; an article keeps its reference and its excerpt alone (DSN-09); the free
 * texts are the listed ones; and `checks` holds the columns to their bounds.
 */
export function auditLot2(
  model: DataModel,
  columns: readonly SchemaColumn[],
  checks: ReadonlyMap<string, string>,
): readonly string[] {
  const tables = new Set(model.columns.map(({ table }) => table));
  const audited = columns.filter(({ table }) => tables.has(table));
  return [
    ...auditClasses(model, columns).filter((one) => !REFUSED_DIGESTS.has(one)),
    ...auditNames(audited),
    ...auditBinaries(model, audited),
    ...auditArticles(model, audited),
    ...auditTexts(model, TEXTS),
    ...[...CHECKS]
      .filter(([name, definition]) => checks.get(name) !== definition)
      .map(([name, definition]) => `${name}: not ${definition}`),
  ];
}
