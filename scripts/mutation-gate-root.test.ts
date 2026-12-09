// Proves that the mutation gate works at the top of the working tree wherever it is run
// from: run from src/ of a throwaway repository, it sees an untracked file of the pure core
// and reads the imports of the pure core as it does from the top, and outside a repository
// it fails and runs nothing. As in mutation-gate.test.ts, a `test:mutation` script that
// prints its arguments stands in for Stryker.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const GATE = path.join(import.meta.dirname, 'mutation-gate.ts');
const PACKAGE = JSON.stringify({ scripts: { 'test:mutation': 'echo test:mutation' } });
// Each run starts Bun twice and git a few times, on a machine that other runs may share.
const TIMEOUT_MS = 30_000;
const STRYKER = 'test:mutation --force';
const LOCAL_BASE = 'Mutation tests: compared with where HEAD left origin/main.';
const CORE_FILE = 'src/lib/stats-engine/score.ts';
const CORE_TEST = 'src/lib/ai-exchange/extract.test.ts';
const FIXTURE = 'data/fixtures/ai-exchange/kept.json';

type GateRun = Readonly<{ status: number | null; lines: readonly string[]; errors: string }>;

/** Runs git in `root`; a failure fails the test. */
const gitIn = (root: string, ...args: readonly string[]): void => {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
};

/** A new empty folder, removed when the test ends. */
function scratchFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-gate-root-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

/** Writes `files` (repository-relative path to text) in `root`. */
function write(root: string, files: Readonly<Record<string, string>>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

/** A throwaway repository: one commit of the stand-in package.json and `files`, origin/main too. */
function repositoryWith(files: Readonly<Record<string, string>>): string {
  const root = scratchFolder();
  gitIn(root, 'init', '--quiet');
  write(root, { 'package.json': PACKAGE, ...files });
  gitIn(root, 'add', '--all');
  gitIn(root, 'commit', '--quiet', '--message=base');
  gitIn(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
}

/** Runs the gate, without arguments, in the folder `cwd`. */
function gate(cwd: string): GateRun {
  const result = spawnSync('bun', [GATE], { cwd, encoding: 'utf8' });
  return {
    status: result.status,
    lines: result.stdout.split('\n').filter(Boolean),
    errors: result.stderr,
  };
}

/** The lines that a successful run of the gate in `cwd` prints. */
function gateLines(cwd: string): readonly string[] {
  const run = gate(cwd);

  expect(run.status).toBe(0);

  return run.lines;
}

describe(
  'the mutation gate run from a folder below the top of the working tree',
  {
    timeout: TIMEOUT_MS,
  },
  () => {
    beforeEach(() => {
      // git reads neither the machine's nor the user's configuration, and commits under a
      // neutral identity; the gate runs outside CI.
      vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      vi.stubEnv('GIT_AUTHOR_NAME', 'Test');
      vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.invalid');
      vi.stubEnv('GIT_COMMITTER_NAME', 'Test');
      vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.invalid');
      vi.stubEnv('CI', '');
      vi.stubEnv('GH_TOKEN', '');
    });

    it('sees an untracked file of the pure core, as from the top', () => {
      const root = repositoryWith({});
      write(root, { [CORE_FILE]: 'export const score = 1;\n' });
      const expected = [
        LOCAL_BASE,
        `Mutation tests from scratch of src/lib/stats-engine/, because of ${CORE_FILE}.`,
        `${STRYKER} --mutate src/lib/stats-engine/**/*.ts,!src/lib/stats-engine/**/*.test.ts`,
      ];

      expect(gateLines(root)).toStrictEqual(expected);
      expect(gateLines(path.join(root, 'src'))).toStrictEqual(expected);
    });

    it('reads the imports of the pure core to see a changed fixture that one half imports, as from the top', () => {
      const root = repositoryWith({
        [CORE_TEST]: `import fixture from '@data/${FIXTURE.slice('data/'.length)}';\n`,
        [FIXTURE]: '{}\n',
      });
      write(root, { [FIXTURE]: '{ "changed": true }\n' });
      const expected = [
        LOCAL_BASE,
        `Mutation tests from scratch of src/lib/ai-exchange/, because of ${FIXTURE}.`,
        `${STRYKER} --mutate src/lib/ai-exchange/**/*.ts,!src/lib/ai-exchange/**/*.test.ts`,
      ];

      expect(gateLines(root)).toStrictEqual(expected);
      expect(gateLines(path.join(root, 'src'))).toStrictEqual(expected);
    });

    it('starts the mutation tests at the top, not in the folder it runs from, whose own package.json is another', () => {
      const elsewhere = JSON.stringify({ scripts: { 'test:mutation': 'echo the wrong folder' } });
      const root = repositoryWith({ 'src/package.json': elsewhere });
      write(root, { [CORE_FILE]: 'export const score = 1;\n' });

      expect(gateLines(path.join(root, 'src')).at(-1)).toBe(
        `${STRYKER} --mutate src/lib/stats-engine/**/*.ts,!src/lib/stats-engine/**/*.test.ts`,
      );
    });

    it('fails, and runs nothing, when git cannot tell the top of the working tree', () => {
      const folder = scratchFolder();
      // git looks for no repository above the folder, such as one that holds the temporary folder.
      vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(folder));
      write(folder, { 'package.json': PACKAGE });

      expect(gate(folder)).toStrictEqual({
        status: 1,
        lines: [],
        errors:
          '✖ Mutation tests: git cannot tell the top of the working tree, so run the gate inside the repository.\n',
      });
    });
  },
);
