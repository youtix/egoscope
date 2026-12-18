// Proves which paths reach which half of the pure core, and the premise on which the
// mutation gate tests one half alone: neither half imports a file of the other, directly
// or through a file outside both, and no relative specifier of a half names a path outside
// it, so that no test of one half runs a mutant of the other. Lint refuses both today
// (eslint.config.ts); the test of the premise keeps the gate exact if a rule ever changes.
// It reads the imports as the mutation scope does (scripts/mutation-imports.ts), in
// throwaway trees and on this tree. It also checks two premises of the scan itself, and
// proves on throwaway trees that each check names what breaks it: no two of the files that
// resolution tries exist for one specifier, so the scan counts the right one; and no string
// of the setup that is built from several parts names a file that the run loads, since the
// scan reads the strings of the setup one by one.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, onTestFinished } from 'vitest';

import strykerConfig from '../stryker.config';
import {
  ambiguousImports,
  builtStrings,
  pureCoreFiles,
  pureCoreImports,
  scopeImports,
} from './mutation-imports';
import { mutatedGlobs, mutationTriggers, PURE_CORE_MODULES, reachedHalves } from './mutation-scope';

import type { ScopeImports } from './mutation-scope';

const ROOT = path.join(import.meta.dirname, '..');
// What the pure core and the configurations of the mutation run import on this tree.
const IMPORTED: ScopeImports = scopeImports(ROOT, []);
// Nothing imported: only the paths of the pure core and of the named setup count.
const NONE: ScopeImports = { setup: new Set(), halves: new Map() };
const STATS_ENGINE = 'src/lib/stats-engine/';
const AI_EXCHANGE = 'src/lib/ai-exchange/';
const BOTH = [STATS_ENGINE, AI_EXCHANGE];

/** What the setup and each half import, as given: `halves` maps a half to its imports. */
const importing = (
  setup: readonly string[],
  halves: Readonly<Record<string, readonly string[]>>,
): ScopeImports => ({
  setup: new Set(setup),
  halves: new Map(Object.entries(halves).map(([half, files]) => [half, new Set(files)])),
});

// A relative specifier, as the scanner reads one.
const RELATIVE = /^\.\.?(?:\/|$)/u;
// A test on this tree parses every file of the pure core, on a runner that other shards
// and the coverage instrumentation slow down.
const TREE_TIMEOUT_MS = 30_000;

/** A throwaway tree that holds `files` (repository-relative path to text), removed when the test ends. */
function treeWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-halves-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** The half of the pure core, a folder of PURE_CORE_MODULES, that holds `file`, if any. */
const halfOf = (file: string): string | undefined =>
  PURE_CORE_MODULES.find((half) => file.startsWith(half));

/** The relative specifiers of `file` under `root`: of its imports, re-exports, `import()` and `require`. */
const relativeSpecifiers = (root: string, file: string): readonly string[] =>
  ts
    .preProcessFile(readFileSync(path.join(root, file), 'utf8'), true, true)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((specifier) => RELATIVE.test(specifier));

/**
 * Each breach of the premise under `root`: a file of the other half that a half imports,
 * directly or through a file outside both, and a relative specifier of a file of a half
 * that names a path outside that half.
 */
function breaches(root: string): readonly string[] {
  const crossings = PURE_CORE_MODULES.flatMap((half) =>
    pureCoreImports(root, half)
      .filter((file) => halfOf(file) !== undefined)
      .map((file) => `${half} imports ${file}`),
  );
  const exits = pureCoreFiles(root).flatMap((file) =>
    relativeSpecifiers(root, file)
      .filter((specifier) => {
        const target = `${path.posix.join(path.posix.dirname(file), specifier)}/`;
        return halfOf(target) !== halfOf(file);
      })
      .map((specifier) => `${file} names ${specifier}, outside its half`),
  );
  return [...crossings, ...exits];
}

