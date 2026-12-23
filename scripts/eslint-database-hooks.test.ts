// Proves what the database-hook-timeout rule of eslint-database-hooks.ts refuses, a
// `beforeEach` or a `beforeAll` that builds a test database and has no timeout, and what
// it lets through. Deliberate violations are linted in the probe project of
// lint-probes.ts, with the full configuration.
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const { lint, remove } = createProbes();
const RULE = 'egoscope/database-hook-timeout';
const PROBE = 'src/lib/probe/probe.test.ts';
const VIEW_PROBE = 'src/app/probe/probe-view.test.tsx';
const MESSAGE =
  'This hook builds a test database without a timeout of its own, so Vitest stops it after ten seconds whatever the timeout of its suite: give it `DATABASE_TEST_TIMEOUT_MS` as its second argument (CLAUDE.md, "Database").';

const VITEST = "import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from 'vitest';";
const DB = "import { createTestDatabase, DATABASE_TEST_TIMEOUT_MS } from '@/lib/db';";

// The hook that builds a database, on lines 1 to 3 of what it returns.
const hook = (name: string, end = ''): readonly string[] => [
  `${name}(async () => {`,
  '  await createTestDatabase();',
  `}${end});`,
];

/** A test file that imports from Vitest and `@/lib/db`, then holds `code` from line 3. */
const file = (...code: readonly string[]): string => [VITEST, DB, ...code, ''].join('\n');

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

describe(
  'database-hook-timeout: a hook that builds a test database has a timeout of its own',
  { timeout: PROBE_TIMEOUT_MS },
  () => {
    afterAll(remove);

    it.each(['beforeEach', 'beforeAll'])(
      'refuses %s without one, inside a suite that has the timeout',
      async (name) => {
        const code = file(
          "describe('a suite', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {",
          ...hook(name),
          "  it('passes', () => {});",
          '});',
        );

        await expect(reports(code)).resolves.toStrictEqual(at(4));
      },
    );

    it('refuses it in a component test', async () => {
      const code = file(...hook('beforeEach'));

      await expect(reports(code, VIEW_PROBE)).resolves.toStrictEqual(at(3));
    });

    it.each([
      [
        'createTestDatabaseAt',
        "import { createTestDatabaseAt } from '@/lib/db';",
        '  await createTestDatabaseAt(0);',
      ],
      [
        'the builder under another name',
        "import { createTestDatabase as build } from '@/lib/db';",
        '  await build();',
      ],
      [
        'the builder of a namespace',
        "import * as database from '@/lib/db';",
        '  await database.createTestDatabase();',
      ],
      [
        'the builder of a dynamic import',
        '',
        "  const { createTestDatabase: build } = await import('@/lib/db');\n  await build();",
      ],
    ])('refuses a hook that calls %s', async (_form, imported, body) => {
      const code = [VITEST, imported, 'beforeEach(async () => {', body, '});', ''].join('\n');

      await expect(reports(code)).resolves.toStrictEqual(at(3));
    });

    it.each([
      [
        'beforeEach under another name',
        "import { beforeEach as prepare } from 'vitest';",
        'prepare',
      ],
      [
        'beforeEach of the vitest namespace',
        "import * as vitest from 'vitest';",
        'vitest.beforeEach',
      ],
    ])('refuses %s', async (_form, imported, name) => {
      const code = [imported, DB, ...hook(name), ''].join('\n');

      await expect(reports(code)).resolves.toStrictEqual(at(3));
    });

    it.each([
      [
        'a function declaration',
        'async function openWorld(): Promise<void> {\n  await createTestDatabase();\n}',
      ],
      [
        'an arrow function held in a constant',
        'const openWorld = async (): Promise<void> => {\n  await createTestDatabase();\n};',
      ],
      [
        'a chain of two functions',
        'const openBase = async (): Promise<void> => {\n  await createTestDatabase();\n};\nconst openWorld = async (): Promise<void> => openBase();',
      ],
    ])('refuses a hook that calls %s of the file', async (_form, helpers) => {
      const code = file(helpers, 'beforeEach(async () => {', '  await openWorld();', '});');
      const line = code.split('\n').indexOf('beforeEach(async () => {') + 1;

      await expect(reports(code)).resolves.toStrictEqual(at(line));
    });

    it('refuses a callback given by its name', async () => {
      const code = file(
        'async function openWorld(): Promise<void> {',
        '  await createTestDatabase();',
        '}',
        'beforeEach(openWorld);',
      );

      await expect(reports(code)).resolves.toStrictEqual(at(6));
    });

    it.each([
      ['openServer', '@/lib/auth/request-harness'],
      ['openLeague', '@/lib/games/teams-test-league'],
    ])('refuses a hook that calls %s of another file', async (name, source) => {
      const code = [
        "import { beforeEach } from 'vitest';",
        `import { ${name} } from '${source}';`,
        'beforeEach(async () => {',
        `  await ${name}();`,
        '});',
        '',
      ].join('\n');

      await expect(reports(code)).resolves.toStrictEqual(at(3));
    });

    it('reports each such hook of a file, once', async () => {
      const code = file(
        'beforeAll(async () => {',
        '  await createTestDatabase();',
        '  await createTestDatabase();',
        '});',
        ...hook('beforeEach'),
      );

      await expect(reports(code)).resolves.toStrictEqual(at(3, 7));
    });

    it.each([
      [
        'beforeEach and beforeAll with the named timeout',
        file(
          ...hook('beforeEach', ', DATABASE_TEST_TIMEOUT_MS'),
          ...hook('beforeAll', ', DATABASE_TEST_TIMEOUT_MS'),
        ),
      ],
      [
        'a hook with it that builds through a helper',
        file(
          'async function openWorld(): Promise<void> {',
          '  await createTestDatabase();',
          '}',
          'beforeEach(async () => {',
          '  await openWorld();',
          '}, DATABASE_TEST_TIMEOUT_MS);',
        ),
      ],
      [
        'a hook that builds no database, in a file whose tests build one',
        file(
          'beforeEach(() => {});',
          "it('builds', async () => {",
          '  await createTestDatabase();',
          '});',
        ),
      ],
      [
        'a hook that calls two functions that call each other and build nothing',
        file(
          'const ping = (times: number): number => (times > 0 ? pong(times - 1) : 0);',
          'const pong = (times: number): number => (times > 0 ? ping(times - 1) : 0);',
          'beforeEach(() => {',
          '  ping(1);',
          '});',
          "it('builds', async () => {",
          '  await createTestDatabase();',
          '});',
        ),
      ],
      [
        'afterEach and afterAll that close a database',
        file(
          'const database = await createTestDatabase();',
          'afterEach(async () => {',
          '  await database.close();',
          '});',
          'afterAll(database.close);',
        ),
      ],
      [
        'afterEach and afterAll that build one, which are not the rule’s hooks',
        file(...hook('afterEach'), ...hook('afterAll')),
      ],
      [
        'a test that builds its database in its own body',
        file(
          "it('builds', async () => {",
          '  await Promise.all([0].map(async () => createTestDatabase()));',
          '});',
        ),
      ],
    ])('lets %s through', async (_case, code) => {
      await expect(reports(code)).resolves.toStrictEqual([]);
    });
  },
);
