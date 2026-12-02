/**
 * Tells the narrow heavy commands, which scripts/with-lock.ts lets run beside a
 * whole-project one, from every other command, which is whole-project. When in doubt,
 * a command is whole-project. A narrow command keeps about one core busy, so that one
 * beside a whole-project command, or two together, do not overload the machine.
 *
 * Two kinds of command are narrow:
 * - `eslint` given paths, none of which covers the whole project, on one thread.
 *   A path is a word that is not a flag and does not directly follow a flag written
 *   without `=`, since it may be that flag's value (`--max-warnings 0`); every word
 *   after `--` is a path. Every word that is not a flag, a possible value included, is
 *   checked: one that names the folder the command runs in or a folder above it (`.`,
 *   `src/..`, `/`), or a pattern whose folder before its first wildcard is one of them
 *   (`**` or `{src,scripts}`), covers the whole project. `--concurrency` with any value
 *   but `off` or `1` uses several cores, as a whole-project run does.
 * - A Vitest run of one test file, for which Vitest starts one worker, which opens at
 *   most one test database. The program is `vitest` (by its base name), `bun x vitest`
 *   or `bunx vitest`, and its next word is `run`. Its only flags are `-t`,
 *   `--testNamePattern`, `--reporter` and `--silent`; as Vitest reads them, one written
 *   without `=` takes the next word as its value unless that word is a flag, and a
 *   value is no filter. It runs in the project's root, and its filters select exactly
 *   one of the project's test files, as Vitest 5.1.0 selects them (`filterTestFiles`):
 *   a filter selects every file whose path from the root, in lower case, contains the
 *   filter or the filter's path from the root, in lower case, and, when absolute, every
 *   file whose path starts with it; a run without a filter selects every file. So
 *   `a.test.ts` also selects `src/data.test.ts`, and `src/x.test.ts` also selects
 *   `src/x.test.tsx`. The caller gives the list of test files, read only for a command
 *   that meets every other condition; a list that cannot be read makes it whole-project.
 * - Everything else is whole-project: ESLint without a path or on the whole project, a
 *   Vitest run of several files, of a folder or with another flag, a shell around a
 *   command (`sh -c '…'`) and any program not named above.
 */
import path from 'node:path';

export type Scope = 'narrow' | 'whole-project';

/** The test files of a project, as paths from its root, the folder that holds vitest.config.ts. */
export type TestFiles = Readonly<{ root: string; files: readonly string[] }>;

/** Reads the project's test files, or gives undefined when it cannot. */
export type ListTestFiles = () => TestFiles | undefined;

