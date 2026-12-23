/**
 * When a run of scripts/with-lock.ts may start its command: the memory ceiling bounds each
 * command (scripts/memory-ceiling.ts), and this rule bounds their sum by the memory that the
 * machine has left.
 *
 * - The rule. A run whose turn lets it try a slot starts at once when it is the first of its
 *   line: no slot of that line, the two heavy ones or the commit ones, has a live holder
 *   record. Any other starts only while the available memory, less what the running commands
 *   of both lines may still take, holds what its own command is expected to take. The first
 *   of each line always starts, so that no program outside the lock can stop a line.
 * - What a command is expected to take is two thirds of its ceiling. What a running one may
 *   still take is that, less the memory that its scope holds now, and never below 0, so that
 *   a command that has just started, or a gate still in a light step, keeps its room.
 * - What it reads: `MemAvailable` of `/proc/meminfo`, the kernel's estimate of what new
 *   programs can take without swapping, which counts every program of the machine; the scope
 *   of each running command, `run-….scope`, in `/proc/<pid>/cgroup`; and the line `anon` of
 *   that scope's `memory.stat`. A usage that cannot be read counts as nothing used. Until the
 *   hold shell becomes `systemd-run`, for an instant, its pid is still in the scope of
 *   whoever started the wrapper, whose memory is not the command's: only a `run-….scope`
 *   is read.
 * - The running commands are the live records of the lock folder, `egoscope-heavy*.lock.json`
 *   and `egoscope-commit-lint-*.lock.json`, those of the older wrappers included. A commit
 *   lint is narrow, and a heavy command has the scope that scripts/command-scope.ts gives.
 * - A run waits for memory only while one of the slots it may try is free. Behind the live
 *   holder of each of them it waits for a slot, as before, and starts nothing either while
 *   the memory is short, so that a slot that frees meanwhile is not taken unmeasured.
 * - Nothing waits for memory where the probe refused the ceiling, nor where `MemAvailable`
 *   cannot be read. A run in CI and a nested run take no lock, so they never come here.
 *
 * Tests name with EGOSCOPE_LOCK_SYSTEM_ROOT a folder read in place of `/` for these files.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { commandScope } from './command-scope';
import { readHolder } from './lock-holder';
import { formatDuration } from './lock-queue';
import { ceilingFor, inGib } from './memory-ceiling';

import type { Scope } from './command-scope';
import type { Limit } from './memory-ceiling';

type Env = Readonly<Record<string, string | undefined>>;
/** A command that holds a slot of either line, with the memory it holds, 0 when unknown. */
export type RunningCommand = Readonly<{ slot: string; scope: Scope; usedBytes: number }>;
/** What the machine says at one poll: its available memory, if readable, and who runs. */
export type MemoryView = Readonly<{
  availableBytes: number | undefined;
  running: readonly RunningCommand[];
}>;
/** What a run asks for: the kind of its command, every slot of its line and the machine's memory. */
export type Need = Readonly<{
  scope: Scope;
  everySlot: readonly string[];
  installedBytes: number;
}>;
/** Why the memory does not let a run start: what is available, what is set aside and for how many. */
export type Shortage = Readonly<{
  availableBytes: number;
  reservedBytes: number;
  runningCount: number;
  neededBytes: number;
}>;
/** What a run may do at a poll: the slots it may try, and the shortage it waits out, if any. */
export type Admission = Readonly<{
  mayTry: readonly string[];
  shortage: Shortage | undefined;
}>;

const EXPECTED_THIRDS = 2;
const THIRDS = 3;
/**
 * The share of its ceiling, two thirds, that a command is expected to take: it covers every measured
 * peak, 4.9 GiB for the whole-project lint, 64% of its ceiling, and 1.9 to 2 GB for a
 * pre-commit or narrow lint, under half of its ceiling.
 */
const EXPECTED_SHARE = EXPECTED_THIRDS / THIRDS;
const BYTES_PER_KIB = 1024;
const ROOT_VARIABLE = 'EGOSCOPE_LOCK_SYSTEM_ROOT';
const SYSTEM_ROOT = '/';
const RECORD_EXTENSION = '.json';
const HEAVY_RECORD = /^egoscope-heavy.*\.lock\.json$/u;
const COMMIT_RECORD = /^egoscope-commit-lint-.*\.lock\.json$/u;
const AVAILABLE_LINE = /^MemAvailable:\s+(?<kib>\d+) kB$/mu;
// The line of cgroup v2, when it names a scope of `systemd-run`.
const SCOPE_LINE = /^0::(?<scope>\/.*\/run-[^/]+\.scope)$/mu;
const ANON_LINE = /^anon (?<bytes>\d+)$/mu;

/** The memory that a command of kind `scope` is expected to take, in bytes. */
export function expectedBytes(scope: Scope, installedBytes: number): number {
  return Math.floor(ceilingFor(scope, installedBytes).bytes * EXPECTED_SHARE);
}

/** The memory that a running command may still take: what is expected of it, less what it holds. */
export function stillToTake({ scope, usedBytes }: RunningCommand, installedBytes: number): number {
  return Math.max(0, expectedBytes(scope, installedBytes) - usedBytes);
}

