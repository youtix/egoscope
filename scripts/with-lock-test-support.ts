/**
 * The process helpers of the tests of the lock wrapper, scripts/with-lock.ts. They start
 * the wrapper as a process of its own, outside CI, on a lock folder that belongs to one
 * test, so that no test touches the real machine-wide lock, and they wait for what can be
 * observed of it: the slots that runs hold and what the wrapper says.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { beforeAll, onTestFinished } from 'vitest';

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export const SCRIPT = path.join(import.meta.dirname, 'with-lock.ts');
export const LOCK = 'egoscope-heavy.lock';
export const LOCK_2 = 'egoscope-heavy-2.lock';
// How long `until` waits before it looks again.
const UNTIL_POLL_MS = 50;
// The mode of a stand-in program: executable.
const EXECUTABLE = 0o755;

type Child = ChildProcessWithoutNullStreams;
type Env = Readonly<Record<string, string>>;
type Outcome = Readonly<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  endedAt: number;
}>;
type Run = Readonly<{
  child: Child;
  stderr: () => string;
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

/** Starts the script outside CI and outside any held lock, with `extra` variables. */
export function start(args: readonly string[], folder: string, extra: Env = {}): Run {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: undefined,
    EGOSCOPE_LOCK_HELD: undefined,
    EGOSCOPE_LOCK_DIR: folder,
    ...extra,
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
      resolve({ code, signal, stdout, stderr, endedAt: performance.now() });
    });
  });
  return { child, stderr: () => stderr, exited, outcome };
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
export function standIn(name: string, body: string): () => string {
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
