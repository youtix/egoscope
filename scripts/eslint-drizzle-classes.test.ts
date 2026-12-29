// Proves what the no-drizzle-instanceof rule of eslint-drizzle-classes.ts refuses,
// `instanceof` with a class of drizzle-orm however the class is named, and what it lets
// through. Deliberate violations are linted in the probe project of lint-probes.ts, with the
// full configuration.
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const { lint, remove } = createProbes();
const RULE = 'egoscope/no-drizzle-instanceof';
const PROBE = 'src/lib/probe/probe.ts';
const MESSAGE =
  'The production build holds more than one copy of drizzle-orm, and an object of one copy is no instance of the class of another: use `is(value, <class>)` of drizzle-orm. A `DrizzleQueryError` has no kind to compare, so read its `cause` instead (CLAUDE.md, "Database").';

/** A module that holds `code` from line 1. */
const file = (...code: readonly string[]): string => [...code, ''].join('\n');

/** What the rule reports on `code`, linted as `path`: the messages, with their lines. */
async function reports(
  code: string,
  path = PROBE,
): Promise<readonly Readonly<{ line: number; message: string }>[]> {
  const messages = await lint(path, code);
  return messages
    .filter((message) => message.ruleId === RULE)
    .map(({ line, message }) => ({ line, message }));
}

/** The one report of the rule at each of `lines`. */
const at = (...lines: readonly number[]): readonly Readonly<{ line: number; message: string }>[] =>
  lines.map((line) => ({ line, message: MESSAGE }));

// A refused use of a class imported by name, on line 3 of the module.
const NAMED_IMPORT = file(
  "import { TransactionRollbackError } from 'drizzle-orm';",
  '',
  'export const isRollback = (error: unknown): boolean => error instanceof TransactionRollbackError;',
);

describe(
  'no-drizzle-instanceof: a value of drizzle-orm is known by its kind, not by its class',
  { timeout: PROBE_TIMEOUT_MS },
  () => {
    afterAll(remove);

    it.each([
      ['a class imported by name', NAMED_IMPORT],
      [
        'a class imported under another name',
        file(
          "import { TransactionRollbackError as Rollback } from 'drizzle-orm';",
          '',
          'export const isRollback = (error: unknown): boolean => error instanceof Rollback;',
        ),
      ],
      [
        'a class read from a namespace',
        file(
          "import * as orm from 'drizzle-orm';",
          '',
          'export const isRollback = (error: unknown): boolean => error instanceof orm.TransactionRollbackError;',
        ),
      ],
      [
        'another class',
        file(
          "import { SQL } from 'drizzle-orm';",
          '',
          'export const isSql = (value: unknown): boolean => value instanceof SQL;',
        ),
      ],
      [
        'a class of a sub-path',
        file(
          "import { PgDialect } from 'drizzle-orm/pg-core';",
          '',
          'export const isDialect = (value: unknown): boolean => value instanceof PgDialect;',
        ),
      ],
      [
        'a class of a sub-path, read from a namespace',
        file(
          "import * as pg from 'drizzle-orm/pg-core';",
          '',
          'export const isDialect = (value: unknown): boolean => value instanceof pg.PgDialect;',
        ),
      ],
      [
        'a class of a dynamic import',
        file(
          "const orm = await import('drizzle-orm');",
          '',
          'export const isRollback = (error: unknown): boolean => error instanceof orm.TransactionRollbackError;',
        ),
      ],
      [
        'a constant that holds the class',
        file(
          "import { TransactionRollbackError } from 'drizzle-orm';",
          'const Rollback = TransactionRollbackError;',
          'export const isRollback = (error: unknown): boolean => error instanceof Rollback;',
        ),
      ],
      [
        'the negated form',
        file(
          "import { TransactionRollbackError } from 'drizzle-orm';",
          '',
          'export const isOther = (error: unknown): boolean => !(error instanceof TransactionRollbackError);',
        ),
      ],
    ])('refuses instanceof with %s', async (_, code) => {
      await expect(reports(code)).resolves.toStrictEqual(at(3));
    });

    it('reports each use of a file', async () => {
      const code = file(
        "import { SQL, TransactionRollbackError } from 'drizzle-orm';",
        '',
        'export const isRollback = (error: unknown): boolean => error instanceof TransactionRollbackError;',
        'export const isSql = (value: unknown): boolean => value instanceof SQL;',
      );

      await expect(reports(code)).resolves.toStrictEqual(at(3, 4));
    });

    it.each(['src/app/probe/helper.ts', 'scripts/probe.ts', 'e2e/fixtures.ts'])(
      'refuses it in %s',
      async (path) => {
        await expect(reports(NAMED_IMPORT, path)).resolves.toStrictEqual(at(3));
      },
    );

    it.each([
      [
        'is() of drizzle-orm',
        file(
          "import { is, TransactionRollbackError } from 'drizzle-orm';",
          '',
          'export const isRollback = (error: unknown): boolean => is(error, TransactionRollbackError);',
        ),
      ],
      [
        'instanceof with a class of the language',
        file(
          'export const isError = (error: unknown): boolean => error instanceof Error;',
          'export const isMap = (value: unknown): boolean => value instanceof Map;',
        ),
      ],
      [
        'instanceof with a class of another package',
        file(
          "import { PGlite } from '@electric-sql/pglite';",
          '',
          'export const isPglite = (client: unknown): boolean => client instanceof PGlite;',
        ),
      ],
      [
        'instanceof with a class of the file that has the name of one of drizzle-orm',
        file(
          'class TransactionRollbackError extends Error {}',
          '',
          'export const isRollback = (error: unknown): boolean => error instanceof TransactionRollbackError;',
        ),
      ],
      [
        'another comparison with a class of drizzle-orm',
        file(
          "import { TransactionRollbackError } from 'drizzle-orm';",
          '',
          'export const isTheClass = (value: unknown): boolean => value === TransactionRollbackError;',
        ),
      ],
    ])('lets through %s', async (_, code) => {
      await expect(reports(code)).resolves.toStrictEqual([]);
    });

    it.each(['src/lib/probe/probe.test.ts', 'src/app/probe/probe-view.test.tsx'])(
      'lets it through in the test %s',
      async (path) => {
        await expect(reports(NAMED_IMPORT, path)).resolves.toStrictEqual([]);
      },
    );
  },
);
