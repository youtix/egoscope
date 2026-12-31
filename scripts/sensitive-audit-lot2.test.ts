import { sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import { readColumns, readModel } from './sensitive-audit';
import { auditLot2, readChecks, readLot2Model } from './sensitive-audit-lot2';

import type { DataModel, SchemaColumn } from './sensitive-audit';

/** The real data model, and the columns and checks of a migrated database. */
async function real() {
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  const [columns, checks] = await Promise.all([readColumns(db), readChecks(db)]);
  return { db, model: readLot2Model(), columns, checks };
}

const nameOf = ({ table, column }: Readonly<{ table: string; column: string }>) =>
  `${table}.${column}`;

const forged = (name: string, type = 'text'): SchemaColumn => {
  const [table = '', column = ''] = name.split('.', 2);
  return { table, column, type };
};

/** The model with the classes `written` for the column `name`. */
const classed = (model: DataModel, name: string, ...written: string[]): DataModel => ({
  ...model,
  columns: model.columns.map((one) => (nameOf(one) === name ? { ...one, classes: written } : one)),
});

/** The model with a row for each of `names`, of the class `written`. */
const described = (model: DataModel, written: string, ...names: string[]): DataModel => ({
  ...model,
  columns: [...model.columns, ...names.map((name) => ({ ...forged(name), classes: [written] }))],
});

const without = (columns: readonly SchemaColumn[], name: string) =>
  columns.filter((one) => nameOf(one) !== name);

const unknownArticleColumn = (column: string) =>
  `articles.${column}: not the columns that the audit knows`;

const unknownClass = (name: string, written: string) =>
  `${name}: ${written} is not a class of the core tables`;

// A binary column that the schema does not hold, and what the two audits say of it.
const BINARY_NAME = 'article_parts.link_bytes';
const NO_HASH = `${BINARY_NAME}: a binary column that is no hash of class WL or SE`;
const NO_DIGEST = `${BINARY_NAME}: a binary column that is no digest of Lot 2`;

const column = z.object({ nullable: z.string() });
const nullability = z.object({ rows: z.array(column) });

describe('the audit of the Lot 2 tables', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-18] [DSN-15] [DSN-14] [DSN-09] finds nothing in the tables of the five files', async () => {
    const { model, columns, checks } = await real();
    expect(auditLot2(model, columns, checks)).toStrictEqual([]);
    const tables = new Set(model.columns.map(({ table }) => table));
    expect([...tables]).toStrictEqual(
      expect.arrayContaining([
        'articles',
        'classification_facts',
        'alert_sheets',
        'tracked_cases',
        'telegram_links',
      ]),
    );
    // The core tables are the other audit's, and no table is left to neither.
    expect(tables).not.toContain('events');
    const core = new Set(readModel().columns.map(({ table }) => table));
    expect(columns.filter(({ table }) => !tables.has(table) && !core.has(table))).toStrictEqual([]);
    expect(columns.filter(({ table }) => tables.has(table))).toHaveLength(model.columns.length);
  });

  it('[DSN-18] fails on a column without a class or with an unknown one', async () => {
    const { model, columns, checks } = await real();
    const unclassed = classed(model, 'alert_sheets.id');
    const unknown = classed(unclassed, 'tracked_cases.id', 'XX');
    expect(auditLot2(unknown, columns, checks)).toStrictEqual([
      'alert_sheets.id: no class',
      'tracked_cases.id: XX is not a class of the core tables',
    ]);
  });

  it('[DSN-18] fails on a column, a row or a table that the other side lacks', async () => {
    const { model, columns, checks } = await real();
    const added = [...columns, forged('article_parts.note'), forged('ghosts.id')];
    expect(auditLot2(model, without(added, 'telegram_links.chat_id'), checks)).toStrictEqual([
      'ghosts: no file of the data model names this table',
      'article_parts.note: the data model does not describe this column',
      'telegram_links.chat_id: the database has no such column',
    ]);
    const rows = model.columns.filter(({ table }) => table !== 'exposure_counts');
    expect(auditLot2({ ...model, columns: rows }, columns, checks)).toStrictEqual([
      'exposure_counts: the data model names this table without a column table',
    ]);
  });

  it('[DSN-18] fails on a column meant for media, a private person, an address, a health detail or a legal fact', async () => {
    const { model, columns, checks } = await real();
    const names = [
      'articles.thumbnail',
      'tracked_cases.spouse_name',
      'telegram_links.home_address',
      'classification_facts.diagnosis',
      'alert_sheet_events.lawsuit',
    ];
    const added = [...columns, ...names.map((name) => forged(name))];
    expect(auditLot2(described(model, '—', ...names), added, checks)).toStrictEqual([
      'articles.thumbnail: a column meant for media (DSN-18)',
      'tracked_cases.spouse_name: a column meant for a private person (DSN-18)',
      'telegram_links.home_address: a column meant for an address or a private trip (DSN-18)',
      'classification_facts.diagnosis: a column meant for health (DSN-15)',
      'alert_sheet_events.lawsuit: a column meant for a legal fact (DSN-18)',
      unknownArticleColumn('thumbnail'),
    ]);
  });

  it('[DSN-18] fails on an exception or a set-aside table that refuses nothing any more', async () => {
    const { model, columns, checks } = await real();
    const gone = columns.filter(
      (one) => one.table !== 'article_attachments' && nameOf(one) !== 'press_sources.health_status',
    );
    const rows = model.columns.filter(
      (one) => one.table !== 'article_attachments' && nameOf(one) !== 'press_sources.health_status',
    );
    expect(auditLot2({ ...model, columns: rows }, gone, checks)).toStrictEqual([
      'press_sources.health_status: an exception for no refused column',
      'article_attachments: an exception for no refused table',
    ]);
  });

  it('[DSN-18] [DSN-14] [DSN-15] sets aside the table of the attachments alone', async () => {
    const { model, columns, checks } = await real();
    // The last one: a column of the set-aside table is judged like any other.
    const names = [
      'player_relatives.id',
      'player_injuries.id',
      'event_photos.id',
      'article_attachments.photo',
    ];
    const added = [...columns, ...names.map((name) => forged(name, 'integer'))];
    expect(auditLot2(described(model, '—', ...names), added, checks)).toStrictEqual([
      'player_relatives: a table meant for a private person (DSN-18)',
      'player_injuries: a table meant for health (DSN-15)',
      'event_photos: a table meant for media (DSN-18)',
      'article_attachments.photo: a column meant for media (DSN-18)',
    ]);
  });

  it.each(['BD', 'SE', 'WL', 'DR'])(
    '[DSN-18] fails on a column of class %s, which no table of Lot 2 uses',
    async (written) => {
      const { model, columns, checks } = await real();
      const added = [...columns, forged('article_parts.note')];
      expect(
        auditLot2(described(model, written, 'article_parts.note'), added, checks),
      ).toStrictEqual([unknownClass('article_parts.note', written)]);
    },
  );

  it.each([
    ['—', [NO_HASH, NO_DIGEST]],
    ['EV', [NO_HASH, NO_DIGEST]],
    ['OW', [NO_HASH, NO_DIGEST]],
    [
      'PR',
      [NO_HASH, NO_DIGEST, `${BINARY_NAME}: not the columns of class PR that the audit knows`],
    ],
    ['WL', [unknownClass(BINARY_NAME, 'WL'), NO_DIGEST]],
    ['SE', [unknownClass(BINARY_NAME, 'SE'), NO_DIGEST]],
  ])(
    '[DSN-18] fails on a binary column of class %s that is no digest',
    async (written, findings) => {
      const { model, columns, checks } = await real();
      const added = [...columns, forged(BINARY_NAME, 'bytea')];
      const rows = described(model, written, BINARY_NAME);
      expect(auditLot2(rows, added, checks)).toStrictEqual(findings);
    },
  );

  it('[DSN-18] holds the two digests to their type and class', async () => {
    const { model, columns, checks } = await real();
    const retyped = columns.map((one) =>
      nameOf(one) === 'telegram_link_codes.code_sha256' ? { ...one, type: 'bytea[]' } : one,
    );
    expect(auditLot2(model, retyped, checks)).toStrictEqual([
      'telegram_link_codes.code_sha256: not a bytea of class OW',
    ]);
    const reclassed = classed(model, 'dedup_traces.link_sha256', 'PR', 'EV');
    expect(auditLot2(reclassed, columns, checks)).toStrictEqual([
      'dedup_traces.link_sha256: not a bytea of class PR',
    ]);
  });

  it.each([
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
  ])('[DSN-18] [DSN-15] [DSN-09] fails without the check %s', async (name, definition) => {
    const { model, columns, checks } = await real();
    const dropped = new Map([...checks].filter(([one]) => one !== name));
    expect(auditLot2(model, columns, dropped)).toStrictEqual([`${name}: not ${definition}`]);
    const loosened = new Map([...checks, [name, 'CHECK (true)']]);
    expect(auditLot2(model, columns, loosened)).toStrictEqual([`${name}: not ${definition}`]);
  });

  it('[DSN-09] keeps the excerpt in a column of its own that can be emptied', async () => {
    const { db } = await real();
    const found = await db.execute(
      sql`select is_nullable as nullable from information_schema.columns where table_name = 'articles' and column_name = 'excerpt'`,
    );
    expect(nullability.parse(found).rows).toStrictEqual([{ nullable: 'YES' }]);
  });

  it('[DSN-09] fails when an article keeps another column or loses one', async () => {
    const { model, columns, checks } = await real();
    const added = [...columns, forged('articles.summary')];
    expect(auditLot2(described(model, '—', 'articles.summary'), added, checks)).toStrictEqual([
      unknownArticleColumn('summary'),
    ]);
    const rows = model.columns.filter((one) => nameOf(one) !== 'articles.language');
    const dropped = without(columns, 'articles.language');
    expect(auditLot2({ ...model, columns: rows }, dropped, checks)).toStrictEqual([
      unknownArticleColumn('language'),
    ]);
  });

  it.each(['EX', 'PR'])(
    '[DSN-09] fails on a new column of class %s, and on a listed one that loses it',
    async (written) => {
      const { model, columns, checks } = await real();
      const added = [...columns, forged('article_parts.lead')];
      const rows = described(model, written, 'article_parts.lead');
      const listed = written === 'EX' ? 'articles.excerpt' : 'articles.title';
      expect(auditLot2(classed(rows, listed, '—'), added, checks)).toStrictEqual(
        ['article_parts.lead', listed].map(
          (name) => `${name}: not the columns of class ${written} that the audit knows`,
        ),
      );
    },
  );

  it('[DSN-14] [DSN-15] holds the free texts of Lot 2 to the listed ones, classed TX', async () => {
    const { model, columns, checks } = await real();
    const added = [...columns, forged('article_parts.comment')];
    const rows = described(model, 'TX', 'article_parts.comment');
    const unclassed = classed(rows, 'notification_messages.text', 'EV');
    expect(auditLot2(unclassed, added, checks)).toStrictEqual([
      'article_parts.comment: a free text without a writer or a reason',
      'notification_messages.text: no free text of the data model',
    ]);
  });
});
