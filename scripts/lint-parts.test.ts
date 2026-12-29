// The lint in parts lints exactly the files that `eslint .` lints, each in one part alone,
// read from the files of the repository through ESLint's own API, without linting any. The
// shards of the parts that ci.yml runs hold every part once, so no file falls between two
// runners.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { LINT_PARTS, lintParts, partArguments, runProgram } from './lint-parts';

import type { Run } from './lint-parts';

const ROOT = path.join(import.meta.dirname, '..');
const SCRIPT = path.join(import.meta.dirname, 'lint-parts.ts');
const OPTIONS = ['--max-warnings', '0'];
const IGNORE_FLAG = '--ignore-pattern';
// The exit codes of a failed lint, of ESLint's own error, and of a process that SIGTERM ended.
const LINT_FAILED = 1;
const ESLINT_ERROR = 2;
const TERMINATED = 143;
const NOT_STARTED = 127;
// Loading eslint.config.ts and its plugins, then reading the configuration of every file of
// the repository, takes some seconds.
const FILE_LISTING_TIMEOUT_MS = 120_000;

/** The files that git tracks, relative to the root. */
function trackedFiles(): readonly string[] {
  const listing = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return listing.stdout.split('\0').filter((file) => file !== '');
}

/** The files of `files` that `eslint .` lints: none that it ignores, and only those of a configuration. */
async function wholeProject(files: readonly string[]): Promise<readonly string[]> {
  const eslint = new ESLint({ cwd: ROOT });
  const linted: string[] = [];
  for (const file of files) {
    const absolute = path.join(ROOT, file);
    if (
      !(await eslint.isPathIgnored(absolute)) &&
      (await eslint.calculateConfigForFile(absolute)) !== undefined
    ) {
      linted.push(file);
    }
  }
  return linted;
}

/**
 * The files of `whole` that the part with `eslintArguments` lints. A part's ignore patterns
 * only add to those of eslint.config.ts, and it reads each file's configuration as `eslint .`
 * does, so it lints none outside `whole`: those that its ignore patterns keep, within its path.
 * A path `<folder>/**` holds the files that the ignore pattern `<folder>/` takes away, which
 * ESLint's own matcher says; `.` holds every file.
 */
async function partFiles(
  whole: readonly string[],
  eslintArguments: readonly string[],
): Promise<ReadonlySet<string>> {
  const ignorePatterns = eslintArguments.filter(
    (_, index) => eslintArguments[index - 1] === IGNORE_FLAG,
  );
  const target = eslintArguments.at(-1) ?? '';
  const part = new ESLint({ cwd: ROOT, ignorePatterns });
  const folder =
    target === '.'
      ? undefined
      : new ESLint({ cwd: ROOT, ignorePatterns: [target.replace(/\*\*$/u, '')] });
  const linted = new Set<string>();
  for (const file of whole) {
    const absolute = path.join(ROOT, file);
    const isInPath = folder === undefined || (await folder.isPathIgnored(absolute));
    if (isInPath && !(await part.isPathIgnored(absolute))) {
      linted.add(file);
    }
  }
  return linted;
}

describe('the parts of the lint', { timeout: FILE_LISTING_TIMEOUT_MS }, () => {
  it('lints every file of `eslint .` in exactly one part, and no part lints nothing', async () => {
    const whole = await wholeProject(trackedFiles());
    const parts = await Promise.all(
      partArguments(OPTIONS).map(async (eslintArguments) => partFiles(whole, eslintArguments)),
    );
    const timesLinted = (file: string): number => parts.filter((part) => part.has(file)).length;

    expect(whole.length).toBeGreaterThan(0);
    expect(whole.filter((file) => timesLinted(file) !== 1)).toStrictEqual([]);
    expect(parts.map((part) => part.size > 0)).toStrictEqual(parts.map(() => true));
  });
});

