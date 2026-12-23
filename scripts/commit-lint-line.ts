/**
 * The commit lint, a class of runs of scripts/with-lock.ts of its own: the ESLint run of
 * the pre-commit hook, `bun scripts/with-lock.ts --commit-lint <command> [arguments...]`.
 * It loads the whole typed program, 0.9 to 1.9 GB for 50 to 90 seconds, and agents
 * commit often, so it takes turns too, but never behind the heavy scripts.
 *
 * - The class is who waits, a commit, not what runs: the flag names it, as the first
 *   argument only, since a person runs the same ESLint command by hand as a narrow one.
 * - Its slots are `egoscope-commit-lint-1.lock` to `egoscope-commit-lint-<n>.lock` in the
 *   shared git directory, each with its holder record, and its line the folder
 *   `egoscope-commit-lint-queue` beside them, with the tickets, the frozen delay and the
 *   arrival rule of the heavy line (scripts/lock-queue.ts). Every ticket names every
 *   commit slot, tried from slot 1 up. It never reads, waits for or holds a heavy slot or
 *   the heavy line, and no heavy run reads its files, so neither class waits for the other.
 * - There are `n` slots, one per 5 GiB of installed memory and at least one, three on a
 *   machine of 16 GB, so that every worktree of the machine counts the same number;
 *   EGOSCOPE_LOCK_COMMIT_SLOTS, a positive whole number, overrides it for tests.
 * - Each lint runs under the ceiling of a narrow command, whatever its command line. The
 *   first of the line starts whatever the memory, so that commits never stop, and another
 *   one only while the machine has room for it (scripts/memory-admission.ts), so that fewer
 *   lints than slots may run at once.
 * - A waiter gives up once it has waited 300 seconds, for its slot and for memory together,
 *   on its own clock alone, or the seconds of EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS: it leaves
 *   the line, never runs the lint, and ends with status 75 (`EX_TEMPFAIL`: try again) and
 *   one sentence, which says whether a slot or memory was missing, so that the commit fails
 *   with a reason instead of being killed with none. The line deletes a ticket that has not
 *   polled within that limit.
 * - Its waiting message names each holder by its worktree, pid and time held, never by
 *   its command, which carries every staged path.
 *
 * This module reads no clock: the caller passes its times in.
 */
import { formatDuration } from './lock-queue';
import { leftBytes } from './memory-admission';
import { inGib } from './memory-ceiling';

import type { Scope } from './command-scope';
import type { Delays, SlotState, Ticket } from './lock-queue';
import type { Shortage } from './memory-admission';

type Env = Readonly<Record<string, string | undefined>>;
/** A result that is either `T` or the line that says what is wrong. */
type Failing<T> = Readonly<({ ok: true } & T) | { ok: false; error: string }>;
/**
 * The times of a wait: now, its start and its limit, in milliseconds, and the shortage of
 * memory that its last poll found, if the run waits for memory.
 */
type Timing = Readonly<{
  now: number;
  waitStart: number;
  limitMs: number;
  shortage?: Shortage | undefined;
}>;
/** What to tell a waiter at a poll, and whether it gives up. */
type Verdict = Readonly<{ giveUp: boolean; message: string }>;
/** How the runs of one class wait in their line. */
export type LineRule = Readonly<{
  /** The value of EGOSCOPE_LOCK_HELD that the hold shells of its slots give the command. */
  held: string;
  /** What to tell a waiter at a poll, and whether it gives up. */
  check: (slots: readonly SlotState[], ahead: readonly Ticket[], timing: Timing) => Verdict;
  /** The run's status when it gives up. */
  giveUpStatus: number;
}>;
/**
 * The line of a class: the slots that a run may take, in its order of trial, every slot of
 * the line, the folder of its tickets, the kind of ceiling of its command, its delays and
 * its rule.
 */
export type Line = Readonly<{
  slots: readonly string[];
  everySlot: readonly string[];
  queue: string;
  scope: Scope;
  delays: Delays;
  rule: LineRule;
}>;

/** The first argument of the wrapper that names the class. */
export const COMMIT_LINT_FLAG = '--commit-lint';
/** The value of EGOSCOPE_LOCK_HELD inside a commit slot, under which a commit lint runs directly. */
export const COMMIT_LINT_HELD = 'commit-lint';
const COMMIT_QUEUE = 'egoscope-commit-lint-queue';
const GIB_EXPONENT = 30;
const BYTES_PER_GIB = 2 ** GIB_EXPONENT;
const GIB_PER_SLOT = 5;
/** The installed memory that each commit slot stands for: 5 GiB. */
const COMMIT_LINT_BYTES_PER_SLOT = GIB_PER_SLOT * BYTES_PER_GIB;
/** How long a commit lint waits for a slot before the commit fails. */
const COMMIT_LINT_WAIT_LIMIT_SECONDS = 300;
/** The status of a commit lint that gave up: `EX_TEMPFAIL` of `sysexits.h`, try again. */
const EXIT_BUSY = 75;
const MS_PER_SECOND = 1000;
const SLOTS_VARIABLE = 'EGOSCOPE_LOCK_COMMIT_SLOTS';
const WAIT_VARIABLE = 'EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS';
const WHOLE_NUMBER = /^[1-9]\d*$/u;