/**
 * Why a run that asks for `need` may not start its command with what `view` says of the
 * machine, or nothing when it may: it is the first of its line, there is room, or the
 * available memory cannot be read.
 *
 * Two limits, which this rule states and does not cure. Two runs that decide in the same
 * instant, before either has written its record, can each miss the other: one start too
 * many, within the slots of the lines. And the first of a line starts even while extra
 * lints of the other line run: the sum can pass the room until they end, about a minute.
 */
export function shortageOf(need: Need, view: MemoryView): Shortage | undefined {
  const { availableBytes, running } = view;
  const isFirstOfLine = running.every(({ slot }) => !need.everySlot.includes(slot));
  if (isFirstOfLine || availableBytes === undefined) {
    return undefined;
  }
  const reservedBytes = running.reduce(
    (sum, command) => sum + stillToTake(command, need.installedBytes),
    0,
  );
  const neededBytes = expectedBytes(need.scope, need.installedBytes);
  return availableBytes - reservedBytes >= neededBytes
    ? undefined
    : { availableBytes, reservedBytes, runningCount: running.length, neededBytes };
}

/**
 * What a run may do at a poll whose turn lets it try the slots `mayTry`: try them, or none
 * while the memory is short, and then the shortage it waits out when one of them is free.
 */
export function admit(mayTry: readonly string[], need: Need, view: MemoryView): Admission {
  const shortage = shortageOf(need, view);
  if (shortage === undefined) {
    return { mayTry, shortage };
  }
  const held = new Set(view.running.map(({ slot }) => slot));
  const hasFreeSlot = mayTry.some((slot) => !held.has(slot));
  return { mayTry: [], shortage: hasFreeSlot ? shortage : undefined };
}

/** The folder of the system's files: the override of EGOSCOPE_LOCK_SYSTEM_ROOT, or `/`. */
export function systemRoot(env: Env): string {
  const override = env[ROOT_VARIABLE];
  return override === undefined || override === '' ? SYSTEM_ROOT : override;
}

/** What the group `name` of `pattern` finds in the file `file`, if it is there and matches. */
function find(file: string, pattern: RegExp, name: string): string | undefined {
  try {
    return pattern.exec(readFileSync(file, 'utf8'))?.groups?.[name];
  } catch {
    return undefined;
  }
}

/** The available memory of the machine, in bytes, if `/proc/meminfo` under `root` gives it. */
export function readAvailable(root: string): number | undefined {
  const kib = find(path.join(root, 'proc/meminfo'), AVAILABLE_LINE, 'kib');
  return kib === undefined ? undefined : Number(kib) * BYTES_PER_KIB;
}

/** The memory that the scope of process `pid` holds, in bytes: 0 when it cannot be read. */
export function readUsage(root: string, pid: number): number {
  const scope = find(path.join(root, 'proc', String(pid), 'cgroup'), SCOPE_LINE, 'scope');
  if (scope === undefined) {
    return 0;
  }
  const stat = path.join(root, 'sys/fs/cgroup', scope, 'memory.stat');
  return Number(find(stat, ANON_LINE, 'bytes') ?? 0);
}

/** The names of the files of `folder`, none when it cannot be read. */
function namesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/** The command that the file `file` records, if it is the record of a slot with a live holder. */
function readCommand(file: string, root: string): RunningCommand | undefined {
  const name = path.basename(file);
  const isCommitLint = COMMIT_RECORD.test(name);
  const holder = isCommitLint || HEAVY_RECORD.test(name) ? readHolder(file) : undefined;
  if (holder === undefined) {
    return undefined;
  }
  const scope = isCommitLint ? 'narrow' : commandScope(holder.command.split(' '), holder.cwd);
  const slot = path.basename(name, RECORD_EXTENSION);
  return { slot, scope, usedBytes: readUsage(root, holder.pid) };
}

/** The commands that hold a slot of either line in the lock folder `folder`, with their memory. */
export function readRunning(folder: string, root: string): RunningCommand[] {
  return namesIn(folder)
    .map((name) => readCommand(path.join(folder, name), root))
    .filter((command) => command !== undefined);
}

/**
 * How a run under `limit` asks, at each poll, which of the slots that its turn lets it try
 * it may try with the memory there is: all of them where the system grants no ceiling.
 */
export function admissionOf(
  limit: Limit,
  need: Need & Readonly<{ folder: string }>,
  env: Env,
): (mayTry: readonly string[]) => Admission {
  const root = systemRoot(env);
  return (mayTry) =>
    limit.probe.ok
      ? admit(mayTry, need, {
          availableBytes: readAvailable(root),
          running: readRunning(need.folder, root),
        })
      : { mayTry, shortage: undefined };
}

/** What a run that waits for memory says, once it has waited `waitedMs`. */
export function describeShortage(shortage: Shortage, waitedMs: number): string {
  const { availableBytes, reservedBytes, runningCount, neededBytes } = shortage;
  const commands =
    runningCount === 1 ? '1 running command' : `${String(runningCount)} running commands`;
  return `[lock] Waiting for memory: ${inGib(availableBytes)} available, less ${inGib(reservedBytes)} that ${commands} may still take, and this command needs ${inGib(neededBytes)}; waited ${formatDuration(waitedMs)} so far. It starts once there is room, or once no other command of its line runs.`;
}

/** The memory that a shortage leaves to a new command, in bytes, never below 0. */
export function leftBytes({ availableBytes, reservedBytes }: Shortage): number {
  return Math.max(0, availableBytes - reservedBytes);
}
