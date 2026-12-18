/**
 * Reports the peak memory of the ESLint process that preloads it. The heap script of
 * package.json starts ESLint as `node --import ./scripts/lint-peak.ts … eslint.js`, so every
 * whole-project lint, on CI and on a development machine, ends with the line of
 * `peakReport` (lint-heap.ts): the peak resident memory that the operating system measured
 * for the process (getrusage's `ru_maxrss`, in KiB), with a GitHub warning annotation past
 * three quarters of the heap. ESLint's worker threads run this module too, and stay silent:
 * the process's peak counts theirs.
 */
import { isMainThread } from 'node:worker_threads';

import { peakReport } from './lint-heap.ts';

if (isMainThread) {
  process.once('exit', () => {
    process.stdout.write(peakReport(process.resourceUsage().maxRSS, process.argv.slice(2)));
  });
}
