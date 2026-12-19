/**
 * Runs the whole-project lint in parts, one ESLint process each, one after another:
 *
 *   bun scripts/lint-parts.ts [ESLint options...]
 *
 * - The type-aware rules make each ESLint process hold the types of every file it lints and
 *   of what they import: one process over the whole project peaked at 5.7 to 6.3 GiB on a GitHub
 *   runner in December 2026, and grew with every file. A part gives its memory back when it
 *   ends, so the peak of the lint is that of its largest part, which grows with that part
 *   alone (README.md, "the lint's memory").
 * - Every part but the last lints the files of one folder pattern of LINT_PARTS; the last
 *   lints `.` with an ignore pattern for each of those folders, so that no file can fall
 *   between two parts, and none is linted twice (lint-parts.test.ts proves it on the files of
 *   the repository).
 * - Each part runs through the heap script of package.json, HEAP_SCRIPT (lint-heap.ts), with
 *   the options given here, and prints its peak (lint-peak.ts). Every part runs, even after
 *   one fails, so that one run shows every problem; the exit code is that of the first part
 *   that failed.
 */
import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';

import { HEAP_SCRIPT } from './lint-heap';

// The folders of the parts before the last: the modules of src/lib by the first letter of
// their name, in ranges of a few hundred files each. The last part, the rest of the project
// with src/app, peaked under the largest of them; a part of its own for src/app saved no
// memory and cost time (README.md, "the lint's memory").
export const LINT_PARTS: readonly string[] = [
  'src/lib/[a-d]*',
  'src/lib/[e-o]*',
  'src/lib/[p-s]*',
  'src/lib/[t-z]*',
];

// The exit code of a process that a signal ended is 128 plus the signal's number.
const SIGNAL_EXIT_BASE = 128;
// The exit code of a program that could not start, as a shell gives it.
const NOT_STARTED = 127;

/** Starts a program with its arguments, its output inherited, and gives its exit code. */
export type Run = (program: string, programArguments: readonly string[]) => number;

/** The ESLint arguments of each part, after `options`: each folder of LINT_PARTS, then `.` without them. */
export function partArguments(options: readonly string[]): readonly (readonly string[])[] {
  return [
    ...LINT_PARTS.map((folder) => [...options, `${folder}/**`]),
    [...options, ...LINT_PARTS.flatMap((folder) => ['--ignore-pattern', `${folder}/`]), '.'],
  ];
}

/** Lints every part through the heap script with `options`, and gives the lint's exit code. */
export function lintParts(options: readonly string[], run: Run): number {
  let exitCode = 0;
  for (const eslintArguments of partArguments(options)) {
    const partCode = run('bun', ['run', HEAP_SCRIPT, ...eslintArguments]);
    if (exitCode === 0) {
      exitCode = partCode;
    }
  }
  return exitCode;
}

/**
 * Runs `program` with Node's spawnSync and gives its exit code: 128 plus the number of the
 * signal that ended it, or NOT_STARTED when it could not start.
 */
export function runProgram(program: string, programArguments: readonly string[]): number {
  const { status, signal } = spawnSync(program, programArguments, { stdio: 'inherit' });
  return signal === null ? (status ?? NOT_STARTED) : SIGNAL_EXIT_BASE + constants.signals[signal];
}

if (import.meta.main) {
  process.exitCode = lintParts(process.argv.slice(2), runProgram);
}
