import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { KILL_PRIORITY, priorityFile, raisedPriority } from './kill-priority';
import { COMMIT_LOCK, LOCK, lockFolder, whole, withLock } from './with-lock-test-support';

// Each wrapper test starts the wrapper, a Bun process, once or twice.
const WRAPPER_TEST_TIMEOUT_MS = 30_000;
const FILE_VARIABLE = 'EGOSCOPE_LOCK_OOM_FILE';
// A command that prints the file of the kill priority that the wrapper was given.
const PRINT_PRIORITY = whole('cat "$EGOSCOPE_LOCK_OOM_FILE"');
const COMMIT_LINT = '--commit-lint';
const ONE_COMMIT_SLOT = { EGOSCOPE_LOCK_COMMIT_SLOTS: '1' };
const NO_LOCK_LINE = '[lock] No git directory or no flock here: running without the shared lock.\n';

/**
 * A PATH whose `git` fails, as it does outside a repository, so that a run without
 * EGOSCOPE_LOCK_DIR finds no lock folder.
 */
function pathWithoutGit(folder: string): string {
  const bin = path.join(folder, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return `${bin}:${process.env['PATH'] ?? ''}`;
}

/** A file of the kill priority in the folder of one test, holding `content`. */
function priorityHolding(content: string): string {
  const file = path.join(lockFolder(), 'oom_score_adj');
  writeFileSync(file, content);
  return file;
}

describe('the kill priority', () => {
  it('is 800', () => {
    expect(KILL_PRIORITY).toBe(800);
  });

  it.each([
    ['0\n', 800],
    ['200', 800],
    ['-500', 800],
    ['799', 800],
    ['800', undefined],
    ['1000', undefined],
    ['', undefined],
    ['abc', undefined],
    ['12abc', undefined],
    ['1.5', undefined],
  ])('raises the current value %j to %s', (current, raised) => {
    expect(raisedPriority(current)).toBe(raised);
  });

  it.each([
    [{}, '/proc/self/oom_score_adj'],
    [{ [FILE_VARIABLE]: '' }, '/proc/self/oom_score_adj'],
    [{ [FILE_VARIABLE]: '/work/oom' }, '/work/oom'],
  ])('reads and writes, with %o, the file %s', (env, file) => {
    expect(priorityFile(env)).toBe(file);
  });
});

describe('the kill priority of the lock wrapper', { timeout: WRAPPER_TEST_TIMEOUT_MS }, () => {
  it.each([
    ['a whole-project command', '200\n', PRINT_PRIORITY],
    ['a commit lint', '200\n', ['--commit-lint', ...PRINT_PRIORITY]],
    ['a command, from a longer value', '-1000\n', PRINT_PRIORITY],
  ])(
    'is raised before %s starts, from %j, and before the probe',
    async (_kind, current, command) => {
      const file = priorityHolding(current);

      const outcome = await withLock(command, lockFolder(), { [FILE_VARIABLE]: file });

      expect(outcome).toMatchObject({ code: 0, stdout: '800\n', stderr: '' });
      // The first start of `systemd-run` is the probe of the memory ceiling, the second the
      // command's scope.
      expect(outcome.priorities).toStrictEqual(['800', '800']);
    },
  );

  it.each([
    ['a whole-project command', PRINT_PRIORITY],
    ['a commit lint', [COMMIT_LINT, ...PRINT_PRIORITY]],
  ])('is raised for %s that runs without a lock folder', async (_kind, command) => {
    const folder = lockFolder();
    const file = priorityHolding('200\n');

    const outcome = await withLock(command, folder, {
      [FILE_VARIABLE]: file,
      EGOSCOPE_LOCK_DIR: '',
      PATH: pathWithoutGit(folder),
    });

    expect(outcome).toMatchObject({ code: 0, stdout: '800\n', stderr: NO_LOCK_LINE });
  });

  it.each([
    ['a whole-project command', LOCK, PRINT_PRIORITY],
    ['a commit lint', COMMIT_LOCK, [COMMIT_LINT, ...PRINT_PRIORITY]],
  ])('is raised for %s whose slot %s cannot be locked', async (_kind, lock, command) => {
    const folder = lockFolder();
    mkdirSync(path.join(folder, lock));
    const file = priorityHolding('200\n');

    const outcome = await withLock(command, folder, { ...ONE_COMMIT_SLOT, [FILE_VARIABLE]: file });

    expect(outcome).toMatchObject({ code: 0, stdout: '800\n' });
    expect(outcome.stderr).toContain(
      `[lock] Cannot lock ${path.join(folder, lock)}: running without the shared lock.\n`,
    );
  });

  it('is never lowered', async () => {
    const file = priorityHolding('900');

    const outcome = await withLock(PRINT_PRIORITY, lockFolder(), { [FILE_VARIABLE]: file });

    expect(outcome).toMatchObject({ code: 0, stdout: '900' });
    expect(readFileSync(file, 'utf8')).toBe('900');
  });

  it('leaves a missing file missing, and says nothing', async () => {
    const file = path.join(lockFolder(), 'missing');

    const outcome = await withLock(whole('echo out; exit 4'), lockFolder(), {
      [FILE_VARIABLE]: file,
    });

    expect(outcome).toMatchObject({ code: 4, stdout: 'out\n', stderr: '' });
    expect(existsSync(file)).toBe(false);
  });

  it('leaves a folder in its place as it is, and says nothing', async () => {
    const folder = path.join(lockFolder(), 'oom_score_adj');
    mkdirSync(folder);

    const outcome = await withLock(whole('echo out'), lockFolder(), { [FILE_VARIABLE]: folder });

    expect(outcome).toMatchObject({ code: 0, stdout: 'out\n', stderr: '' });
    expect(statSync(folder).isDirectory()).toBe(true);
  });

  it('is left as it is in CI', async () => {
    const file = priorityHolding('200\n');

    const outcome = await withLock(PRINT_PRIORITY, lockFolder(), {
      [FILE_VARIABLE]: file,
      CI: 'true',
    });

    expect(outcome).toMatchObject({ code: 0, stdout: '200\n' });
    expect(readFileSync(file, 'utf8')).toBe('200\n');
  });
});
