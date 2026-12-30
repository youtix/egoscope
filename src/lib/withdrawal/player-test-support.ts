// What the tests of the erasure of a player share, and only they import (JOU-24,
// CL-JOU-06): the status changes that bring a player there, and what the whole database
// holds. The tables, their rows and their foreign keys come from the database's own
// catalog, never from a list written by hand, so that a table added later is read too. A
// lookup that finds nothing is a bug of the test that asked, which the assertion names.
import assert from 'node:assert/strict';

import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { events, journalEntries, sensitivityProfiles } from '@/lib/db';
import { get } from '@/lib/players';

import type { Database, Transaction } from '@/lib/db';
import type { PlayerDetail, StatusChange } from '@/lib/players';
import type { Result } from '@/lib/result';

/** A row of any table: its table, its content as JSON text, and its values by column. */
type TableRow = Readonly<{
  table: string;
  text: string;
  values: Readonly<Record<string, unknown>>;
}>;

/** An operation of `@/lib/players` that changes the status of a player. */
type StatusOperation = (
  tx: Transaction,
  playerId: string,
  change: StatusChange,
) => Promise<Result<undefined, unknown>>;

const nameRow = z.object({ name: z.string() });
const nameRows = z.object({ rows: z.array(nameRow) });
const contentRow = z.object({ table: z.string(), text: z.string() });
const contentRows = z.object({ rows: z.array(contentRow) });
const valuesByColumn = z.record(z.string(), z.unknown());
const columnPair = z.tuple([z.string(), z.string()]);
const foreignKey = z.object({
  table: z.string(),
  target: z.string(),
  columns: z.array(columnPair),
});
const foreignKeys = z.object({ rows: z.array(foreignKey) });

/** A foreign key: its table, the table it refers to, and each column beside the one it names. */
type ForeignKey = Readonly<z.infer<typeof foreignKey>>;

const endOfJob = z.object({ cause: z.string(), profileCount: z.number() });

/** The players who have profiles, and the cause and the count of each ended recalculation. */
type Recalculations = Readonly<{
  profiles: readonly Readonly<{ playerId: string; computedAt: Date }>[];
  ended: readonly string[];
}>;

/** Every row of every table of the application. */
export async function contentOf(db: Database | Transaction): Promise<readonly TableRow[]> {
  const listed = await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const reads = nameRows
    .parse(listed)
    .rows.map(
      ({ name }) =>
        sql`select ${name}::text as "table", row_to_json(t)::text as text from ${sql.identifier(name)} t`,
    );
  const read = await db.execute(sql.join(reads, sql` union all `));
  return contentRows
    .parse(read)
    .rows.map((row) => ({ ...row, values: valuesByColumn.parse(JSON.parse(row.text)) }));
}

/** Every foreign key of the database. */
export async function foreignKeysOf(db: Database): Promise<readonly ForeignKey[]> {
  const read = await db.execute(sql`
    select con.conrelid::regclass::text as "table", con.confrelid::regclass::text as target,
      (select json_agg(json_build_array(own.attname, named.attname))
        from unnest(con.conkey, con.confkey) as pair(own, named)
        join pg_attribute own on own.attrelid = con.conrelid and own.attnum = pair.own
        join pg_attribute named on named.attrelid = con.confrelid and named.attnum = pair.named
      ) as columns
    from pg_constraint con where con.contype = 'f'`);
  return foreignKeys.parse(read).rows;
}

/** Whether `row` refers to `target` by `key`, every column of the key set. */
function doesReferBy(key: ForeignKey, row: TableRow, target: TableRow): boolean {
  return (
    key.table === row.table &&
    key.target === target.table &&
    key.columns.every(
      ([own, named]) => row.values[own] !== null && row.values[own] === target.values[named],
    )
  );
}

/** The rows of `content` that refer to one of `targets`. */
function rowsReferringTo(
  content: readonly TableRow[],
  keys: readonly ForeignKey[],
  targets: readonly TableRow[],
): readonly TableRow[] {
  return content.filter((row) => {
    const ofRow = keys.filter(({ table }) => table === row.table);
    return targets.some((target) => ofRow.some((key) => doesReferBy(key, row, target)));
  });
}

/**
 * The rows of `content` that hold one of `marks` anywhere, those that refer to one of
 * them, those that refer to these, and so on.
 */
