/**
 * The out-of-memory kill priority of a run of scripts/with-lock.ts that locks: on Linux it
 * raises its own `oom_score_adj` before it starts anything, so that the probe of the memory
 * ceiling, the hold shell and the command inherit it, and the system, when memory runs
 * out, ends a lint or a test run before a desktop application or the program that drives
 * the agents.
 *
 * - The priority is 800: above the 200 to 300 that desktop sessions and browsers give
 *   their own processes, so that even a small lint scores above any of them, while the
 *   largest of the wrapper's commands still goes first among its own; below 1000, which
 *   means "this one before all others whatever its size".
 * - It is raised only: the current value is read first, and 800 written only when it is a
 *   whole number below 800. A Linux kernel refuses an unprivileged write that lowers it,
 *   which this never tries.
 * - A value at or above 800, a value that is not a whole number, and a file that cannot be
 *   read or written (missing, as on macOS; refused, as in some containers; a folder) change
 *   nothing and print nothing. The file is never created: a missing path stays missing.
 * - EGOSCOPE_LOCK_OOM_FILE names the file instead of `/proc/self/oom_score_adj`, for tests.
 */
import { closeSync, constants, openSync, readFileSync, writeFileSync } from 'node:fs';

type Env = Readonly<Record<string, string | undefined>>;

/** The kill priority of every run that locks. */
export const KILL_PRIORITY = 800;
const PRIORITY_FILE = '/proc/self/oom_score_adj';
const FILE_VARIABLE = 'EGOSCOPE_LOCK_OOM_FILE';
const WHOLE_NUMBER = /^-?\d+$/u;
// Open for writing and empty the file, without ever creating it.
const WRITE_EXISTING = constants.O_WRONLY | constants.O_TRUNC;

/** The file of the kill priority: the override of EGOSCOPE_LOCK_OOM_FILE, or this process's own. */
export function priorityFile(env: Env): string {
  const override = env[FILE_VARIABLE];
  return override === undefined || override === '' ? PRIORITY_FILE : override;
}

/** The value to write for the current `oom_score_adj` text: 800 when it is lower, else none. */
export function raisedPriority(current: string): number | undefined {
  const value = current.trim();
  return WHOLE_NUMBER.test(value) && Number(value) < KILL_PRIORITY ? KILL_PRIORITY : undefined;
}

/** Raises the kill priority of this process to 800, silently where it cannot or need not. */
export function raiseKillPriority(env: Env): void {
  const file = priorityFile(env);
  try {
    const raised = raisedPriority(readFileSync(file, 'utf8'));
    if (raised !== undefined) {
      const descriptor = openSync(file, WRITE_EXISTING);
      try {
        writeFileSync(descriptor, `${String(raised)}\n`);
      } finally {
        closeSync(descriptor);
      }
    }
  } catch {
    // A file that cannot be read or written leaves the priority as it is, and says nothing.
  }
}