// The word that ends the options: every word after it is a path.
const END_OF_OPTIONS = '--';
const CONCURRENCY = '--concurrency';
const CONCURRENCY_IS = `${CONCURRENCY}=`;
// The values of `--concurrency` that keep ESLint on one thread.
const ONE_THREAD: ReadonlySet<string> = new Set(['off', '1']);
const WILDCARD = /[*?[{]/u;
// The test files that a narrow Vitest run selects: one file, so one worker.
const LIGHT_TEST_FILES = 1;
const VITEST = 'vitest';
// The forms other than the program itself that start Vitest.
const VITEST_LAUNCHERS: readonly (readonly string[])[] = [
  ['bun', 'x', VITEST],
  ['bunx', VITEST],
];
// The flags that a narrow Vitest run may take, each with a value after `=` or as the next word.
const VITEST_FLAGS: ReadonlySet<string> = new Set([
  '-t',
  '--testNamePattern',
  '--reporter',
  '--silent',
]);

const isFlag = (word: string): boolean => word.startsWith('-');

/** Says whether the word after `word` may be its value. */
const canTakeValue = (word: string | undefined): boolean =>
  word !== undefined && isFlag(word) && !word.includes('=');

/** The folder of `word` that holds no wildcard: the whole word when it is not a pattern. */
function fixedFolder(word: string): string {
  const wildcard = word.search(WILDCARD);
  return wildcard === -1 ? word : word.slice(0, word.lastIndexOf('/', wildcard) + 1);
}

/** Says whether `word`, read from `cwd`, names `cwd` or a folder above it, or a pattern over one. */
function doesCoverProject(word: string, cwd: string): boolean {
  const fromFolder = path.relative(path.resolve(cwd, fixedFolder(word)), cwd);
  return fromFolder.split(path.sep)[0] !== '..';
}

/** Says whether the options let ESLint use more than one thread. */
function isMultiThreaded(options: readonly string[]): boolean {
  const values = options.flatMap((word, index) => [
    ...(word === CONCURRENCY ? [options[index + 1] ?? ''] : []),
    ...(word.startsWith(CONCURRENCY_IS) ? [word.slice(CONCURRENCY_IS.length)] : []),
  ]);
  return values.some((value) => !ONE_THREAD.has(value));
}

/** Says whether ESLint given `args`, run in `cwd`, lints a part of the project on one thread. */
function isLintOfAPart(args: readonly string[], cwd: string): boolean {
  const end = args.indexOf(END_OF_OPTIONS);
  const [options, operands] = end === -1 ? [args, []] : [args.slice(0, end), args.slice(end + 1)];
  const words = [...options.filter((word) => !isFlag(word)), ...operands];
  const paths = [
    ...options.filter((word, index) => !isFlag(word) && !canTakeValue(options[index - 1])),
    ...operands,
  ];
  return (
    paths.length > 0 &&
    words.every((word) => !doesCoverProject(word, cwd)) &&
    !isMultiThreaded(options)
  );
}

/** The words after Vitest when `command` starts it as `vitest`, `bun x vitest` or `bunx vitest`. */
function vitestArguments(command: readonly string[]): readonly string[] | undefined {
  if (path.basename(command[0] ?? '') === VITEST) {
    return command.slice(1);
  }
  const launcher = VITEST_LAUNCHERS.find((words) =>
    words.every((word, index) => command[index] === word),
  );
  return launcher === undefined ? undefined : command.slice(launcher.length);
}

/** The name of a flag, without the value that follows its `=`. */
function flagName(flag: string): string {
  const equals = flag.indexOf('=');
  return equals === -1 ? flag : flag.slice(0, equals);
}

/**
 * The filters of `vitest run` given the words after Vitest, or undefined when they do not
 * start with `run` or hold a flag that a narrow run may not take.
 */
function runFilters([subcommand, ...words]: readonly string[]): readonly string[] | undefined {
  const hasOnlyItsFlags = words.every((word) => !isFlag(word) || VITEST_FLAGS.has(flagName(word)));
  return subcommand === 'run' && hasOnlyItsFlags
    ? words.filter((word, index) => !isFlag(word) && !VITEST_FLAGS.has(words[index - 1] ?? ''))
    : undefined;
}

/**
 * Says whether `filter`, given in `root`, selects the test file `file`, as Vitest 5.1.0
 * does. Only an absolute filter can start the file's absolute path.
 */
function doesSelect(filter: string, file: string, root: string): boolean {
  const fileFromRoot = file.toLowerCase();
  const trailingSlash = filter.endsWith('/') ? '/' : '';
  const filterFromRoot = `${path.relative(root, path.resolve(root, filter))}${trailingSlash}`;
  return (
    path.join(root, file).startsWith(filter) ||
    fileFromRoot.includes(filter.toLowerCase()) ||
    fileFromRoot.includes(filterFromRoot.toLowerCase())
  );
}

/** Counts the test files that `filters` select: all of them when there is no filter. */
function countSelected({ root, files }: TestFiles, filters: readonly string[]): number {
  return filters.length === 0
    ? files.length
    : files.filter((file) => filters.some((filter) => doesSelect(filter, file, root))).length;
}

/** Says whether `command`, run in `cwd`, is a Vitest run of one test file, by the rules of the header. */
function isOneFileTestRun(
  command: readonly string[],
  cwd: string,
  listTestFiles: ListTestFiles,
): boolean {
  const args = vitestArguments(command);
  const filters = args === undefined ? undefined : runFilters(args);
  if (filters === undefined) {
    return false;
  }
  const list = listTestFiles();
  return (
    list !== undefined &&
    path.relative(list.root, cwd) === '' &&
    countSelected(list, filters) === LIGHT_TEST_FILES
  );
}

/**
 * Says whether `command`, run in the folder `cwd`, is narrow or whole-project, by the
 * rules of the header; `listTestFiles` gives the project's test files to a command that
 * may be a Vitest run of one of them.
 */
export function commandScope(
  command: readonly string[],
  cwd: string,
  listTestFiles: ListTestFiles,
): Scope {
  const [program = '', ...args] = command;
  const isNarrow =
    (path.basename(program) === 'eslint' && isLintOfAPart(args, cwd)) ||
    isOneFileTestRun(command, cwd, listTestFiles);
  return isNarrow ? 'narrow' : 'whole-project';
}
