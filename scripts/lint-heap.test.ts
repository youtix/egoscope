// Holds package.json to the heap of the whole-project lint (lint-heap.ts): one script holds
// the heap, the two whole-project lints run ESLint through it alone, and no other script runs
// ESLint, so that a whole-project lint added later cannot miss the heap.
import { describe, expect, it } from 'vitest';

import {
  doesRunEslint,
  HEAP_SCRIPT,
  heapScriptCalls,
  heapValues,
  LINT_HEAP_MIB,
  packageScripts,
  PEAK_WARNING_KIB,
  peakReport,
} from './lint-heap';

// The scripts that lint the whole project.
const WHOLE_PROJECT_LINTS = ['lint:code', 'lint:fix'];
// The command of the heap script: Node with the heap on its own command line, then ESLint.
const HEAP_COMMAND = 'node --max-old-space-size=8192 node_modules/eslint/bin/eslint.js';

const scripts = packageScripts();

/** The names of the scripts whose command meets `isMet`, in the order of package.json. */
function scriptsWhere(isMet: (command: string) => boolean): readonly string[] {
  return Object.entries(scripts)
    .filter(([, command]) => isMet(command))
    .map(([name]) => name);
}

/** How the whole-project lint `name` runs ESLint: its calls of the heap script, and directly. */
function eslintRuns(name: string): { heapScriptCalls: number; isDirect: boolean } {
  const command = scripts[name] ?? '';
  return { heapScriptCalls: heapScriptCalls(command), isDirect: doesRunEslint(command) };
}

describe('the heap of the whole-project lint', () => {
  it('gives ESLint a heap of 8192 MiB in one script, and in no other', () => {
    expect(LINT_HEAP_MIB).toBe(8192);
    expect(scriptsWhere((command) => command.includes('--max-old-space-size'))).toStrictEqual([
      HEAP_SCRIPT,
    ]);
    expect(heapValues(scripts[HEAP_SCRIPT] ?? '')).toStrictEqual([LINT_HEAP_MIB]);
    expect(scripts[HEAP_SCRIPT]).toBe(HEAP_COMMAND);
  });

  it('runs ESLint in lint:code and lint:fix through the heap script once, and in no other way', () => {
    expect(HEAP_SCRIPT).toBe('lint:eslint');
    expect(scripts['lint:code']).toBe(
      "bun scripts/with-lock.ts sh -c 'next typegen && bun run lint:eslint --max-warnings 0 .'",
    );
    expect(WHOLE_PROJECT_LINTS.map((name) => eslintRuns(name))).toStrictEqual([
      { heapScriptCalls: 1, isDirect: false },
      { heapScriptCalls: 1, isDirect: false },
    ]);
  });

  it('runs ESLint in no other script of package.json', () => {
    expect(scriptsWhere((command) => doesRunEslint(command))).toStrictEqual([HEAP_SCRIPT]);
    expect(scriptsWhere((command) => heapScriptCalls(command) > 0)).toStrictEqual(
      WHOLE_PROJECT_LINTS,
    );
  });
});

describe('the reading of a command', () => {
  it('reads every value of the heap flag, in order', () => {
    expect(
      heapValues('node --max-old-space-size=4096 --max-old-space-size=8192 x.js'),
    ).toStrictEqual([4096, 8192]);
    expect(heapValues('node --max-semi-space-size=64 x.js')).toStrictEqual([]);
  });

  it('finds ESLint run directly, by its name, its bin link or its entry file', () => {
    const commands = [
      'eslint .',
      "sh -c 'next typegen && eslint --fix .'",
      'node_modules/.bin/eslint src',
      'node node_modules/eslint/bin/eslint.js',
      "sh -c 'eslint'",
      '(eslint .)',
      'true;eslint .',
      'true&&eslint .',
      'true||eslint .',
    ];

    expect(commands.filter((command) => !doesRunEslint(command))).toStrictEqual([]);
  });

  it('finds no ESLint in a name that only holds the word', () => {
    const commands = [
      'bun run lint:eslint .',
      'prettier eslint.config.ts',
      'bun add eslint-plugin-x',
      'myeslint .',
    ];

    expect(commands.filter((command) => doesRunEslint(command))).toStrictEqual([]);
  });

  it('counts the calls of the heap script, and no call of a script whose name only starts the same', () => {
    const counts = [
      "sh -c 'bun run lint:eslint . && bun run lint:eslint --fix .'",
      'bun run lint:eslint',
      'bun run lint:eslint-fast .',
      'bun run lint:eslint:all',
      'bun run lint:code',
    ].map((command) => heapScriptCalls(command));

    expect(counts).toStrictEqual([2, 1, 0, 0, 0]);
  });
});

describe('the report of a peak', () => {
  // The peak of one ESLint process that #797 measured, the warning threshold, and one KiB past it.
  const MEASURED_KIB = 5_418_664;
  const THRESHOLD_KIB = 6_291_456;
  const PART = ['--max-warnings', '0', 'src/lib'];

  it('warns past three quarters of the heap of 8192 MiB, 6 GiB', () => {
    expect(PEAK_WARNING_KIB).toBe(THRESHOLD_KIB);
  });

  it('writes one line with the peak, its share of the heap and the run, up to the threshold', () => {
    expect([MEASURED_KIB, THRESHOLD_KIB].map((peak) => peakReport(peak, PART))).toStrictEqual([
      'Lint peak memory: 5418664 KiB (5.17 GiB), 65% of the heap of 8192 MiB, in eslint --max-warnings 0 src/lib\n',
      'Lint peak memory: 6291456 KiB (6.00 GiB), 75% of the heap of 8192 MiB, in eslint --max-warnings 0 src/lib\n',
    ]);
  });

  it('adds a GitHub warning annotation past the threshold', () => {
    expect(peakReport(THRESHOLD_KIB + 1, PART)).toBe(
      'Lint peak memory: 6291457 KiB (6.00 GiB), 75% of the heap of 8192 MiB, in eslint --max-warnings 0 src/lib\n' +
        '::warning title=Lint memory::eslint --max-warnings 0 src/lib peaked at 6.00 GiB, past three quarters of its heap of 8192 MiB (scripts/lint-heap.ts): bound it before it runs out.\n',
    );
  });
});
