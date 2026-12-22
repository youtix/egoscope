// Runs Node children that preload lint-peak.ts as the heap script does, and reads the line
// that each prints when it ends: the peak that the operating system measured for it.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const PRELOAD = path.join(import.meta.dirname, 'lint-peak.ts');
// What the heap script passes Node after its options: ESLint's entry file and its arguments.
const ESLINT_RUN = ['node_modules/eslint/bin/eslint.js', '--max-warnings', '0', '.'];
const MIB = 1024 * 1024;
const KIB_PER_MIB = 1024;
// The memory that the child fills, so that it is resident, and the most that Node itself
// adds to it: a bare Node process holds well under 128 MiB.
const ALLOCATED_MIB = 256;
const NODE_ITSELF_MIB = 128;
// The exit code that the child sets, which the preload must pass on.
const CHILD_EXIT_CODE = 3;
// Each test starts Node a few times, a second or so each.
const NODE_CHILDREN_TIMEOUT_MS = 30_000;
const PEAK =
  /^Lint peak memory: (\d+) KiB \(\d+\.\d{2} GiB\), \d+% of the heap of 8192 MiB, in eslint --max-warnings 0 \.\n$/u;

/** Runs `code` in a Node child that preloads lint-peak.ts, as ESLint with ESLINT_RUN. */
function runPreloaded(code: string): { status: number | null; stdout: string } {
  const result = spawnSync(
    process.execPath,
    ['--import', PRELOAD, '--eval', code, '--', ...ESLINT_RUN],
    { encoding: 'utf8' },
  );
  return { status: result.status, stdout: result.stdout };
}

describe('the peak of an ESLint process', { timeout: NODE_CHILDREN_TIMEOUT_MS }, () => {
  it('prints the peak resident memory of a child that fills a known amount, with its arguments', () => {
    const { status, stdout } = runPreloaded(
      `globalThis.kept = Buffer.alloc(${String(ALLOCATED_MIB * MIB)}, 1);`,
    );

    expect(status).toBe(0);
    expect(stdout).toMatch(PEAK);
    const peakKib = Number(PEAK.exec(stdout)?.[1]);
    expect(peakKib).toBeGreaterThan(ALLOCATED_MIB * KIB_PER_MIB);
    expect(peakKib).toBeLessThan((ALLOCATED_MIB + NODE_ITSELF_MIB) * KIB_PER_MIB);
  });

  it('prints it once when the process ends, past its worker threads, and keeps its exit code', () => {
    const { status, stdout } = runPreloaded(
      [
        "const { Worker } = require('node:worker_threads');",
        "new Worker(new URL('data:text/javascript,setTimeout(() => {}, 100)'));",
        `process.exitCode = ${String(CHILD_EXIT_CODE)};`,
      ].join(' '),
    );

    expect(status).toBe(CHILD_EXIT_CODE);
    expect(stdout).toMatch(PEAK);
  });
});
