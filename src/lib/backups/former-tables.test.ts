import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { isOutsideArchive } from '@/lib/db';

import { schemaTables } from './archive';
import { FORMER_TABLES } from './former-tables';

import type { FormerTables } from './former-tables';

// The snapshots that drizzle-kit writes of the schema at each migration.
const META = path.join(process.cwd(), 'drizzle', 'meta');
const tableSchema = z.object({ name: z.string() });
const snapshotSchema = z.object({ tables: z.record(z.string(), tableSchema) });

/** The names of the tables of the snapshot `file` of drizzle/meta/. */
function tablesOfSnapshot(file: string): readonly string[] {
  const text = readFileSync(path.join(META, file), 'utf8');
  const snapshot = snapshotSchema.parse(JSON.parse(text));
  return Object.values(snapshot.tables).map((table) => table.name);
}

/** The names of the tables of every snapshot of drizzle/meta/, each once. */
function snapshotTables(): readonly string[] {
  const names = readdirSync(META)
    .filter((file) => file.endsWith('_snapshot.json'))
    .flatMap((file) => tablesOfSnapshot(file));
  return [...new Set(names)];
}

/**
 * What is wrong with how `names` are classified across the four lists, the build's archived
 * and outside tables and the two lists of `former`: a name in none, or in two.
 */
function classificationProblems(names: readonly string[], former: FormerTables): readonly string[] {
  const build = schemaTables();
  const lists: Readonly<Record<string, readonly string[]>> = {
    'archived by the build': build
      .filter((table) => !isOutsideArchive(table))
      .map((table) => getTableConfig(table).name),
    'outside the archive of the build': build
      .filter((table) => isOutsideArchive(table))
      .map((table) => getTableConfig(table).name),
    'formerly archived': former.archived,
    'formerly outside the archive': former.outside,
  };
  return names
    .map((name) => ({
      name,
      holders: Object.keys(lists).filter((list) => lists[list]?.includes(name) === true),
    }))
    .filter(({ holders }) => holders.length !== 1)
    .map(({ name, holders }) =>
      holders.length === 0
        ? `The table ${name} of drizzle/meta/ is no longer in the schema: classify its old name in src/lib/backups/former-tables.ts, as archived or outside the archive.`
        : `The table ${name} is in two lists: ${holders.join(', ')}.`,
    );
}

describe('the tables of earlier versions', () => {
  it('[TRV-55] [CL-TRV-19] classifies every table of every snapshot once, as the build or the former lists hold it', () => {
    const names = snapshotTables();

    expect(names).toContain('installation');
    expect(classificationProblems(names, FORMER_TABLES)).toStrictEqual([]);
  });

  it('[TRV-55] tells a migration author to classify a dropped table, and refuses a name in two lists', () => {
    const former = { archived: ['retired_scores', 'teams'], outside: ['retired_scores'] };

    expect(classificationProblems(['gone_table', 'retired_scores', 'teams'], former)).toStrictEqual(
      [
        'The table gone_table of drizzle/meta/ is no longer in the schema: classify its old name in src/lib/backups/former-tables.ts, as archived or outside the archive.',
        'The table retired_scores is in two lists: formerly archived, formerly outside the archive.',
        'The table teams is in two lists: archived by the build, formerly archived.',
      ],
    );
  });
});