describe('mutationTriggers', () => {
  it.each([
    'src/lib/stats-engine/game-score.ts',
    'src/lib/stats-engine/game-score.test.ts',
    'src/lib/stats-engine/performance/game-score.ts',
    'src/lib/ai-exchange/research-prompt.ts',
    'src/lib/ai-exchange/checks/research-result.test.ts',
    'stryker.config.ts',
    'scripts/mutation-run.ts',
    'vitest.stryker.config.ts',
    'vitest.config.ts',
    '.github/workflows/mutation.yml',
  ])(
    'runs the mutation tests after a change to %s, in the pure core or the Stryker setup',
    (file) => {
      expect(mutationTriggers(['src/app/page.tsx', file, 'README.md'], NONE)).toStrictEqual([file]);
    },
  );

  it.each([
    'scripts/mutation-scope.ts',
    'scripts/ignored-folders.ts',
    'scripts/generated-files.ts',
    'scripts/route-shells.ts',
    'scripts/vitest-shard.ts',
    'scripts/signal-relay.ts',
  ])('runs them after a change to %s, which a configuration of the run imports', (file) => {
    expect(mutationTriggers([file], IMPORTED)).toStrictEqual([file]);
    expect(mutationTriggers([file], NONE)).toStrictEqual([]);
  });

  it.each([
    'vitest.pinned-clock.ts',
    'vitest.network-guard.ts',
    'vitest.database-guard.ts',
    'vitest.dom-setup.ts',
  ])(
    'runs them after a change to %s, a setup file that a configuration of the run names',
    (file) => {
      expect(mutationTriggers([file], IMPORTED)).toStrictEqual([file]);
      expect(mutationTriggers([file], NONE)).toStrictEqual([]);
    },
  );

  it('runs them after a change to a fixture that a test of the pure core imports', () => {
    const fixture = 'data/fixtures/ai-exchange/extract-json/comment.json';

    expect(mutationTriggers([fixture], IMPORTED)).toStrictEqual([fixture]);
    expect(mutationTriggers([fixture], NONE)).toStrictEqual([]);
  });

  it.each([
    'data/fixtures/telegram/answers.json',
    'data/fixtures/stats-source/season/game-log.json',
    'data/README.md',
  ])('does not run them after a change to %s, which no file of the pure core imports', (file) => {
    expect(mutationTriggers([file], IMPORTED)).toStrictEqual([]);
  });

  it('runs them after a change to tsconfig.json alone, whose paths resolve `@data/`', () => {
    expect(mutationTriggers(['tsconfig.json'], NONE)).toStrictEqual(['tsconfig.json']);
  });

  it('runs them on an upgrade of Stryker, Vitest or fast-check', () => {
    const upgrade = ['package.json', 'bun.lock'];

    expect(mutationTriggers(upgrade, NONE)).toStrictEqual(upgrade);
  });

  it('names every changed path of the scope, in the order of the changes', () => {
    expect(
      mutationTriggers(
        [
          'bun.lock',
          'src/app/page.tsx',
          'data/fixtures/stats-engine/engine-params.json',
          'src/lib/stats-engine/game-score.ts',
          'package.json',
        ],
        IMPORTED,
      ),
    ).toStrictEqual([
      'bun.lock',
      'data/fixtures/stats-engine/engine-params.json',
      'src/lib/stats-engine/game-score.ts',
      'package.json',
    ]);
  });

  it('does not run them when nothing in the scope changed', () => {
    expect(
      mutationTriggers(
        [
          'src/lib/stats-engine-next/game-score.ts',
          'src/lib/env/server-env.ts',
          'src/app/page.tsx',
          '.github/workflows/ci.yml',
          'docs/07-statistiques-de-match.md',
          'scripts/mutation-gate.ts',
          'scripts/mutation-imports.ts',
          'scripts/mutation-scope.test.ts',
          'tsconfig.pure-core.json',
          'database/fixture.json',
        ],
        IMPORTED,
      ),
    ).toStrictEqual([]);
    expect(mutationTriggers([], IMPORTED)).toStrictEqual([]);
  });
});