describe('the arguments of the parts', () => {
  it('gives each folder its own part, then the rest of the project without them', () => {
    expect(LINT_PARTS).toStrictEqual([
      'src/lib/[a-d]*',
      'src/lib/[e-o]*',
      'src/lib/[p-s]*',
      'src/lib/[t-z]*',
    ]);
    expect(partArguments(['--max-warnings', '0', '--fix'])).toStrictEqual([
      ['--max-warnings', '0', '--fix', 'src/lib/[a-d]*/**'],
      ['--max-warnings', '0', '--fix', 'src/lib/[e-o]*/**'],
      ['--max-warnings', '0', '--fix', 'src/lib/[p-s]*/**'],
      ['--max-warnings', '0', '--fix', 'src/lib/[t-z]*/**'],
      [
        '--max-warnings',
        '0',
        '--fix',
        '--ignore-pattern',
        'src/lib/[a-d]*/',
        '--ignore-pattern',
        'src/lib/[e-o]*/',
        '--ignore-pattern',
        'src/lib/[p-s]*/',
        '--ignore-pattern',
        'src/lib/[t-z]*/',
        '.',
      ],
    ]);
  });
});

/** A run that records its calls and answers each with the next of `codes`. */
function recordingRun(codes: readonly number[]): { run: Run; calls: string[][] } {
  const calls: string[][] = [];
  const run: Run = (program, programArguments) => {
    calls.push([program, ...programArguments]);
    return codes[calls.length - 1] ?? 0;
  };
  return { run, calls };
}

describe('the run of the parts', () => {
  it('runs every part through the heap script, one after another, and succeeds when all do', () => {
    const { run, calls } = recordingRun([]);

    expect(lintParts(OPTIONS, run)).toBe(0);
    expect(calls).toStrictEqual(
      partArguments(OPTIONS).map((eslintArguments) => [
        'bun',
        'run',
        'lint:eslint',
        ...eslintArguments,
      ]),
    );
  });

  it('runs the parts after a failed one, and gives the exit code of the first that failed', () => {
    const { run, calls } = recordingRun([0, LINT_FAILED, 0, ESLINT_ERROR]);

    expect(lintParts(OPTIONS, run)).toBe(LINT_FAILED);
    expect(calls).toHaveLength(partArguments(OPTIONS).length);
  });

  it('gives the exit code of a program, 128 plus its signal, or 127 when it cannot start', () => {
    const codes = [
      runProgram(process.execPath, ['--eval', `process.exitCode = ${String(ESLINT_ERROR)}`]),
      runProgram(process.execPath, ['--eval', "process.kill(process.pid, 'SIGTERM')"]),
      runProgram(path.join(ROOT, 'no-such-program'), []),
    ];

    expect(codes).toStrictEqual([ESLINT_ERROR, TERMINATED, NOT_STARTED]);
  });
});

// What starts the call of each part, before the ESLint arguments.
const HEAP_CALL = ['bun', 'run', 'lint:eslint'];

/** The indexes, among all the parts, of those that the lint with `--shard=<shard>` runs. */
function partsRun(shard: string): readonly number[] {
  const every = partArguments(OPTIONS).map((eslintArguments) => eslintArguments.join(' '));
  const { run, calls } = recordingRun([]);

  expect(lintParts([`--shard=${shard}`, ...OPTIONS], run)).toBe(0);
  return calls.map((call) => every.indexOf(call.slice(HEAP_CALL.length).join(' ')));
}

/** The case of a shard option that is not two whole numbers around one slash. */
function malformed(option: string): { given: readonly string[]; problem: string } {
  return { given: [option], problem: `${option} is not of the form --shard=<n>/<total>` };
}

// What the matrix of the job `eslint` of ci.yml runs, and the shard that it gives each runner.
const MATRIX = z.object({ shard: z.array(z.number()) });
const STEP = z.object({ env: z.object({ SHARD: z.string() }).optional() });
const ESLINT_JOB = z.object({ strategy: z.object({ matrix: MATRIX }), steps: z.array(STEP) });
const CI = z.object({ jobs: z.object({ eslint: ESLINT_JOB }) });
const SHARD_OF_MATRIX = /^\$\{\{ matrix\.shard \}\}\/(?<total>\d+)$/u;

