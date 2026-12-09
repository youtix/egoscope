/**
 * The mutation step of `bun run gate` and of the mutation workflow: runs the
 * mutation tests from scratch, `bun run test:mutation --force --mutate <globs>`, when a
 * path of the mutation scope (mutation-scope.ts) differs from the base, and otherwise
 * says why they do not run, so that the common gate stays fast. Run with
 * `bun scripts/mutation-gate.ts [--event <event>]`.
 *
 * The run tests the mutants of the halves of the pure core that the changed paths reach,
 * and of no other (mutatedGlobs): a path of one half, or a fixture that only that half
 * imports, reaches that half; a file of the setup, or a fixture that both halves import,
 * reaches both. Without a base, it tests both, with the globs of stryker.config.ts. The
 * gate prints the halves that it tests and the paths or the reason that make it test them.
 *
 * Without an event, the base is where HEAD left origin/main. CI passes the event that
 * runs the workflow: a pull request compares with HEAD^1, the base branch of its merge
 * commit, and a push to main with the last commit of main on which the workflow
 * succeeded; any other event, or a base that cannot be determined, tests every mutant
 * (mutation-base.ts). The gate prints the base that it chose, or why it has none. The
 * changes are listed as check:changed lists them (changed-files.ts): committed, staged,
 * unstaged and untracked changes count, and so do deletions and both sides of a
 * rename. The fixtures and the setup files of the scope are read from the imports of
 * the working tree, and a changed path that a string of the setup still names counts,
 * deleted or not (mutation-imports.ts).
 *
 * The gate works at the top of the working tree, which git tells, wherever it is run
 * from: there it lists the changes, untracked files included, reads the configurations
 * and the imports, and starts the mutation tests. When git cannot tell it, the gate
 * fails and runs nothing.
 *
 * Locally as in CI, which keeps no results (mutation.yml), the run reuses none of
 * those that an earlier run recorded in reports/: Stryker's incremental mode judges
 * a mutant by its own code and the lines of its tests alone, so it misses a change
 * to a helper of a test file, to another function of the pure core that a test
 * runs, or outside the pure core (CLAUDE.md, "Mutation testing").
 */
import { spawnSync } from 'node:child_process';

import { describeFiles, listChanges } from './changed-files';
import { chooseBase } from './mutation-base';
import { scopeImports } from './mutation-imports';
import { mutatedGlobs, mutationTriggers, PURE_CORE_MODULES, reachedHalves } from './mutation-scope';

const EVENT_OPTION = '--event';
// The token of the workflow, which the GitHub CLI reads to find the base (mutation-base.ts).
const TOKEN_VARIABLE = 'GH_TOKEN';
const USAGE = `✖ Mutation tests: usage: bun scripts/mutation-gate.ts [${EVENT_OPTION} <event>]`;
// Stryker's option that chooses the files to mutate, and what separates its globs.
const MUTATE_OPTION = '--mutate';
const GLOB_SEPARATOR = ',';
const NO_ROOT =
  '✖ Mutation tests: git cannot tell the top of the working tree, so run the gate inside the repository.';

/** The event that `argv` names, undefined for none, or false when `argv` is not understood. */
function eventOf(argv: readonly string[]): string | undefined | false {
  if (argv.length === 0) {
    return undefined;
  }
  const [option, event, ...rest] = argv;
  return option === EVENT_OPTION && event !== undefined && rest.length === 0 ? event : false;
}

/**
 * Runs every mutant of `halves`, folders of PURE_CORE_MODULES, because `why`, in an
 * environment without the token that only the choice of the base needs, so that neither
 * Stryker nor a test that it runs can read it.
 */
function fromScratch(root: string, halves: readonly string[], why: string): number {
  console.info(`Mutation tests from scratch of ${halves.join(' and ')}, because ${why}.`);
  const env: NodeJS.ProcessEnv = { ...process.env };
  Reflect.deleteProperty(env, TOKEN_VARIABLE);
  const mutate = mutatedGlobs(halves).join(GLOB_SEPARATOR);
  const args = ['run', 'test:mutation', '--force', MUTATE_OPTION, mutate];
  return spawnSync('bun', args, { cwd: root, stdio: 'inherit', env }).status ?? 1;
}

/** The top of the working tree, or undefined when git cannot tell it. */
function workingTreeTop(): string | undefined {
  const answer = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return answer.status === 0 ? answer.stdout.trim() : undefined;
}

/**
 * Runs the mutation tests when their scope, in the working tree whose top is `root`,
 * differs from `base` (undefined: origin/main).
 */
function compareWith(root: string, base: string | undefined): number {
  const listed = listChanges({ base, cwd: root });
  if (!listed.ok) {
    console.error(`✖ Mutation tests: ${listed.error}`);
    return 1;
  }
  const changed = listed.changes.map((change) => change.path);
  const imports = scopeImports(root, changed);
  const triggers = mutationTriggers(changed, imports);
  if (triggers.length === 0) {
    console.info('Mutation tests: nothing in their scope differs, so they do not run.');
    return 0;
  }
  return fromScratch(root, reachedHalves(triggers, imports), `of ${describeFiles(triggers)}`);
}

function main(argv: readonly string[]): number {
  const event = eventOf(argv);
  if (event === false) {
    console.error(USAGE);
    return 1;
  }
  const root = workingTreeTop();
  if (root === undefined) {
    console.error(NO_ROOT);
    return 1;
  }
  const choice = chooseBase(event, process.env);
  if (!choice.compare) {
    return fromScratch(root, PURE_CORE_MODULES, choice.reason);
  }
  console.info(`Mutation tests: compared with ${choice.label}.`);
  return compareWith(root, choice.base);
}

process.exitCode = main(process.argv.slice(2));
