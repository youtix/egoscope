// Checks two premises of the mutation scan (mutation-imports.ts) on the repository, and
// proves on throwaway trees that each check names what breaks its premise: no two of the
// files that resolution tries exist for one specifier, so the scan counts the right one;
// and no string of the setup that is built from several parts names a file that the run
// loads, since the scan reads the strings of the setup one by one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { ambiguousImports, builtStrings } from './mutation-imports';

const ROOT = path.join(import.meta.dirname, '..');
// Each scan parses every file of the pure core, about a thousand files.
const SCAN_TIMEOUT_MS = 30_000;

/** A throwaway tree that holds `files` (repository-relative path to text), removed when the test ends. */
function treeWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-premises-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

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

describe('ambiguousImports', { timeout: SCAN_TIMEOUT_MS }, () => {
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

describe('builtStrings', { timeout: SCAN_TIMEOUT_MS }, () => {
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
