/**
 * The process helpers of the tests of the lock wrapper, scripts/with-lock.ts. They start
 * the wrapper as a process of its own, outside CI, on a lock folder that belongs to one
 * test, so that no test touches the real machine-wide lock, with a fake `systemd-run`
 * first on its PATH, so that no test depends on the memory ceiling of the machine, and on a
 * system folder of its own with ample memory, so that none depends on the machine's load. They
 * wait for what can be observed of it: the slots that runs hold and what the wrapper says.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { beforeAll, onTestFinished } from 'vitest';

import { parseTicket } from './lock-queue';

import type { Ticket } from './lock-queue';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export const SCRIPT = path.join(import.meta.dirname, 'with-lock.ts');
export const LOCK = 'egoscope-heavy.lock';
export const LOCK_2 = 'egoscope-heavy-2.lock';
// How long `until` waits before it looks again.
const UNTIL_POLL_MS = 50;
// The mode of a stand-in program: executable.
const EXECUTABLE = 0o755;
/** The folder of the heavy line, beside the lock files. */
export const QUEUE = 'egoscope-heavy-queue';
/** The first two slots of the commit lints, and the folder of their line. */
export const COMMIT_LOCK = 'egoscope-commit-lint-1.lock';
export const COMMIT_LOCK_2 = 'egoscope-commit-lint-2.lock';
export const COMMIT_QUEUE = 'egoscope-commit-lint-queue';
/** The kill priority that the fresh file of each run holds, below the wrapper's. */
const START_PRIORITY = '0\n';
// Where the state letter of /proc/<pid>/stat starts, after the command name's parenthesis.
const STATE_OFFSET = 2;
// The state letters of a process stopped by a signal, and of one that ended unreaped.
const STOPPED = 'T';
const ENDED = 'Z';
// How long the slow fake `systemd-run` stays silent: one second past the probe's limit
// of 5 seconds (PROBE_TIMEOUT_MS of memory-ceiling.ts), so that without that limit the
// probe is granted and the test of the limit fails instead of waiting.
const SLOW_SCOPE_SECONDS = 6;
// The available memory that a run finds unless its test says otherwise, as a multiple of
// the installed memory: more than the runs of any test can set aside.
const AMPLE_MEMORY = 4;
const BYTES_PER_KIB = 1024;
/**
 * The fake `systemd-run` of every run, in a folder of its own whose `calls` and
 * `priorities` files it writes to. It records its arguments as one line, and the kill
 * priority that it was started with, the content of the run's EGOSCOPE_LOCK_OOM_FILE
 * (empty when it cannot be read), as another. Then, as the real one does, it sets the
 * variables of its `-E` arguments, looks the program up and starts the command in place,
 * or refuses as a machine without a user manager does when the run's environment has
 * EGOSCOPE_TEST_SCOPE=refused. With
 * EGOSCOPE_TEST_SCOPE=slow it answers nothing for SLOW_SCOPE_SECONDS, then grants: it
 * becomes `sleep` in place, so that the probe's time limit ends it and no orphan keeps
 * its error output open.
 */
const fakeScope = (calls: string, priorities: string): string =>
  [
    '#!/bin/sh',
    String.raw`printf '%s\n' "$*" >> '${calls}'`,
    String.raw`printf '%s\n' "$(cat "$EGOSCOPE_LOCK_OOM_FILE" 2> /dev/null)" >> '${priorities}'`,
    'if [ "$EGOSCOPE_TEST_SCOPE" = slow ]; then',
    `  exec sleep ${String(SLOW_SCOPE_SECONDS)}`,
    'fi',
    'if [ "$EGOSCOPE_TEST_SCOPE" = refused ]; then',
    '  echo "Failed to connect to bus: No medium found" >&2',
    '  exit 1',
    'fi',
    'while [ $# -gt 0 ] && [ "$1" != -- ]; do',
    '  if [ "$1" = -E ]; then export "$2"; shift; fi',
    '  shift',
    'done',
    'shift',
    'if ! command -v "$1" > /dev/null; then',
    '  echo "Failed to find executable $1: No such file or directory" >&2',
    '  exit 1',
    'fi',
    'exec "$@"',
  ].join('\n');

type Child = ChildProcessWithoutNullStreams;
type Env = Readonly<Record<string, string>>;
type Outcome = Readonly<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  endedAt: number;
  /** The arguments of each start of the fake `systemd-run`, one line each. */
  calls: readonly string[];
  /** The kill priority that each start of the fake `systemd-run` saw, one line each. */
  priorities: readonly string[];
}>;
type Run = Readonly<{
  child: Child;
  stderr: () => string;
  /** The arguments of each start of the fake `systemd-run` so far, one line each. */
  calls: () => readonly string[];
  /** Settles when the wrapper process ends, while its command may still write output. */
  exited: Promise<unknown>;
  /** Settles once the output is complete: the wrapper and its command have both ended. */
  outcome: Promise<Outcome>;
}>;

