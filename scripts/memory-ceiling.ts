/**
 * The memory ceiling under which scripts/with-lock.ts starts its command once it holds
 * its slot, so that a command that runs away is ended alone by the system instead of
 * filling the memory of the machine.
 *
 * - A whole-project command may take half of the installed memory, a narrow one a
 *   quarter, whichever slot it takes, and a commit lint a quarter too, all without swap,
 *   so that a runaway ends at once instead of stalling the machine in swap. The ceiling
 *   bounds each command; the number of slots bounds how many run: one
 *   whole-project and one narrow command, or two narrow ones, beside one commit lint per
 *   5 GiB of installed memory (scripts/commit-lint-line.ts). What fits is what they
 *   measure, not what their ceilings add up to: a whole-project run peaks at about 4.3
 *   GiB, a narrow lint at about 1.15 GiB and a commit lint at about 1.9 GB, so on a
 *   machine of 16 GB the two heavy slots and three commit lints leave about 4 GB to the
 *   rest. No variable switches the ceiling off or raises it: a command that passes it is
 *   a defect to find.
 * - The command starts as `systemd-run --user --scope … -- <command>`, in place: it keeps
 *   its process, its descriptors, its output and its exit status. With `OOMPolicy=kill`,
 *   the kernel ends the whole scope with SIGKILL as soon as it kills one of its processes.
 * - Node sizes the V8 heap of a process from the `memory.max` of its scope instead of the
 *   installed memory: on a machine of 16 GB, 2,096 MiB under the half and 2,017 MiB under
 *   the quarter, instead of 4,144 MiB without a ceiling, and a whole-project ESLint run
 *   runs out of 2,096 MiB. So the command starts with a `NODE_OPTIONS` that gives each
 *   Node process the heap it has there without a ceiling, `--max-old-space-size=4096`, or
 *   the whole ceiling where that is smaller: the ceiling, not the heap, bounds the command.
 *   The caller's own `NODE_OPTIONS` come after, so that a heap it sets wins, and a command
 *   that sets its own heap on Node's command line, as `lint:eslint` does with 8,192 MiB,
 *   keeps it, since Node reads that line after `NODE_OPTIONS`: the ceiling still bounds it.
 * - A probe, the same scope around `true`, finds once per run whether the system grants
 *   the ceiling: macOS, a container and a CI runner without a user manager do not, nor
 *   a systemd older than 243, which refuses `OOMPolicy=`, and the command runs there
 *   without one. `systemd-run` is found on the PATH, so that a test can put a fake first.
 */
import { spawnSync } from 'node:child_process';
import { totalmem } from 'node:os';

import type { Scope } from './command-scope';
import type { SpawnSyncReturns } from 'node:child_process';

/** A share of the installed memory, and how a line writes it. */
type Share = Readonly<{ fraction: number; words: string }>;
/** The ceiling of one run, in bytes, and the share it comes from. */
export type Ceiling = Readonly<{ bytes: number; share: Share }>;
/** What the probe found: the ceiling is granted, or why not, and whether the program is missing. */
export type Probe = Readonly<{ ok: true } | { ok: false; error: string; missing: boolean }>;
/** The ceiling of a run and whether the system grants it. */
export type Limit = Readonly<{ ceiling: Ceiling; probe: Probe }>;
/** What a `spawnSync` of the probe returns, as far as its reading needs. */
export type ProbeRun = Pick<SpawnSyncReturns<string>, 'status' | 'signal' | 'stderr' | 'error'>;

const HALF = 0.5;
const QUARTER = 0.25;
/** The share of a whole-project command, which holds slot 1. */
const WHOLE_PROJECT_SHARE: Share = { fraction: HALF, words: 'half' };
/** The share of a narrow command, which runs beside a whole-project one or another narrow one. */
const NARROW_SHARE: Share = { fraction: QUARTER, words: 'a quarter' };
const SHARES: Readonly<Record<Scope, Share>> = {
  'whole-project': WHOLE_PROJECT_SHARE,
  narrow: NARROW_SHARE,
};
/** How long the probe may take: `systemd-run` answers in about 60 ms. */
const PROBE_TIMEOUT_MS = 5000;
const MS_PER_SECOND = 1000;
const GIB_EXPONENT = 30;
const BYTES_PER_GIB = 2 ** GIB_EXPONENT;
const MIB_EXPONENT = 20;
const BYTES_PER_MIB = 2 ** MIB_EXPONENT;
/**
 * The largest V8 heap, in MiB, that Node gives a process by itself on a 64-bit machine,
 * as on the build machine without a ceiling.
 */
const LARGEST_NODE_HEAP_MIB = 4096;
// A line writes a ceiling in GiB with two decimals, such as 7.69.
const GIB_DECIMALS = 2;
const SCOPE_PROGRAM = 'systemd-run';
const NODE_OPTIONS = 'NODE_OPTIONS';

/** The ceiling of a command of kind `scope` on a machine with `installedBytes` of memory. */
export function ceilingFor(scope: Scope, installedBytes: number): Ceiling {
  const share = SHARES[scope];
  return { bytes: Math.floor(installedBytes * share.fraction), share };
}

/**
 * The V8 heap, in MiB, of each Node process of a command under `ceiling`: the heap it
 * has without a ceiling, or the whole ceiling where that is smaller.
 */
export function heapFor({ bytes }: Ceiling): number {
  return Math.min(Math.floor(bytes / BYTES_PER_MIB), LARGEST_NODE_HEAP_MIB);
}

