import { sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import { check } from '@/lib/imports';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readColumns, readModel } from './sensitive-audit';
import { auditTexts, WRITERS, writtenRows } from './sensitive-audit-texts';

import type { Writer } from './sensitive-audit-texts';
import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

const NOW = toEpochMs(Date.UTC(2026, 11, 1, 9));
const BOUND = 'events.maxDescriptionLength';
// The default bound of a free text (DSN-20), and a lower one that the owner chooses.
const DEFAULT_MAX = 200;
const LOWERED_MAX = 100;
const QUOTING = 'He said “never again” to the press.';
const QUOTATION_MARK: TextRuleBreach = { kind: 'quotation_mark', character: '“' };

const tooLong = (maxLength: number): TextRuleBreach => ({
  kind: 'too_long',
  length: maxLength + 1,
  maxLength,
});
const invalid = (kind: string) => (breach: TextRuleBreach) => ({ kind, breaches: [breach] });
const refusedText = (field: string) => (breach: TextRuleBreach) => ({
  ...invalid('text_refused')(breach),
  field,
});
const importRefusal = (breach: TextRuleBreach) => {
  const refusal =
    breach.kind === 'too_long'
      ? { reason: 'description_too_long', length: breach.length, maxLength: breach.maxLength }
      : { reason: 'description_quotation_mark', character: breach.character };
  return { kind: 'failed_checks', problems: [{ kind: 'refused', refusal }] };
};
type Refusal = (breach: TextRuleBreach) => unknown;
// How each writer refuses a text for one breach of the rules.
const REFUSALS: ReadonlyMap<string, Refusal> = new Map<string, Refusal>([
  [
    'createHistorical, the description',
    (breach) => ({ ...refusedText('description')(breach), eventIndex: 0 }),
  ],
  [
    'createHistorical, the unverified note',
    (breach) => ({ ...refusedText('unverified_note')(breach), eventIndex: 0 }),
  ],
  ['correctHistorical, the description', importRefusal],
  [
    'correctHistorical, the unverified note',
    (breach) => ({ kind: 'invalid_fields', fields: { unverifiedNote: [breach] } }),
  ],
  ['deleteHistorical', invalid('invalid_detail')],
  ['excludeCase', invalid('invalid_comment')],
  ['withdrawType', (breach) => ({ kind: 'invalid_reason', problem: [breach] })],
  ['reject', invalid('invalid_comment')],
  ['cancel', invalid('invalid_reason')],
  ['modify', (breach) => ({ kind: 'invalid_fields', fields: { reason: [breach] } })],
]);

const row = z.object({ content: z.string() });
const contents = z.object({ rows: z.array(row) });

/** Every row of every table of the application, as text, in the order of the texts. */
async function everyRow(db: Database): Promise<readonly string[]> {
  const columns = await readColumns(db);
  const tables = [...new Set(columns.map(({ table }) => table))];
  const reads = tables.map(
    (table) =>
      sql`select ${table}::text || row_to_json(t)::text as content from ${sql.identifier(table)} t`,
  );
  const every = sql.join(reads, sql` union all `);
  const read = await db.execute(sql`select content from (${every}) rows order by content`);
  return contents.parse(read).rows.map(({ content }) => content);
}

/** Those of `columns`, written `table.column`, that hold `text` in one row. */
async function holding(db: Database, columns: readonly string[], text: string) {
  const held: string[] = [];
  for (const name of columns) {
    const [table = '', column = ''] = name.split('.', 2);
    const holds = sql`${sql.identifier(column)} = ${text}`;
    if ((await db.$count(sql`${sql.identifier(table)}`, holds)) === 1) {
      held.push(name);
    }
  }
  return held;
}

/** A migrated database, at a clock of its own. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  return db;
}

const ignored = (detail: number) => ({ kind: 'limitation_ignored', detail });

describe('the free texts', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-10] lists every column that the data model classes as a free text, and no other', () => {
    const model = readModel();
    expect(auditTexts(model)).toStrictEqual([]);
    const note = { table: 'games', column: 'note', classes: ['PI', 'TX'] };
    expect(auditTexts({ ...model, columns: [...model.columns, note] })).toStrictEqual([
      'games.note: a free text without a writer or a reason',
    ]);
    const columns = model.columns.filter(({ column }) => column !== 'withdrawal_reason');
    expect(auditTexts({ ...model, columns })).toStrictEqual([
      'event_types.withdrawal_reason: no free text of the data model',
    ]);
  });

  it.each(WRITERS.map((writer): [string, Writer] => [writer.name, writer]))(
    '[DSN-10] [DSN-20] [DSN-21] %s refuses a text over the bound in force and a quotation mark, writing nothing',
    async (name, { columns, write }) => {
      const db = await database();
      const rows = await writtenRows(db);
      const attempt = async (text: string) => db.transaction(async (tx) => write(tx, rows, text));
      const refusal = REFUSALS.get(name);
      const accepted = 'x'.repeat(LOWERED_MAX + 1);

      const before = await everyRow(db);
      const refused = [await attempt('x'.repeat(DEFAULT_MAX + 1)), await attempt(QUOTING)];
      expect([refused, await everyRow(db)]).toStrictEqual([
        [
          { ok: false, error: refusal?.(tooLong(DEFAULT_MAX)) },
          { ok: false, error: refusal?.(QUOTATION_MARK) },
        ],
        before,
      ]);

      await setOwnerParam(db, BOUND, LOWERED_MAX);
      const lowered = await everyRow(db);
      expect(await attempt(accepted)).toStrictEqual({
        ok: false,
        error: refusal?.(tooLong(LOWERED_MAX)),
      });
      expect(await everyRow(db)).toStrictEqual(lowered);

      // The same text passes under the default, and lands in the columns of the list.
      await setOwnerParam(db, BOUND, DEFAULT_MAX);
      expect(await attempt(accepted)).toMatchObject({ ok: true });
      expect(await holding(db, columns, accepted)).toStrictEqual(columns);
    },
  );

  it('[DSN-10] [IMP-15] the check of a result leaves out a limitation that breaks the rules, with its warning', async () => {
    const db = await database();
    await insertEventType(db);
    const { id: playerId, displayName } = await insertPlayer(db);
    const { id: requestId, reference } = await insertRequest(db, { playerId });
    const period = { start: '2020-10-01', end: '2021-06-30' };
    const long = 'x'.repeat(LOWERED_MAX + 1);
    const text = JSON.stringify(
      Object.fromEntries([
        ['format', 'egoscope-backtest'],
        ['format_version', '1.0'],
        ['request_reference', reference],
        ['player', { id: playerId, name: displayName }],
        ['covered_types', [MEDIA_STORM]],
        ['covered_period', period],
        ['events', []],
        ['unverified_leads', []],
        ['limitations', ['One archive was closed.', 'x'.repeat(DEFAULT_MAX + 1), QUOTING, long]],
      ]),
    );
    const limitations = async () => {
      const decisions = {
        mode: undefined,
        splitChoices: [],
        answers: [],
        declined: [],
        verdicts: [],
      };
      const checked = await check(db, { requestId, text, decisions });
      return checked.ok ? checked.value.leadsAndLimitations : checked.error;
    };

    expect(await limitations()).toStrictEqual({
      leadCounts: {},
      limitations: ['One archive was closed.', long],
      warnings: [ignored(2), ignored(3)],
    });
    await setOwnerParam(db, BOUND, LOWERED_MAX);
    expect(await limitations()).toStrictEqual({
      leadCounts: {},
      limitations: ['One archive was closed.'],
      warnings: [ignored(2), ignored(3), ignored(4)],
    });
  });
});