/** A whole-project command: `script` in a shell, with `args` as its `$1`, `$2`… */
export const whole = (script: string, ...args: string[]): string[] => [
  'sh',
  '-c',
  script,
  'sh',
  ...args,
];

/** A fresh lock folder for one test, so tests never touch the real machine-wide lock. */
export function lockFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-lock-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

/**
 * Makes `availableBytes`, rounded down to a KiB, the available memory that a run reads under
 * the system folder `root`: written whole, by a rename, so that no poll reads half a file.
 */
export function setAvailable(root: string, availableBytes: number): void {
  const file = path.join(root, 'proc', 'meminfo');
  const kib = Math.floor(availableBytes / BYTES_PER_KIB);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `MemTotal: 1 kB\nMemAvailable:   ${String(kib)} kB\n`);
  renameSync(`${file}.tmp`, file);
}

/**
 * A fresh folder that a run reads in place of `/` for the memory of the machine, removed
 * when the test ends, with `availableBytes` available, or empty when it is undefined.
 */
export function systemFolder(availableBytes: number | undefined): string {
  const root = mkdtempSync(path.join(tmpdir(), 'egoscope-system-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  if (availableBytes !== undefined) {
    setAvailable(root, availableBytes);
  }
  return root;
}

/** The lines of the file `file`, none when it is missing. */
const linesOf = (file: string): readonly string[] =>
  existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];

/**
 * Writes the fake `systemd-run` of one run in a fresh folder, outside the lock folder and
 * removed when the test ends, with a file of the kill priority beside it, so that no run
 * raises the real one; returns that folder, the file and the readers of its records.
 */
function scopeFolder(): Readonly<{
  bin: string;
  oomFile: string;
  calls: () => readonly string[];
  priorities: () => readonly string[];
}> {
  const bin = mkdtempSync(path.join(tmpdir(), 'egoscope-systemd-run-'));
  onTestFinished(() => {
    rmSync(bin, { recursive: true, force: true });
  });
  const [calls, priorities] = [path.join(bin, 'calls'), path.join(bin, 'priorities')];
  writeFileSync(path.join(bin, 'systemd-run'), `${fakeScope(calls, priorities)}\n`, {
    mode: EXECUTABLE,
  });
  const oomFile = path.join(bin, 'oom_score_adj');
  writeFileSync(oomFile, START_PRIORITY);
  return {
    bin,
    oomFile,
    calls: () => linesOf(calls),
    priorities: () => linesOf(priorities),
  };
}

/**
 * Starts the script outside CI and outside any held lock, with `extra` variables, ample
 * memory unless they name another system folder, and the fake `systemd-run` first on its
 * PATH, before the PATH that `extra` may give.
 */
export function start(args: readonly string[], folder: string, extra: Env = {}): Run {
  const scope = scopeFolder();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: undefined,
    EGOSCOPE_LOCK_HELD: undefined,
    EGOSCOPE_LOCK_VERBOSE: undefined,
    EGOSCOPE_LOCK_COMMIT_SLOTS: undefined,
    EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS: undefined,
    EGOSCOPE_TEST_SCOPE: undefined,
    NODE_OPTIONS: undefined,
    EGOSCOPE_LOCK_DIR: folder,
    EGOSCOPE_LOCK_OOM_FILE: scope.oomFile,
    EGOSCOPE_LOCK_SYSTEM_ROOT: systemFolder(AMPLE_MEMORY * totalmem()),
    ...extra,
    PATH: `${scope.bin}:${extra['PATH'] ?? process.env['PATH'] ?? ''}`,
  };
  const child = spawn('bun', [SCRIPT, ...args], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise((resolve) => {
    child.on('exit', resolve);
  });
  const outcome = new Promise<Outcome>((resolve) => {
    child.on('close', (code, signal) => {
      const endedAt = performance.now();
      const [calls, priorities] = [scope.calls(), scope.priorities()];
      resolve({ code, signal, stdout, stderr, endedAt, calls, priorities });
    });
  });
  return { child, stderr: () => stderr, calls: scope.calls, exited, outcome };
}

/** Runs the script as `start` does and resolves once its output is complete. */
export async function withLock(...args: Parameters<typeof start>): Promise<Outcome> {
  return start(...args).outcome;
}

/** Resolves once `isDone` holds, looking again every few milliseconds. */
export async function until(isDone: () => boolean): Promise<void> {
  while (!isDone()) {
    await sleep(UNTIL_POLL_MS);
  }
}

/** Resolves once a run holds the slot `lock` in `folder`. */
export async function untilHeld(folder: string, lock = LOCK): Promise<void> {
  await until(() => existsSync(path.join(folder, `${lock}.json`)));
}

/** Resolves once `run` waits for a slot. */
export async function untilWaiting(run: Run): Promise<void> {
  await until(() => run.stderr().includes('[lock] Waiting for'));
}