describe('reachedHalves', () => {
  it.each([
    ['src/lib/stats-engine/game-score.ts', STATS_ENGINE],
    ['src/lib/stats-engine/performance/game-score.test.ts', STATS_ENGINE],
    ['src/lib/ai-exchange/research-prompt.ts', AI_EXCHANGE],
    ['src/lib/ai-exchange/checks/research-result.test.ts', AI_EXCHANGE],
  ])('makes a change to %s, a file of one half, reach %s alone', (file, half) => {
    expect(reachedHalves([file, 'src/app/page.tsx'], NONE)).toStrictEqual([half]);
  });

  it.each([
    ['data/fixtures/ai-exchange/extract-json/comment.json', AI_EXCHANGE],
    ['data/seeds/event-types.json', AI_EXCHANGE],
    ['data/fixtures/stats-engine/engine-params.json', STATS_ENGINE],
    ['data/fixtures/params/registry-keys.json', STATS_ENGINE],
  ])(
    'makes a change to %s, a fixture that only the tests of one half import on this tree, reach %s alone',
    (fixture, half) => {
      expect(reachedHalves([fixture], IMPORTED)).toStrictEqual([half]);
    },
  );

  it.each([
    [['package.json'], NONE],
    [['bun.lock'], NONE],
    [['vitest.stryker.config.ts'], NONE],
    [['tsconfig.json', '.github/workflows/mutation.yml'], NONE],
    [['scripts/vitest-shard.ts'], IMPORTED],
    [['vitest.network-guard.ts'], IMPORTED],
    [['src/lib/ai-exchange/research-prompt.ts', 'bun.lock'], NONE],
  ])('makes a change to %j, of the setup, reach both halves', (changed, imports) => {
    expect(reachedHalves(changed, imports)).toStrictEqual(BOTH);
  });

  it('makes a change to both halves reach both, in the order of PURE_CORE_MODULES', () => {
    const changed = ['src/lib/ai-exchange/research-prompt.ts', 'src/lib/stats-engine/score.ts'];

    expect(reachedHalves(changed, NONE)).toStrictEqual(BOTH);
    expect(BOTH).toStrictEqual(PURE_CORE_MODULES);
  });

  it('makes a change to a fixture that a test of each half imports reach both', () => {
    const shared = 'data/fixtures/shared/teams.json';
    const imports = importing([], { [STATS_ENGINE]: [shared], [AI_EXCHANGE]: [shared] });

    expect(reachedHalves([shared], imports)).toStrictEqual(BOTH);
  });

  it('makes a change to a fixture of one half reach both when a configuration of the run names it too', () => {
    const fixture = 'data/fixtures/stats-engine/engine-params.json';
    const imports = importing([fixture], { [STATS_ENGINE]: [fixture], [AI_EXCHANGE]: [] });

    expect(reachedHalves([fixture], imports)).toStrictEqual(BOTH);
  });

  it('makes a change to a fixture reach a half that imports it, and not a half that does not', () => {
    const fixture = 'data/fixtures/ai-exchange/new.json';

    expect(reachedHalves([fixture], importing([], { [AI_EXCHANGE]: [fixture] }))).toStrictEqual([
      AI_EXCHANGE,
    ]);
    expect(reachedHalves([fixture], importing([], { [STATS_ENGINE]: [] }))).toStrictEqual([]);
  });

  it('reaches no half for a change outside the scope', () => {
    const changed = [
      'src/lib/stats-engine-next/game-score.ts',
      'src/lib/ai-exchanges.ts',
      'data/fixtures/telegram/answers.json',
      'scripts/mutation-gate.ts',
    ];

    expect(reachedHalves(changed, IMPORTED)).toStrictEqual([]);
    expect(reachedHalves([], IMPORTED)).toStrictEqual([]);
  });
});

describe('mutatedGlobs', () => {
  it('gives the non-test files of one half alone, at any depth', () => {
    expect(mutatedGlobs([STATS_ENGINE])).toStrictEqual([
      'src/lib/stats-engine/**/*.ts',
      '!src/lib/stats-engine/**/*.test.ts',
    ]);
    expect(mutatedGlobs([AI_EXCHANGE])).toStrictEqual([
      'src/lib/ai-exchange/**/*.ts',
      '!src/lib/ai-exchange/**/*.test.ts',
    ]);
  });

  it('gives for both halves the `mutate` of stryker.config.ts, in its order', () => {
    expect(mutatedGlobs(PURE_CORE_MODULES)).toStrictEqual([
      'src/lib/stats-engine/**/*.ts',
      'src/lib/ai-exchange/**/*.ts',
      '!src/lib/stats-engine/**/*.test.ts',
      '!src/lib/ai-exchange/**/*.test.ts',
    ]);
    expect(mutatedGlobs(PURE_CORE_MODULES)).toStrictEqual(strykerConfig.mutate);
  });
});