export function rowsNaming(
  content: readonly TableRow[],
  keys: readonly ForeignKey[],
  marks: readonly string[],
): readonly TableRow[] {
  let reached = content.filter(({ text }) => marks.some((mark) => text.includes(mark)));
  const named = new Set(reached);
  while (reached.length > 0) {
    reached = rowsReferringTo(content, keys, reached).filter((row) => !named.has(row));
    for (const row of reached) {
      named.add(row);
    }
  }
  return [...named];
}

const byText = (a: string, b: string): number => a.localeCompare(b, 'en');

/** The tables of `rows`, each once, by name. */
export function tablesOf(rows: readonly TableRow[]): readonly string[] {
  return [...new Set(rows.map(({ table }) => table))].toSorted(byText);
}

/** A row as one line: its table, then its content. */
const lineOf = ({ table, text }: TableRow): string => `${table} ${text}`;

/** The rows as lines in a stable order, so that two contents compare whole. */
export function linesOf(rows: readonly TableRow[]): readonly string[] {
  return rows.map((row) => lineOf(row)).toSorted(byText);
}

/** The rows of `content` that `other` does not hold word for word. */
export function rowsBeyond(
  content: readonly TableRow[],
  other: readonly TableRow[],
): readonly TableRow[] {
  const lines = new Set(other.map((row) => lineOf(row)));
  return content.filter((row) => !lines.has(lineOf(row)));
}

/** The values of the rows of `table` among `rows`, in the order of their identifiers. */
export function valuesOf(rows: readonly TableRow[], table: string): readonly TableRow['values'][] {
  return rows
    .filter((row) => row.table === table)
    .map(({ values }) => values)
    .toSorted((a, b) => Number(a['id']) - Number(b['id']));
}

/** The player `playerId` as the screen shows them. */
export async function shown(db: Database | Transaction, playerId: string): Promise<PlayerDetail> {
  const player = await get(db, playerId);
  assert.ok(player, `the player ${playerId}`);
  return player;
}

/**
 * Changes the status of the player `playerId` by `operation`, the owner's one that the test
 * hands in, since no module of `src/lib` calls one itself (JOU-22, JOU-23). It runs in a
 * savepoint when `db` is a transaction, and gives what identifies the player's deletion.
 */
export async function changedBy(
  db: Database | Transaction,
  playerId: string,
  operation: StatusOperation,
): Promise<Readonly<{ playerId: string; expectedVersion: number }>> {
  const before = await shown(db, playerId);
  const change = { expectedVersion: before.rowVersion };
  const answer = await db.transaction(async (tx) => operation(tx, playerId, change));
  assert.ok(answer.ok, 'the change of the status of the player');
  const after = await shown(db, playerId);
  return { playerId, expectedVersion: after.rowVersion };
}

/** How many events of the player `playerId` are left. */
export async function eventsLeft(db: Database | Transaction, playerId: string): Promise<number> {
  const rows = await db.select({ id: events.id }).from(events).where(eq(events.playerId, playerId));
  return rows.length;
}

/**
 * What the recalculations left: each player who has profiles, with the instants of these, and
 * the cause of each ended job with the count of profiles that it journaled, as
 * `parameter_change: 3`, oldest first.
 */
export async function recalculationsIn(db: Database): Promise<Recalculations> {
  const profiles = await db
    .selectDistinct({
      playerId: sensitivityProfiles.playerId,
      computedAt: sensitivityProfiles.computedAt,
    })
    .from(sensitivityProfiles);
  const entries = await db
    .select({ params: journalEntries.messageParams })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'profiles_recalculated'))
    .orderBy(asc(journalEntries.id));
  const ended = entries.map(({ params }) => {
    const { cause, profileCount } = endOfJob.parse(params);
    return `${cause}: ${String(profileCount)}`;
  });
  return { profiles, ended };
}

/** Whether the transaction `tx` has ended: PGlite then refuses any statement, which Drizzle wraps. */
export async function hasEnded(tx: Transaction): Promise<boolean> {
  try {
    await tx.execute(sql`select 1`);
    return false;
  } catch (error) {
    assert.ok(error instanceof Error && error.cause instanceof Error, 'the refusal of PGlite');
    assert.equal(error.cause.message, 'Transaction is closed');
    return true;
  }
}
