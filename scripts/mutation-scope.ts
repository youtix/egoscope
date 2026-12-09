/**
 * What mutation testing covers (CLAUDE.md): Stryker mutates the non-test files of
 * the two pure-core modules and runs their own tests against each mutant, as
 * stryker.config.ts and vitest.stryker.config.ts set up from PURE_CORE_MODULES, and
 * records its results in INCREMENTAL_FILE.
 *
 * A change in the mutation scope (the pure core, its tests included, the fixtures of
 * data/ that a file of the pure core imports, and the way Stryker is set up) can
 * change what mutation testing finds. `bun run gate` and the mutation workflow run
 * the mutation tests, from scratch, when such a change differs from their base, and
 * only then, which keeps the common gate fast (scripts/mutation-gate.ts).
 *
 * Each module is a half that is tested alone when a change reaches only that half:
 * neither half imports the other (scripts/mutation-halves.test.ts), and Stryker runs a
 * mutant against the tests that import its file, directly or not, and no other, so
 * leaving out the mutants of a half that the change does not reach changes no result.
 *
 * The fixtures and the files that the configurations of the run import or name are read
 * from the head being tested (scripts/mutation-imports.ts), never listed by
 * hand. This file imports nothing, so that Node's own loader can load it for the
 * configurations.
 */

/**
 * The folders of the pure-core modules, whose non-test files Stryker mutates: the two
 * halves of the pure core.
 */
export const PURE_CORE_MODULES: readonly string[] = [
  'src/lib/stats-engine/',
  'src/lib/ai-exchange/',
];

/** The tests of the pure-core module of `folder`, at any depth. */
const testsOf = (folder: string): string => `${folder}**/*.test.ts`;

/** The tests of both pure-core modules, at any depth: the only tests run against the mutants. */
export const PURE_CORE_TESTS: readonly string[] = PURE_CORE_MODULES.map((folder) =>
  testsOf(folder),
);

/**
 * Where each run of Stryker records its results, for the next run to reuse
 * (stryker.config.ts): mutation-run.ts edits them before Stryker reads them.
 */
export const INCREMENTAL_FILE = 'reports/stryker-incremental.json';

/**
 * The configurations of the mutation run: Stryker's, the Vitest configuration that it
 * runs the tests with and the project's, which that one extends, and the script that
 * starts Stryker. Every file that they import, or name in a string such as a setup file,
 * directly or not, belongs to the setup too (scripts/mutation-imports.ts).
 */
export const MUTATION_CONFIGURATIONS: readonly string[] = [
  'stryker.config.ts',
  'vitest.stryker.config.ts',
  'vitest.config.ts',
  'scripts/mutation-run.ts',
];

/**
 * How Stryker runs, beyond what the configurations import: the configurations
 * themselves; the workflow that runs it in CI; the dependencies, Stryker, Vitest and
 * fast-check among them, and the `test:mutation` script; and tsconfig.json, whose
 * paths resolve the `@data/` imports of the tests.
 */
const NAMED_SETUP: ReadonlySet<string> = new Set([
  ...MUTATION_CONFIGURATIONS,
  '.github/workflows/mutation.yml',
  'package.json',
  'bun.lock',
  'tsconfig.json',
]);

/**
 * The globs of the files that Stryker mutates in `halves`, folders of PURE_CORE_MODULES:
 * their non-test files. For both halves, the `mutate` of stryker.config.ts.
 */
export function mutatedGlobs(halves: readonly string[]): readonly string[] {
  return [...halves.map((half) => `${half}**/*.ts`), ...halves.map((half) => `!${testsOf(half)}`)];
}

/**
 * What a change reaches beyond its own path, read from the head being tested
 * (scripts/mutation-imports.ts): `setup`, the files that the configurations of the run
 * import or name, a deleted file that a string of the setup still names included; and
 * `halves`, for each folder of PURE_CORE_MODULES, the files outside it that its files
 * import, the fixtures of data/ that its tests read.
 */
export type ScopeImports = Readonly<{
  setup: ReadonlySet<string>;
  halves: ReadonlyMap<string, ReadonlySet<string>>;
}>;

/**
 * The halves of the pure core, in the order of PURE_CORE_MODULES, whose mutation tests a
 * change to `path` (repository-relative) can change: both for a file of the setup, named
 * or imported, since it changes how every test runs; otherwise the half that holds the
 * file and each half that imports it, such as a fixture; none for any other file.
 */
function halvesReachedBy(path: string, imports: ScopeImports): readonly string[] {
  return NAMED_SETUP.has(path) || imports.setup.has(path)
    ? PURE_CORE_MODULES
    : PURE_CORE_MODULES.filter(
        (half) => path.startsWith(half) || imports.halves.get(half)?.has(path) === true,
      );
}

/**
 * The paths among `changed` (repository-relative) whose change can change what
 * mutation testing finds: a file of the pure core, a file of the setup, or a file that a
 * half of the pure core imports (halvesReachedBy). The mutation tests run when there is one.
 */
export function mutationTriggers(
  changed: readonly string[],
  imports: ScopeImports,
): readonly string[] {
  return changed.filter((path) => halvesReachedBy(path, imports).length > 0);
}

/**
 * The halves of the pure core, in the order of PURE_CORE_MODULES, that a path among
 * `changed` reaches (halvesReachedBy): the mutation tests run the mutants of these halves,
 * and of no other.
 */
export function reachedHalves(
  changed: readonly string[],
  imports: ScopeImports,
): readonly string[] {
  const reached = new Set(changed.flatMap((path) => halvesReachedBy(path, imports)));
  return PURE_CORE_MODULES.filter((half) => reached.has(half));
}