describe('the halves of the pure core', { timeout: TREE_TIMEOUT_MS }, () => {
  it('import nothing of each other on this tree, where no relative specifier leaves its half', () => {
    expect(new Set(pureCoreFiles(ROOT).map((file) => halfOf(file)))).toStrictEqual(
      new Set(PURE_CORE_MODULES),
    );
    expect(breaches(ROOT)).toStrictEqual([]);
  });

  it.each([
    {
      how: 'through an alias',
      files: { 'src/lib/stats-engine/score.ts': "import { x } from '@/lib/ai-exchange/extract';" },
      found: ['src/lib/stats-engine/ imports src/lib/ai-exchange/extract.ts'],
    },
    {
      how: 'through a relative specifier',
      files: { 'src/lib/ai-exchange/extract.ts': "export { score } from '../stats-engine/score';" },
      found: [
        'src/lib/ai-exchange/ imports src/lib/stats-engine/score.ts',
        'src/lib/ai-exchange/extract.ts names ../stats-engine/score, outside its half',
      ],
    },
    {
      how: 'through a file outside both halves',
      files: {
        'src/lib/ai-exchange/extract.ts': "import { helper } from '@/lib/shared/helper';",
        'src/lib/shared/helper.ts': "export { score } from '@/lib/stats-engine/score';",
      },
      found: ['src/lib/ai-exchange/ imports src/lib/stats-engine/score.ts'],
    },
  ])('reports a half that imports the other $how', ({ files, found }) => {
    const root = treeWith({
      'src/lib/stats-engine/score.ts': 'export const score = 1;',
      'src/lib/ai-exchange/extract.ts': 'export const x = 1;',
      ...files,
    });

    expect(breaches(root)).toStrictEqual(found);
  });

  it('reports a relative specifier that leaves its half for a fixture, which an alias names instead', () => {
    const root = treeWith({
      'src/lib/stats-engine/score.test.ts':
        "import params from '../../../data/fixtures/stats-engine/params.json';",
      'data/fixtures/stats-engine/params.json': '{}',
    });

    expect(breaches(root)).toStrictEqual([
      'src/lib/stats-engine/score.test.ts names ../../../data/fixtures/stats-engine/params.json, outside its half',
    ]);
  });

  it('accepts the imports of a half of its own files, of fixtures and of packages', () => {
    const root = treeWith({
      'src/lib/stats-engine/score.ts': "export { rate } from './rates/rate';",
      'src/lib/stats-engine/rates/rate.ts': "import { score } from '../score';",
      'src/lib/stats-engine/rates/rate.test.ts': [
        "import { rate } from './rate';",
        "import { score } from '@/lib/stats-engine/score';",
        "import params from '@data/fixtures/stats-engine/params.json';",
        "import { it } from 'vitest';",
      ].join('\n'),
      'src/lib/ai-exchange/extract.ts': "import { z } from 'zod';",
      'data/fixtures/stats-engine/params.json': '{}',
    });

    expect(pureCoreImports(root, 'src/lib/stats-engine/')).toStrictEqual([
      'data/fixtures/stats-engine/params.json',
    ]);
    expect(breaches(root)).toStrictEqual([]);
  });
});

// Why a built string names no file that the run loads unseen.
const GLOB = 'a glob, which names no one file';
const MESSAGE = 'a message, which names no file';
const OPTION = 'the prefix of a command-line option';
const WHOLE = 'names its file whole, in its second string';

// Every built string of the setup, with why it names no file that the run loads unseen. A
// new one fails the test below and names itself: check it, then add its row here.
const BUILT_STRINGS: readonly (readonly [string, string])[] = [
  ['scripts/mutation-run.ts: `${FILE_OPTION}=`', OPTION],
  ['scripts/mutation-run.ts: `${file} cannot be read (${reason}). ${START_AFRESH}`', MESSAGE],
  ["scripts/mutation-run.ts: `${issue.path.map(String).join('.')}: ${issue.message}`", MESSAGE],
  [
    "scripts/mutation-run.ts: `${file} holds no results of Stryker (${issues.join('; ')}). ${START_AFRESH}`",
    MESSAGE,
  ],
  ['scripts/mutation-run.ts: `${String(count)} mutants`', MESSAGE],
  [
    'scripts/mutation-run.ts: `Mutation tests: Stryker tests afresh ${mutantsNamed(read.removed)} of code that ran when its module loaded, since no test covers such a mutant.`',
    MESSAGE,
  ],
  [
    'scripts/mutation-run.ts: `Mutation tests: Stryker runs again, to test afresh ${mutantsNamed(reused.removed)} of code that now runs when its module loads, whose earlier result it reused.`',
    MESSAGE,
  ],
  ['scripts/mutation-run.ts: `✖ Mutation tests: ${recorded.error}`', MESSAGE],
  ['scripts/mutation-scope.ts: `${folder}**/*.test.ts`', GLOB],
  ['scripts/mutation-scope.ts: `${half}**/*.ts`', GLOB],
  ['scripts/mutation-scope.ts: `!${testsOf(half)}`', GLOB],
  ["scripts/route-shells.ts: `{${names.join(',')}}`", GLOB],
  ['scripts/route-shells.ts: `src/app/**/${stem}.{ts,tsx}`', GLOB],
  ['scripts/signal-relay.ts: `[lock] Cannot run ${program}: ${error.message}`', MESSAGE],
  ['scripts/vitest-shard.ts: `${OPTION}=`', OPTION],
  [
    'scripts/vitest-skip-guard.ts: `  ${module.relativeModuleId} > ${test.fullName} (${outcome})`',
    MESSAGE,
  ],
  ['scripts/vitest-skip-guard.ts: `${String(lines.length)} tests`', MESSAGE],
  ['scripts/vitest-skip-guard.ts: `✖ ${count} ${MESSAGE_END}`', MESSAGE],
  ['stryker.config.ts: `${folder}**/*.ts`', GLOB],
  ['stryker.config.ts: `!${glob}`', GLOB],
  ['stryker.config.ts: `/${folder}`', GLOB],
  ['vitest.config.ts: `${folder}**`', GLOB],
  ["vitest.config.ts: path.join(import.meta.dirname, 'node_modules/server-only/empty.js')", WHOLE],
  ['vitest.config.ts: `${folder}**`', GLOB],
  [
    'vitest.network-guard.ts: `Tests never reach the network: ${what} was refused (vitest.network-guard.ts).`',
    MESSAGE,
  ],
  [
    'vitest.network-guard.ts: `the address ${outside} that the lookup of ${hostname} answered`',
    MESSAGE,
  ],
  ['vitest.network-guard.ts: `the connection to ${target}`', MESSAGE],
  ['vitest.network-guard.ts: `the lookup of ${hostname}`', MESSAGE],
];

