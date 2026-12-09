/**
 * The helpers of the tests of the mutation gate, scripts/mutation-gate.ts. They build a
 * throwaway repository, where a `test:mutation` script that prints the arguments it
 * receives stands in for Stryker, and run the real gate in it, from its top or from a
 * folder below it, as a process of its own.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, onTestFinished } from 'vitest';

const GATE = path.join(import.meta.dirname, 'mutation-gate.ts');
/** The package.json of a throwaway repository, whose `test:mutation` prints its arguments. */
export const PACKAGE = JSON.stringify({ scripts: { 'test:mutation': 'echo test:mutation' } });

/** What a run of the gate gives: its exit status, the lines it prints, and its errors. */
export type GateRun = Readonly<{ status: number | null; lines: readonly string[]; errors: string }>;

/** Runs git in `root` and returns what it prints; a failure fails the test. */
export const gitIn = (root: string, ...args: readonly string[]): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

/** A new empty folder, removed when the test ends. */
export function scratchFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-gate-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

/** Writes `files` (repository-relative path to text) in `root`. */
export function write(root: string, files: Readonly<Record<string, string>>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

/** Commits every file of `root`; returns the commit. */
export function commit(root: string, message: string): string {
  gitIn(root, 'add', '--all');
  gitIn(root, 'commit', '--quiet', `--message=${message}`);
  return gitIn(root, 'rev-parse', 'HEAD');
}

/**
 * A throwaway repository: one commit that holds the stand-in package.json and `files`,
 * where origin/main points too.
 */
export function repositoryWith(files: Readonly<Record<string, string>> = {}): string {
  const root = scratchFolder();
  gitIn(root, 'init', '--quiet');
  write(root, { 'package.json': PACKAGE, ...files });
  commit(root, 'base');
  gitIn(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
}

/** Runs the gate with `args` in the folder `cwd`, the top of a repository or a folder below it. */
export function gate(cwd: string, args: readonly string[] = []): GateRun {
  const result = spawnSync('bun', [GATE, ...args], { cwd, encoding: 'utf8' });
  return {
    status: result.status,
    lines: result.stdout.split('\n').filter(Boolean),
    errors: result.stderr,
  };
}

/** The lines that a successful run of the gate prints. */
export function gateLines(cwd: string, args: readonly string[] = []): readonly string[] {
  const run = gate(cwd, args);

  expect(run.status).toBe(0);

  return run.lines;
}
