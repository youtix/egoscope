import { sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import {
  auditBirthday,
  auditBoxScores,
  auditClasses,
  auditColumns,
  auditMeanings,
  parseModel,
  readColumns,
  readModel,
} from './sensitive-audit';

import type { SchemaColumn } from './sensitive-audit';

const README = `| class | meaning |
| ----- | ------- |
| — | nothing personal |
| PI | a player |
| BD | his birthday |
| EV | an event |
| TX | a free text |
| SE | a credential |
| WL | the ledger |
| EX | Lot 2 |
| OW | Lot 2 |

| path | reads |
| ---- | ----- |
| XX   | no class |
`;
const CORE = `### 1.1 \`events\` and \`event_links\` — \`PlayerEvent\`

| column | type | null | default | constraint or reference | class | spec IDs |
| ------ | ---- | ---- | ------- | ----------------------- | ----- | -------- |
| \`id\` | integer | no | — | \`a \\| b\` | EV | — |
| \`note\` | text | no | — | — | EV TX | — |
| \`total\` | integer | no | — | — | — | — |

| from | to | trigger | guard | side effects | x | y |
| ---- | -- | ------- | ----- | ------------ | - | - |
| \`open\` | \`closed\` | — | — | — | ZZ | — |

### 1.2 \`trends\`

Every column of \`events\` from \`note\` to \`total\`, as every
column of \`events\` from \`note\` to \`total\`. Plus:

| column | type | null | default | constraint or reference | class | spec IDs |
| ------ | ---- | ---- | ------- | ----------------------- | ----- | -------- |
| \`id\` | integer | no | — | — | — | — |

\`holds\` has no column table.
`;
const MODEL = parseModel({ readme: README, core: CORE, lot2: '### 1.1 `articles` — an article' });

const column = (name: string, type = 'text'): SchemaColumn => {
  const [table = '', own = ''] = name.split('.', 2);
  return { table, column: own, type };
};
// The columns of the database that the model above describes.
const COLUMNS = ['events.id', 'events.note', 'events.total', 'trends.id', 'trends.note'].map(
  (name) => column(name),
);
const STORED = [...COLUMNS, column('trends.total'), column('articles.excerpt')];

/** The model above, with the class `written` for the note of an event. */
const modelWith = (written: string) =>
  parseModel({ readme: README, core: CORE.replace('EV TX', () => written), lot2: '' });

describe('the reader of the data model', () => {
  it('[DSN-18] reads two classes, escaped pipes, a heading of two tables and shared columns', () => {
    expect(MODEL.columns).toStrictEqual([
      { table: 'events', column: 'id', classes: ['EV'] },
      { table: 'events', column: 'note', classes: ['EV', 'TX'] },
      { table: 'events', column: 'total', classes: ['—'] },
      { table: 'trends', column: 'id', classes: ['—'] },
      { table: 'trends', column: 'note', classes: ['EV', 'TX'] },
      { table: 'trends', column: 'total', classes: ['—'] },
    ]);
    expect([...MODEL.classes]).toStrictEqual(['—', 'PI', 'BD', 'EV', 'TX', 'SE', 'WL']);
    expect(auditClasses(MODEL, STORED)).toStrictEqual([]);
  });
});

describe('the audit of the columns', () => {
  it('[DSN-18] fails on a column without a row, a row without its column and an empty class', () => {
    expect(auditClasses(MODEL, [...STORED, column('events.extra')])).toStrictEqual([
      'events.extra: the data model does not describe this column',
    ]);
    expect(auditClasses(MODEL, STORED.slice(1))).toStrictEqual([
      'events.id: the database has no such column',
    ]);
    expect(auditClasses(modelWith(''), COLUMNS)).toContain('events.note: no class');
  });

  it('[DSN-18] fails on a row that lacks its class cell, and reads no other cell for it', () => {
    const core = CORE.replace(' EV TX |', '');
    const model = parseModel({ readme: README, core, lot2: '' });
    expect(auditClasses(model, COLUMNS)).toContain('events.note: no class');
  });

  it.each(['XX', 'EX', 'OW', 'EV OW'])('[DSN-18] fails on the class %s of a core table', (one) => {
    expect(auditClasses(modelWith(one), COLUMNS)).toContain(
      `events.note: ${one.replace('EV ', '')} is not a class of the core tables`,
    );
  });

  it('[DSN-18] fails on a table that no file names, or that a file names without its columns', () => {
    expect(auditClasses(MODEL, [...STORED, column('ghosts.id'), column('holds.id')])).toStrictEqual(
      [
        'ghosts: no file of the data model names this table',
        'holds: the data model names this table without a column table',
      ],
    );
  });

  it.each([
    ['EV', 'bytea', ['events.note: a binary column that is no hash of class WL or SE']],
    ['TX', 'bytea[]', ['events.note: a binary column that is no hash of class WL or SE']],
    ['SE', 'bytea', []],
    ['WL', 'bytea', []],
  ])('[DSN-18] judges a binary column of class %s and type %s', (written, type, findings) => {
    const columns = STORED.filter(({ column: own }) => own !== 'note');
    const binary = [...columns, column('events.note', type), column('trends.note')];
    expect(auditClasses(modelWith(written), binary)).toStrictEqual([
      'articles: no file of the data model names this table',
      ...findings,
    ]);
  });

  it.each([
    ['article_body', 'the body of an article (DSN-18)'],
    ['photos', 'media (DSN-18)'],
    ['mother_name', 'a private person (DSN-18)'],
    ['number_of_children', 'a private person (DSN-18)'],
    ['insult', 'an insult or its words (DSN-18)'],
    ['religion', 'an origin, a belief or a love life (DSN-18)'],
    ['relationship_status', 'an origin, a belief or a love life (DSN-18)'],
    ['diagnosis', 'health (DSN-15)'],
    ['injury_nature', 'health (DSN-15)'],
    ['court_charges', 'a legal fact (DSN-18)'],
    ['home_address', 'an address or a private trip (DSN-18)'],
    ['mood', 'feelings or intentions (DSN-18)'],
    ['private_source', 'a content that is not public (DSN-18)'],
    ['salary', 'money (DSN-14)'],
    ['birth_year', 'a birth (DSN-14)'],
    ['known_injuries', 'health (DSN-15)'],
    ['illnesses', 'health (DSN-15)'],
    ['therapies', 'health (DSN-15)'],
    ['surgeries', 'health (DSN-15)'],
    ['injured_knee', 'health (DSN-15)'],
    ['sick_days', 'health (DSN-15)'],
    ['ill_since', 'health (DSN-15)'],
    ['sex', 'an origin, a belief or a love life (DSN-18)'],
    ['nationalities', 'an origin, a belief or a love life (DSN-18)'],
    ['addresses', 'an address or a private trip (DSN-18)'],
    ['cities', 'an address or a private trip (DSN-18)'],
    ['families', 'a private person (DSN-18)'],
    ['wives', 'a private person (DSN-18)'],
    ['article_bodies', 'the body of an article (DSN-18)'],
    ['salaries', 'money (DSN-14)'],
  ])('[DSN-18] [DSN-15] [DSN-14] refuses a column named %s', (own, meaning) => {
    expect(auditMeanings([column(`events.${own}`)], new Map())).toStrictEqual([
      `events.${own}: a column meant for ${meaning}`,
    ]);
  });

  it.each([
    ['player_relatives', 'a private person (DSN-18)'],
    ['player_families', 'a private person (DSN-18)'],
    ['player_injuries', 'health (DSN-15)'],
    ['player_addresses', 'an address or a private trip (DSN-18)'],
    ['player_salaries', 'money (DSN-14)'],
  ])('[DSN-18] [DSN-15] [DSN-14] refuses a table named %s', (table, meaning) => {
    expect(auditMeanings([column(`${table}.id`)], new Map())).toStrictEqual([
      `${table}: a table meant for ${meaning}`,
    ]);
  });

  it('[DSN-18] reads whole words only', () => {
    const columns = ['events.offensive', 'events.homely', 'events.verdict', 'events.series'];
    expect(
      auditMeanings(
        columns.map((name) => column(name)),
        new Map(),
      ),
    ).toStrictEqual([]);
  });

  it('[DSN-18] allows a named column only, and fails on an exception for no refused column', () => {
    const exceptions = new Map([
      ['games.home_score', 'the home team'],
      ['games.home_gone', 'dropped since'],
      ['games.points', 'never refused'],
    ]);
    const columns = ['games.home_score', 'games.points', 'players.home_score'];
    expect(
      auditMeanings(
        columns.map((name) => column(name)),
        exceptions,
      ),
    ).toStrictEqual([
      'players.home_score: a column meant for an address or a private trip (DSN-18)',
      'games.home_gone: an exception for no refused column',
      'games.points: an exception for no refused column',
    ]);
  });
});

const definition = z.object({ definition: z.string() });
const definitions = z.object({ rows: z.array(definition) });

/** The real data model, and the columns of a migrated database. */
async function real() {
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  return { db, model: readModel(), columns: await readColumns(db) };
}

describe('the audit of the real tables', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-18] [DSN-15] [DSN-14] finds nothing in the tables that the core files describe', async () => {
    const { model, columns } = await real();
    expect(auditColumns(model, columns)).toStrictEqual([]);
    // Both lots, those that had no column table of their own included.
    const tables = new Set(model.columns.map(({ table }) => table));
    expect([...tables]).toStrictEqual(
      expect.arrayContaining(['type_occurrences', 'quota_holds', 'player_directory_teams']),
    );
    expect(columns.filter(({ table }) => tables.has(table))).toHaveLength(model.columns.length);
  });

  it('[DSN-18] [DSN-15] [DSN-14] fails on the real tables with one forged column of each kind', async () => {
    const { model, columns } = await real();
    const forged = ['events.photo', 'box_scores.dnp_reason', 'followed_players.birthday_year'];
    const added = forged.map((name) => column(name));
    expect(auditColumns(model, [...columns, ...added])).toStrictEqual([
      ...forged.map((name) => `${name}: the data model does not describe this column`),
      'events.photo: a column meant for media (DSN-18)',
      'box_scores.dnp_reason: a column meant for health (DSN-15)',
      'followed_players.birthday_year: a column meant for a birth (DSN-14)',
      'box_scores.dnp_reason: not the columns that the audit knows',
    ]);
  });

  it('[DSN-15] stores the return from injury as yes, no or unknown, and box scores as they are', async () => {
    const { db, columns } = await real();
    const read = await db.execute(
      sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'events_injury_return_check'`,
    );
    expect(definitions.parse(read).rows).toStrictEqual([
      {
        definition:
          "CHECK ((injury_return = ANY (ARRAY['yes'::text, 'no'::text, 'unknown'::text])))",
      },
    ]);
    expect(auditBoxScores([...columns, column('box_scores.reason')])).toStrictEqual([
      'box_scores.reason: not the columns that the audit knows',
    ]);
    expect(auditBoxScores(columns.filter((one) => one.column !== 'ejected'))).toStrictEqual([
      'box_scores.ejected: not the columns that the audit knows',
    ]);
  });

  it('[DSN-14] [CL-DSN-21] holds the birthday to a day and a month, in three columns', async () => {
    const { model, columns } = await real();
    const year = { table: 'followed_players', column: 'year', classes: ['BD'] };
    expect(auditBirthday({ ...model, columns: [...model.columns, year] }, columns)).toStrictEqual([
      'followed_players.year: a birthday outside its three columns',
    ]);
    const dated = columns.map((one) =>
      one.column === 'birthday_day' ? { ...one, type: 'date' } : one,
    );
    expect(auditBirthday(model, dated)).toStrictEqual([
      'followed_players.birthday_day: not a smallint of class BD',
    ]);
    const unclassed = model.columns.filter((one) => one.column !== 'birthday_month');
    expect(auditBirthday({ ...model, columns: unclassed }, columns)).toStrictEqual([
      'followed_players.birthday_month: not a smallint of class BD',
    ]);
  });
});