/**
 * The arguments of `systemd-run` that start a command in a scope bounded by `ceiling`,
 * with the variables of `settings` (`-E NAME=value` each) set for it.
 */
const scopeFlags = ({ bytes }: Ceiling, settings: readonly string[]): string[] => [
  '--user',
  '--scope',
  '-q',
  '-p',
  `MemoryMax=${String(bytes)}`,
  '-p',
  'MemorySwapMax=0',
  '-p',
  'OOMPolicy=kill',
  ...settings,
  '--',
];

/** The `NODE_OPTIONS` of a command under `ceiling`: its heap, then the caller's own options. */
function nodeOptionsFor(ceiling: Ceiling, callerOptions: string | undefined): string {
  const heap = `--max-old-space-size=${String(heapFor(ceiling))}`;
  return callerOptions === undefined || callerOptions === '' ? heap : `${heap} ${callerOptions}`;
}

/** The variables of a scope under `ceiling` (`-E NAME=value` each): the Node options. */
const settingsFor = (ceiling: Ceiling, callerOptions: string | undefined): string[] => [
  '-E',
  `${NODE_OPTIONS}=${nodeOptionsFor(ceiling, callerOptions)}`,
];

const errorCode = (error: Error): unknown => ('code' in error ? error.code : undefined);

const refused = (error: string): Probe => ({ ok: false, error, missing: false });

/** Reads what the probe's `systemd-run` answered, without ever throwing. */
export function readProbe(run: ProbeRun): Probe {
  const { error, signal, status } = run;
  if (error !== undefined && errorCode(error) === 'ENOENT') {
    return { ok: false, error: `${SCOPE_PROGRAM} is missing`, missing: true };
  }
  if (error !== undefined && errorCode(error) === 'ETIMEDOUT') {
    const seconds = PROBE_TIMEOUT_MS / MS_PER_SECOND;
    return refused(`${SCOPE_PROGRAM} gave no answer within ${String(seconds)} seconds`);
  }
  if (error !== undefined) {
    return refused(`${SCOPE_PROGRAM} cannot start: ${error.message}`);
  }
  if (signal !== null) {
    return refused(`${SCOPE_PROGRAM} was ended by ${signal}`);
  }
  if (status !== 0) {
    const [firstLine = ''] = run.stderr.split('\n', 1);
    const detail = firstLine === '' ? '' : `: ${firstLine}`;
    return refused(`${SCOPE_PROGRAM} ended with status ${String(status)}${detail}`);
  }
  return { ok: true };
}

/**
 * The command line to start: the command in its scope, with the heap of its Node
 * processes before the caller's own `callerOptions`, when the probe granted the ceiling.
 * The caller passes its `NODE_OPTIONS` in: this module reads no environment.
 */
export function commandLine(
  limit: Limit,
  command: readonly string[],
  callerOptions: string | undefined,
): string[] {
  if (!limit.probe.ok) {
    return [...command];
  }
  const settings = settingsFor(limit.ceiling, callerOptions);
  return [SCOPE_PROGRAM, ...scopeFlags(limit.ceiling, settings), ...command];
}

/** Writes a ceiling's bytes in GiB, such as "7.69 GiB". */
const inGib = ({ bytes }: Ceiling): string =>
  `${(bytes / BYTES_PER_GIB).toFixed(GIB_DECIMALS)} GiB`;

/** Writes a ceiling's share, such as "half of the installed memory, without swap". */
const shareOf = ({ share }: Ceiling): string =>
  `${share.words} of the installed memory, without swap`;

/**
 * The line that a run prints about its ceiling, if any: the ceiling only when asked
 * (`isAsked`); its absence always where `systemd-run` exists, since a ceiling was
 * expected there, and only when asked where it is missing, as in CI.
 */
export function noticeFor({ ceiling, probe }: Limit, isAsked: boolean): string | undefined {
  if (probe.ok) {
    return isAsked ? `[lock] Memory ceiling: ${inGib(ceiling)}, ${shareOf(ceiling)}.` : undefined;
  }
  return isAsked || !probe.missing
    ? `[lock] No memory ceiling here (${probe.error}): running the command without one.`
    : undefined;
}

/** The line for a command that ended by SIGKILL: none when it ran without a ceiling. */
export function killNotice({ ceiling, probe }: Limit): string | undefined {
  return probe.ok
    ? `[lock] The command was ended by SIGKILL under its memory ceiling of ${inGib(ceiling)} (${shareOf(ceiling)}): the system ends a command that passes its ceiling, and nothing else. Find what grows, such as an endless read or a copy per test; never raise the ceiling.`
    : undefined;
}

/**
 * Finds by a real probe whether the system bounds a command of kind `scope` by its
 * ceiling, prints the line that the run calls for, and returns the run's limit.
 */
export function startCeiling(scope: Scope, isAsked: boolean): Limit {
  const ceiling = ceilingFor(scope, totalmem());
  // The scope arguments of the command, so that a refusal of any of them falls back.
  const flags = scopeFlags(ceiling, settingsFor(ceiling, undefined));
  const run = spawnSync(SCOPE_PROGRAM, [...flags, 'true'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
  });
  const limit = { ceiling, probe: readProbe(run) };
  const notice = noticeFor(limit, isAsked);
  if (notice !== undefined) {
    console.error(notice);
  }
  return limit;
}