describe('the shards of the parts', () => {
  it('holds every part once, in the shards that ci.yml really runs', () => {
    const workflow = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const { strategy, steps } = CI.parse(parse(workflow)).jobs.eslint;
    const values = steps.flatMap(({ env }) => env?.SHARD ?? []);
    const total = Number(SHARD_OF_MATRIX.exec(values[0] ?? '')?.groups?.['total']);
    const whole = recordingRun([]);
    const sharded = recordingRun([]);

    lintParts(OPTIONS, whole.run);
    for (const index of strategy.matrix.shard) {
      lintParts([`--shard=${String(index)}/${String(total)}`, ...OPTIONS], sharded.run);
    }

    expect(values).toHaveLength(1);
    expect(strategy.matrix.shard).toStrictEqual(
      Array.from({ length: total }, (_, position) => position + 1),
    );
    expect(sharded.calls).toStrictEqual(whole.calls);
  });

  it.each([
    { total: 1, shards: [[0, 1, 2, 3, 4]] },
    {
      total: 2,
      shards: [
        [0, 1, 2],
        [3, 4],
      ],
    },
    { total: 3, shards: [[0, 1], [2, 3], [4]] },
    { total: 5, shards: [[0], [1], [2], [3], [4]] },
  ])('cuts the five parts into $total consecutive runs', ({ total, shards }) => {
    expect(
      shards.map((_, position) => partsRun(`${String(position + 1)}/${String(total)}`)),
    ).toStrictEqual(shards);
  });

  it('gives each part of a shard the ESLint options unchanged, wherever the shard stands', () => {
    const { run, calls } = recordingRun([]);

    lintParts(['--max-warnings', '0', '--shard=2/3', '--fix'], run);

    expect(calls).toStrictEqual([
      ['bun', 'run', 'lint:eslint', '--max-warnings', '0', '--fix', 'src/lib/[p-s]*/**'],
      ['bun', 'run', 'lint:eslint', '--max-warnings', '0', '--fix', 'src/lib/[t-z]*/**'],
    ]);
  });

  it('runs the other part of a shard after a failed one, and gives its exit code', () => {
    const { run, calls } = recordingRun([LINT_FAILED, 0]);

    expect(lintParts(['--shard=1/3', ...OPTIONS], run)).toBe(LINT_FAILED);
    expect(calls).toHaveLength(2);
  });

  it.each([
    { given: ['--shard=0/3'], problem: '--shard=0/3 is not one of the shards 1 to 3' },
    { given: ['--shard=4/3'], problem: '--shard=4/3 is not one of the shards 1 to 3' },
    { given: ['--shard=1/0'], problem: '--shard=1/0 is not one of the shards 1 to 0' },
    { given: ['--shard=1/6'], problem: '--shard=1/6 has more shards than the 5 parts of the lint' },
    malformed('--shard='),
    malformed('--shard=2'),
    malformed('--shard=/3'),
    malformed('--shard=1/'),
    malformed('--shard=1/2/3'),
    malformed('--shard=-1/3'),
    malformed('--shard=1.5/3'),
    malformed('--shard=a/3'),
    malformed('--shard= 1/3'),
    { ...malformed('--shard'), given: ['--shard', '1/3'] },
    { given: ['--shard=1/3', '--shard=2/3'], problem: '--shard is given more than once' },
    { given: ['--shard=1/3', '--shard=1/3'], problem: '--shard is given more than once' },
  ])('refuses $given with exit code 2, lints nothing and says why', ({ given, problem }) => {
    const { run, calls } = recordingRun([]);
    const messages: string[] = [];

    const exitCode = lintParts([...given, ...OPTIONS], run, (message) => {
      messages.push(message);
    });

    expect(exitCode).toBe(ESLINT_ERROR);
    expect(calls).toStrictEqual([]);
    expect(messages).toStrictEqual([
      `${problem}. Give it once, as --shard=<n>/<total>: two whole numbers, n from 1 to total.\n`,
    ]);
  });

  it('says on the error output of the script what is wrong, with exit code 2', () => {
    const { status, stdout, stderr } = spawnSync('bun', [SCRIPT, '--shard=4/3', ...OPTIONS], {
      cwd: ROOT,
      encoding: 'utf8',
    });

    expect({ status, stdout }).toStrictEqual({ status: ESLINT_ERROR, stdout: '' });
    expect(stderr).toContain('--shard=4/3 is not one of the shards 1 to 3.');
  });
});
