/**
 * The folder of the account journeys: the journeys that change the account, or a state of the
 * whole installation that no instance isolates, run in the account project of
 * playwright.config.ts, on a server of their own, one file at a time, in the order of their
 * names. Each journey is a spec file of its own, `journey-NNN-<name>.spec.ts`, so that its
 * number fixes its place: the access journeys at 000 and 010 open the run, the closing check at
 * 999 ends it, and a new journey takes the next multiple of ten. The checks that any folder of
 * ordered journeys needs are `orderedFolderProblems`, which lot2-journeys.ts gives its own rules.
 * This file imports nothing, so that both playwright.config.ts and its test can load it;
 * account-journeys.test.ts proves the order.
 */

/** The `testMatch` of the account project: every spec file of e2e/account/, none below it. */
export const ACCOUNT_JOURNEYS_MATCH = 'account/*.spec.ts';

/** The files of a folder of journeys, as POSIX paths relative to it, and the text of each. */
export type JourneyFolder = Readonly<{
  files: readonly string[];
  sources: Readonly<Record<string, string>>;
}>;

/** What tells one folder of ordered journeys from another. */
type FolderRules = Readonly<{
  /** Where the folder stands, as a problem names it, and the project that runs it. */
  folder: string;
  project: string;
  /** The numbers that some files alone hold, those files, and how a problem names them. */
  reserved: readonly Readonly<{
    numbers: readonly string[];
    files: readonly string[];
    holder: string;
  }>[];
  /** The files that the run needs, and why, in the order in which their absence is reported. */
  required: readonly (readonly [name: string, why: string])[];
  /** What is wrong with the text `source` of the file at `path` by a rule of this folder alone. */
  ownProblem: (path: string, source: string) => string | undefined;
}>;