describe('ambiguousImports', { timeout: TREE_TIMEOUT_MS }, () => {
  it('finds no specifier for which two of the files that resolution tries exist, in the repository', () => {
    expect(ambiguousImports(ROOT)).toStrictEqual([]);
  });

  it('names both files when a configuration imports a path beside both its .ts and its .js file', () => {
    const root = treeWith({
      'vitest.config.ts': "import { x } from './scripts/x';\n",
      'scripts/x.ts': 'export const x = 1;\n',
      'scripts/x.js': 'export const x = 1;\n',
    });

    expect(ambiguousImports(root)).toStrictEqual([
      "vitest.config.ts: './scripts/x' resolves to scripts/x.ts, scripts/x.js",
    ]);
  });

  it('names both files when a file of the pure core imports a path that is a file and a folder with an index', () => {
    const root = treeWith({
      'src/lib/stats-engine/score.ts': "import { x } from './x';\n",
      'src/lib/stats-engine/x.ts': 'export const x = 1;\n',
      'src/lib/stats-engine/x/index.ts': 'export const x = 1;\n',
    });

    expect(ambiguousImports(root)).toStrictEqual([
      "src/lib/stats-engine/score.ts: './x' resolves to src/lib/stats-engine/x.ts, src/lib/stats-engine/x/index.ts",
    ]);
  });

  it('names an ambiguous import of a file that a configuration reaches through another', () => {
    const root = treeWith({
      'vitest.config.ts': "import './scripts/setup.ts';\n",
      'scripts/setup.ts': "import { x } from './x';\n",
      'scripts/x.ts': 'export const x = 1;\n',
      'scripts/x/index.ts': 'export const x = 1;\n',
    });

    expect(ambiguousImports(root)).toStrictEqual([
      "scripts/setup.ts: './x' resolves to scripts/x.ts, scripts/x/index.ts",
    ]);
  });
});

describe('builtStrings', { timeout: TREE_TIMEOUT_MS }, () => {
  it('finds in the setup only the built strings that the inventory has checked', () => {
    expect(builtStrings(ROOT)).toStrictEqual(BUILT_STRINGS.map(([text]) => text));
  });

  it('finds a template with a substitution and a path.join of three strings, in their order, and no other call', () => {
    const root = treeWith({
      'vitest.config.ts': [
        "import './scripts/setup.ts';",
        'const plain = `scripts/whole.ts`;',
        "const kept = path.join('scripts/whole.ts');",
        "const parts = path.join(import.meta.dirname, 'scripts', 'built.ts');",
        // Other calls of several arguments, which build no path.
        "const from = path.relative(import.meta.dirname, 'scripts');",
        "const settled = loader.resolve('scripts', 'built.ts');",
        '',
      ].join('\n'),
      'scripts/setup.ts':
        "const file = `scripts/${'built'}.ts`;\nconst at = path.resolve(root, file);\n",
    });

    expect(builtStrings(root)).toStrictEqual([
      "scripts/setup.ts: `scripts/${'built'}.ts`",
      'scripts/setup.ts: path.resolve(root, file)',
      "vitest.config.ts: path.join(import.meta.dirname, 'scripts', 'built.ts')",
    ]);
  });
});
