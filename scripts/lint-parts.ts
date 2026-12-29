/**
 * Runs the whole-project lint in parts, one ESLint process each, one after another:
 *
 *   bun scripts/lint-parts.ts [--shard=<n>/<total>] [ESLint options...]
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
 * - `--shard=<n>/<total>` runs the parts of one shard alone, a run of consecutive parts, so that
 *   the shards 1 to `total` together run every part once. The `eslint` job of CI
 *   (.github/workflows/ci.yml) gives each of its runners one shard; the package scripts give
 *   none, and so lint every part. A shard that is malformed, out of range or empty starts no
 *   ESLint and ends with SHARD_REFUSED. No environment variable chooses the shard: one that a
 *   shell exports would make a local lint skip files without a word.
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
// The exit code of a refused shard: that of ESLint for a wrong call.
const SHARD_REFUSED = 2;
const SHARD_OPTION = '--shard';
const SHARD_FORM = `${SHARD_OPTION}=<n>/<total>`;
const SHARD_VALUE = /^(?<index>\d+)\/(?<total>\d+)$/u;

/** Starts a program with its arguments, its output inherited, and gives its exit code. */
export type Run = (program: string, programArguments: readonly string[]) => number;

/** The ESLint arguments of each part, after `options`: each folder of LINT_PARTS, then `.` without them. */
export function partArguments(options: readonly string[]): readonly (readonly string[])[] {
  return [
    ...LINT_PARTS.map((folder) => [...options, `${folder}/**`]),
    [...options, ...LINT_PARTS.flatMap((folder) => ['--ignore-pattern', `${folder}/`]), '.'],
  ];
}

type Parts = ReturnType<typeof partArguments>;
type ShardChoice = Readonly<{ ok: true; parts: Parts } | { ok: false; error: string }>;

function isShardOption(option: string): boolean {
  return option === SHARD_OPTION || option.startsWith(`${SHARD_OPTION}=`);
}

/** The parts of the shard that `shardOption` names: consecutive ones, in their order. */
function partsOfShard(shardOption: string, parts: Parts): ShardChoice {
  const value = SHARD_VALUE.exec(shardOption.slice(SHARD_OPTION.length + 1))?.groups;
  if (value === undefined) {
    return { ok: false, error: `${shardOption} is not of the form ${SHARD_FORM}` };
  }
  const index = Number(value['index']);
  const total = Number(value['total']);
  if (total > parts.length) {
    return {
      ok: false,
      error: `${shardOption} has more shards than the ${String(parts.length)} parts of the lint`,
    };
  }
  if (index < 1 || index > total) {
    return { ok: false, error: `${shardOption} is not one of the shards 1 to ${String(total)}` };
  }
  const start = Math.ceil(((index - 1) * parts.length) / total);
  const end = Math.ceil((index * parts.length) / total);
  return { ok: true, parts: parts.slice(start, end) };
}

/** The parts that `options` ask for: all of them, or those of the one shard that they name. */
function chosenParts(options: readonly string[]): ShardChoice {
  const [shardOption, ...others] = options.filter((option) => isShardOption(option));
  const parts = partArguments(options.filter((option) => !isShardOption(option)));
  if (shardOption === undefined) {
    return { ok: true, parts };
  }
  return others.length === 0
    ? partsOfShard(shardOption, parts)
    : { ok: false, error: `${SHARD_OPTION} is given more than once` };
}

function writeError(message: string): void {
  process.stderr.write(message);
}

/**
 * Lints every part, or those of the shard that `options` name, through the heap script with
 * the other options, and gives the lint's exit code. A refused shard runs nothing, and says
 * why through `complain`.
 */
export function lintParts(
  options: readonly string[],
  run: Run,
  complain: (message: string) => void = writeError,
): number {
  const chosen = chosenParts(options);
  if (!chosen.ok) {
    complain(
      `${chosen.error}. Give it once, as ${SHARD_FORM}: two whole numbers, n from 1 to total.\n`,
    );
    return SHARD_REFUSED;
  }
  let exitCode = 0;
  for (const eslintArguments of chosen.parts) {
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