/** The number of commit slots of a machine with `installedBytes` of memory. */
export function commitSlotCount(installedBytes: number): number {
  return Math.max(1, Math.floor(installedBytes / COMMIT_LINT_BYTES_PER_SLOT));
}

/** The names of the lock files of `count` commit slots, slot 1 first. */
const commitSlots = (count: number): string[] =>
  Array.from({ length: count }, (_slot, index) => `egoscope-commit-lint-${String(index + 1)}.lock`);

/**
 * The number of commit slots: the override of EGOSCOPE_LOCK_COMMIT_SLOTS when it is set,
 * or the count of `installedBytes`; an override that is not a positive whole number is
 * refused.
 */
export function readSlotCount(env: Env, installedBytes: number): Failing<{ count: number }> {
  const value = env[SLOTS_VARIABLE];
  if (value === undefined) {
    return { ok: true, count: commitSlotCount(installedBytes) };
  }
  return WHOLE_NUMBER.test(value)
    ? { ok: true, count: Number(value) }
    : {
        ok: false,
        error: `[lock] ${SLOTS_VARIABLE} must be a positive whole number, not "${value}".`,
      };
}

/** The wait limit in milliseconds: 300 seconds, or the positive seconds of the override. */
export function readWaitLimit(env: Env): Failing<{ ms: number }> {
  const seconds = Number(env[WAIT_VARIABLE] ?? COMMIT_LINT_WAIT_LIMIT_SECONDS);
  return Number.isFinite(seconds) && seconds > 0
    ? { ok: true, ms: seconds * MS_PER_SECOND }
    : {
        ok: false,
        error: `[lock] ${WAIT_VARIABLE} must be a positive number of seconds, not "${String(env[WAIT_VARIABLE])}".`,
      };
}

/** Names the holder of a commit slot by its worktree, pid and time held, if it is known. */
function describeHolder({ holder, unknownSince, lockPath }: SlotState, now: number): string[] {
  if (holder !== undefined) {
    return [
      `${holder.cwd} (pid ${String(holder.pid)}) for ${formatDuration(now - holder.startedAt)}`,
    ];
  }
  return unknownSince === undefined
    ? []
    : [`a process that an earlier lint left running (find it with \`fuser -v ${lockPath}\`)`];
}

/** What a commit lint says when it gives up: what the machine lacks, memory or a slot. */
function giveUpMessage(count: number, limitMs: number, shortage: Shortage | undefined): string {
  const waited = `this commit's lint waited more than ${formatDuration(limitMs)}`;
  const [state, reason] =
    shortage === undefined
      ? ['busy', `for a commit lint slot (${String(count)} on this machine)`]
      : [
          'short of memory',
          `and needs ${inGib(shortage.neededBytes)}, with ${inGib(leftBytes(shortage))} left`,
        ];
  return `[lock] The machine is ${state}: ${waited} ${reason}, so nothing was committed; commit again in a few minutes.`;
}

/**
 * The rule of the commit line on a machine of `count` commit slots: a waiter names the
 * holders it knows of and its place, and gives up once its own wait, for its slot and for
 * memory together, passes the limit.
 */
export function commitRule(count: number): LineRule {
  const slots = count === 1 ? '1 slot' : `${String(count)} slots`;
  const check: LineRule['check'] = (states, ahead, { now, waitStart, limitMs, shortage }) => {
    if (now - waitStart > limitMs) {
      return { giveUp: true, message: giveUpMessage(count, limitMs, shortage) };
    }
    const holders = states.flatMap((state) => describeHolder(state, now));
    const held = holders.length === 0 ? '' : `, held by ${holders.join(', and by ')}`;
    const place = ahead.length === 0 ? '' : `number ${String(ahead.length + 1)} in line, `;
    return {
      giveUp: false,
      message: `[lock] Waiting for a commit lint slot${held}; ${place}waited ${formatDuration(now - waitStart)} so far. Commit lints take turns across worktrees on ${slots} of their own, beside the heavy scripts.`,
    };
  };
  return { held: COMMIT_LINT_HELD, check, giveUpStatus: EXIT_BUSY };
}

/**
 * The line of a commit lint on a machine with `installedBytes` of memory, with the frozen
 * delay of `delays` and its own wait limit, or the line that says which variable is wrong.
 */
export function commitLine(
  env: Env,
  installedBytes: number,
  delays: Delays,
): Failing<{ line: Line }> {
  const slots = readSlotCount(env, installedBytes);
  if (!slots.ok) {
    return slots;
  }
  const wait = readWaitLimit(env);
  if (!wait.ok) {
    return wait;
  }
  const everySlot = commitSlots(slots.count);
  return {
    ok: true,
    line: {
      slots: everySlot,
      everySlot,
      queue: COMMIT_QUEUE,
      scope: 'narrow',
      delays: { ...delays, limitMs: wait.ms },
      rule: commitRule(slots.count),
    },
  };
}