// What makes a file a spec file, which Playwright runs.
const SPEC = '.spec.';
// The word that starts the name of every journey file, and of no helper.
const JOURNEY_PREFIX = 'journey-';
// The name of a journey file: the word journey, three digits, then a kebab-case name of letters.
const JOURNEY = /^journey-(?<number>\d{3})-[a-z]+(?:-[a-z]+)*\.spec\.ts$/u;
// Every journey number is a multiple of this step, so that a new one fits after the highest.
const NUMBER_STEP = 10;
// A mode of Playwright of its own, which would change the order of the tests of a file.
const MODE = /\.(?:configure|serial|parallel)\b/u;
// A `test.use` of a spec file, and an extension of `test` in any file of the folder, either of
// which may give the tests of a file another worker, which runs after every file of the common one.
// An extension that adds a fixture names its type: `base.extend<…>(…)`.
const USE = /\btest\.use\(/u;
const EXTEND = /\.extend[<(]/u;
// A lock of Playwright in the details of a test or of a describe, `lock: …` or the shorthand
// `{ lock }`, in any file of the folder, since a helper may hold the details: while another
// project holds the lock, or runs anything for the lock `-exclusive-`, the next file starts first.
const LOCK = /\block:|[{,]\s*lock\s*[,}]/u;
const MISNAMED =
  'is not named journey-NNN-<name>.spec.ts: the word journey, three digits, then a kebab-case name of letters';
const MODE_PROBLEM = 'sets a mode of its own, which would change the order of its tests';
const WORKER_PROBLEM =
  'uses or extends test, which may give its tests a worker of their own and move them out of their order';
const LOCK_PROBLEM = 'declares a test lock, which may let the files after it run before it';
const UNRUN_PROBLEM =
  'is no spec file, so its tests would never run: a journey ends in .spec.ts, and the name of a helper starts with another word than journey';
const CLOSING_PROBLEM = 'does not log the owner in and expect Home, as the closing check does';

const ACCESS_JOURNEYS = 'journey-000-access-journeys.spec.ts';
const AFTER_ACCESS = 'journey-010-after-access.spec.ts';
const CLOSING_CHECK = 'journey-999-closing-check.spec.ts';
// The two lines of the closing check: the owner still logs in, and Home shows.
const CLOSING_LINES = [
  '    await logInAsOwner(page);',
  "    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();",
];

/** `left` against `right` by code unit, the same on every machine. */
function byCodeUnit(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** What is wrong with the number `number` of the journey file `name` by `rules`, if anything. */
function numberProblem(rules: FolderRules, name: string, number: string): string | undefined {
  const reserved = rules.reserved.find(({ numbers }) => numbers.includes(number));
  if (reserved !== undefined) {
    return reserved.files.includes(name)
      ? undefined
      : `holds ${number}, which only ${reserved.holder}`;
  }
  return Number(number) % NUMBER_STEP === 0
    ? undefined
    : `holds ${number}, which is not a multiple of ten`;
}

/** What is wrong with the name of the spec file `name` of the folder itself, if anything. */
function nameProblem(rules: FolderRules, name: string): string | undefined {
  const number = JOURNEY.exec(name)?.groups?.['number'];
  return number === undefined ? MISNAMED : numberProblem(rules, name, number);
}

/** Whether `path` is the closing check without a line that logs the owner in or expects Home. */
function isClosingCheckWrong(path: string, source: string): boolean {
  const lines = new Set(source.split('\n'));
  return path === CLOSING_CHECK && CLOSING_LINES.some((line) => !lines.has(line));
}

// The rules of e2e/account/.
const ACCOUNT_RULES: FolderRules = {
  folder: 'e2e/account',
  project: 'account',
  reserved: [
    {
      numbers: ['000', '010'],
      files: [ACCESS_JOURNEYS, AFTER_ACCESS],
      holder: 'the access journeys hold',
    },
    { numbers: ['999'], files: [CLOSING_CHECK], holder: 'the closing check holds' },
  ],
  required: [
    [ACCESS_JOURNEYS, 'is missing: the access journeys open the run'],
    [AFTER_ACCESS, 'is missing: it proves that the run goes on from the access journeys'],
    [CLOSING_CHECK, 'is missing: the closing check ends the run'],
  ],
  ownProblem: (path, source) => (isClosingCheckWrong(path, source) ? CLOSING_PROBLEM : undefined),
};

/** What is wrong with the place and the name of the file at `path`, named `name`, if anything. */
function placeProblem(rules: FolderRules, path: string, name: string): string | undefined {
  if (!name.includes(SPEC)) {
    return name.startsWith(JOURNEY_PREFIX) ? UNRUN_PROBLEM : undefined;
  }
  return name === path
    ? nameProblem(rules, name)
    : `lies in a subfolder, which the ${rules.project} project does not run`;
}

/** What is wrong with the file at `path` whose text is `source`, in the order of the checks. */
function fileProblems(rules: FolderRules, path: string, source: string): readonly string[] {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const isSpec = name.includes(SPEC);
  const problems = [
    placeProblem(rules, path, name),
    isSpec && MODE.test(source) ? MODE_PROBLEM : undefined,
    (isSpec && USE.test(source)) || EXTEND.test(source) ? WORKER_PROBLEM : undefined,
    LOCK.test(source) ? LOCK_PROBLEM : undefined,
    rules.ownProblem(path, source),
  ];
  return problems
    .filter((problem) => problem !== undefined)
    .map((problem) => `${rules.folder}/${path}: ${problem}`);
}

/**
 * The problems of `folder`, a folder of journeys that a project runs one file at a time in the
 * order of their names, by the rules that every such folder shares and those of `rules`: each is
 * `<folder>/<path>: <what>`, in the order of the paths sorted by code unit, then the missing
 * files. Test support of the end-to-end tests: it cites no requirement.
 */
export function orderedFolderProblems(
  folder: JourneyFolder,
  rules: FolderRules,
): readonly string[] {
  const found = folder.files
    .toSorted(byCodeUnit)
    .flatMap((path) => fileProblems(rules, path, folder.sources[path] ?? ''));
  const missing = rules.required
    .filter(([name]) => !folder.files.includes(name))
    .map(([name, why]) => `${rules.folder}/${name}: ${why}`);
  return [...found, ...missing];
}

/**
 * Reads the folder of the account journeys, `folder`: every file under e2e/account/,
 * subfolders included, and its text. Gives its problems, each `e2e/account/<path>: <what>`, in
 * the order of the paths sorted by code unit, then the missing files: a spec file in a
 * subfolder, a spec file not named `journey-NNN-<name>.spec.ts`, a number that is not a
 * multiple of ten (999 excepted), 999 on another file than the closing check, 000 or 010 on
 * another file than the access journeys, a file named as a journey that is no spec file, a mode
 * of its own, a `test.use` or an extension of `test`, a test lock, a closing check that does not
 * log the owner in and expect Home, and a missing access journey or closing check. Test support
 * of the end-to-end tests: it cites no requirement.
 */
export function journeyFolderProblems(folder: JourneyFolder): readonly string[] {
  return orderedFolderProblems(folder, ACCOUNT_RULES);
}