/** Says whether a process holds the slot `lock` in `folder`, by trying to take it. */
export function isLocked(folder: string, lock = LOCK): boolean {
  return spawnSync('flock', ['--nonblock', path.join(folder, lock), 'true']).status !== 0;
}

/**
 * Holds the slot `lock` in `folder` the way the older wrapper holds slot 1, with an
 * flock on its lock file alone and no holder record, until its input ends or the
 * test does.
 */
export async function holdLikeOlderWrapper(folder: string, lock = LOCK): Promise<Child> {
  const holder = spawn('flock', [path.join(folder, lock), 'cat']);
  onTestFinished(() => {
    holder.stdin.end();
  });
  await until(() => isLocked(folder, lock));
  return holder;
}

/**
 * Writes, before the tests of the suite that calls it, a stand-in program named `name`
 * that runs `body` in a shell, and removes it after them; returns a function that gives
 * the stand-in's path once the tests run.
 */
function standIn(name: string, body: string): () => string {
  let program = '';
  beforeAll(() => {
    const bin = mkdtempSync(path.join(tmpdir(), `egoscope-${name}-`));
    program = path.join(bin, name);
    writeFileSync(program, `#!/bin/sh\n${body}\n`, { mode: EXECUTABLE });
    return () => {
      rmSync(bin, { recursive: true, force: true });
    };
  });
  return () => program;
}

/**
 * Builds narrow commands for the suite that calls it, with a stand-in for ESLint, which
 * makes a command narrow: it runs its arguments, here the shell of a whole-project
 * command, whose words name paths (`sh`), none of them `.`.
 */
export function narrowCommands(): typeof whole {
  const eslint = standIn('eslint', 'exec "$@"');
  return (...words) => [eslint(), ...whole(...words)];
}

/** The files in the line `line` of `folder`, the heavy one by default: none when there is no line. */
export function queueFiles(folder: string, line = QUEUE): string[] {
  const queue = path.join(folder, line);
  return existsSync(queue) ? readdirSync(queue) : [];
}

/** The ticket of `run` in the line `line` of `folder`, the heavy one by default, if it is there. */
export function ticketOf(folder: string, run: Run, line = QUEUE): Ticket | undefined {
  const name = queueFiles(folder, line).find(
    (file) => file.startsWith(`${String(run.child.pid)}-`) && file.endsWith('.json'),
  );
  try {
    return name === undefined
      ? undefined
      : parseTicket(readFileSync(path.join(folder, line, name), 'utf8'));
  } catch {
    // The run left the line between the listing and the read.
    return undefined;
  }
}

/** Resolves once `run` has polled `count` more times than when it is called. */
export async function untilPolled(folder: string, run: Run, count: number): Promise<void> {
  const from = ticketOf(folder, run)?.polls ?? 0;
  await until(() => (ticketOf(folder, run)?.polls ?? from) >= from + count);
}

/** The state letter of process `pid`, such as `T` once it is stopped, or nothing once it is gone. */
export function stateOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    // The state follows the command name, which ends with the last parenthesis, and a space.
    return stat.slice(stat.lastIndexOf(')') + STATE_OFFSET)[0];
  } catch {
    return undefined;
  }
}

/** The processes that process `pid` started and has not reaped. */
function childrenOf(pid: number): number[] {
  const tasks = `/proc/${String(pid)}/task`;
  return readdirSync(tasks).flatMap((task) =>
    readFileSync(path.join(tasks, task, 'children'), 'utf8')
      .split(' ')
      .filter((word) => word !== '')
      .map(Number),
  );
}

/** Sends `signal` to every process of `pids`, those already gone aside. */
function send(signal: string, pids: readonly number[]): void {
  spawnSync('kill', [`-${signal}`, ...pids.map(String)]);
}

/** Stops process `pid` with SIGSTOP, and resolves once it has stopped or ended. */
async function stopProcess(pid: number): Promise<void> {
  send('STOP', [pid]);
  await until(() => [STOPPED, ENDED, undefined].includes(stateOf(pid)));
}

/**
 * Stops the wrapper of `run`, then the hold shells it has started, so that none of them
 * takes a slot meanwhile; returns the function that lets them all go on.
 */
export async function pause(run: Run): Promise<() => void> {
  const pid = run.child.pid ?? 0;
  await stopProcess(pid);
  const shells = childrenOf(pid);
  await Promise.all(shells.map(async (shell) => stopProcess(shell)));
  return () => {
    send('CONT', [...shells, pid]);
  };
}

/** Kills the wrapper of `run` and its hold shells with SIGKILL, so that none cleans up. */
export async function kill(run: Run): Promise<void> {
  const pid = run.child.pid ?? 0;
  await stopProcess(pid);
  send('KILL', [...childrenOf(pid), pid]);
  await run.outcome;
}
