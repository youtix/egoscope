/**
 * A Vitest reporter that fails a run of the unit suite in which a test ended skipped
 * or to do, whatever form skipped it (CLAUDE.md, "Never weaken the gate"). Lint
 * refuses the forms of a skip it knows (`egoscope/no-skipped-tests`), but a test can
 * reach its context's `skip` in endless ways; the run itself sees every skip.
 *
 * It acts only on a run that passed and that no filter narrows to some tests of its
 * files. A filter marks the tests it leaves out with the mode `skip`, the very mode of
 * `it.skip`, so a filtered run says nothing of the code. The filters are those of
 * Vitest's own `isPartialRun` (the global test-name pattern, the tags filter, and the
 * lines, ids, names, pattern and tags of each specification), plus the test-name
 * pattern of each specification's project, through which Stryker's runner filters
 * each mutant run. A path, `related`, `--changed`, `--project` or `--shard` chooses
 * whole files and narrows nothing. A failed or interrupted run already fails, and
 * marks as skipped the tests that a failed hook, a file that fails to collect, a bail
 * or a cancel left unrun: the guard leaves it as it is. Vitest's `isPartialRun` also
 * counts a `.only`, which the guard leaves out on purpose: `allowOnly: false` already
 * fails such a run, and with `--allowOnly` the guard names the tests that `.only` left
 * out, which CLAUDE.md bans too.
 *
 * vitest.config.ts names it after the default reporter. Node loads that configuration
 * natively, so this file holds only erasable syntax and imports nothing but types.
 */
import type {
  Logger,
  Reporter,
  TestCase,
  TestModule,
  TestResult,
  TestRunEndReason,
  TestSpecification,
} from 'vitest/node';

/** What the guard reads of a test. */
type GuardedTest = {
  readonly fullName: string;
  readonly options: Pick<TestCase['options'], 'mode'>;
  result(): Pick<TestResult, 'state'>;
};

/** What the guard reads of a test file. */
type GuardedModule = {
  readonly relativeModuleId: TestModule['relativeModuleId'];
  readonly children: { allTests(): Iterable<GuardedTest> };
};

/** What the guard reads of a specification of the run. */
type GuardedSpecification = Pick<
  TestSpecification,
  'testLines' | 'testIds' | 'testNames' | 'testNamePattern' | 'testTagsFilter'
> & { readonly project: { readonly config: { readonly testNamePattern?: RegExp | undefined } } };

/** What the guard reads of the Vitest instance. */
type GuardedVitest = {
  readonly logger: Pick<Logger, 'error'>;
  readonly config: { readonly tagsFilter?: readonly string[] | undefined };
  getGlobalTestNamePattern(): RegExp | undefined;
};

/** The two effects of the guard, which a test records. */
type SkipGuardOptions = {
  /** Writes the report; by default, with the logger of the Vitest instance. */
  readonly print?: (text: string) => void;
  /** Fails the run; by default, through the exit code of the process. */
  readonly fail?: () => void;
};

const MESSAGE_END =
  'ended skipped or to do in a run that no filter narrows: a test runs and passes, ' +
  'or it is deleted (CLAUDE.md, "Never weaken the gate").';

/** Says whether a list that a filter gives holds anything. */
function hasItems(list: readonly unknown[] | undefined): boolean {
  return list !== undefined && list.length > 0;
}

/** Says whether a specification runs only some tests of its file. */
function doesNarrowItsFile(specification: GuardedSpecification): boolean {
  return (
    hasItems(specification.testLines) ||
    hasItems(specification.testIds) ||
    hasItems(specification.testNames) ||
    specification.testNamePattern !== undefined ||
    hasItems(specification.testTagsFilter) ||
    specification.project.config.testNamePattern !== undefined
  );
}

/** The report line of a skipped test. */
function reportLine(module: GuardedModule, test: GuardedTest): string {
  const outcome = test.options.mode === 'todo' ? 'to do' : 'skipped';
  return `  ${module.relativeModuleId} > ${test.fullName} (${outcome})`;
}

/** The report lines of the skipped tests, by file, then in their order in the file. */
function skippedLines(modules: readonly GuardedModule[]): string[] {
  const byFile = modules.toSorted(
    ({ relativeModuleId: left }, { relativeModuleId: right }) =>
      Number(left > right) - Number(left < right),
  );
  return byFile.flatMap((module) =>
    [...module.children.allTests()]
      .filter((test) => test.result().state === 'skipped')
      .map((test) => reportLine(module, test)),
  );
}

/** Fails a passed run that no filter narrows when a test ended skipped or to do. */
export class SkipGuard implements Reporter {
  private vitest: GuardedVitest | undefined;
  private narrowed = false;
  private readonly print: (text: string) => void;
  private readonly fail: () => void;

  constructor(options: SkipGuardOptions = {}) {
    this.print = options.print ?? ((text) => this.vitest?.logger.error(text));
    this.fail =
      options.fail ??
      (() => {
        process.exitCode = 1;
      });
  }

  onInit(vitest: GuardedVitest): void {
    this.vitest = vitest;
  }

  onTestRunStart(specifications: readonly GuardedSpecification[]): void {
    const vitest = this.vitest;
    this.narrowed =
      vitest?.getGlobalTestNamePattern() !== undefined ||
      hasItems(vitest?.config.tagsFilter) ||
      specifications.some((specification) => doesNarrowItsFile(specification));
  }

  onTestRunEnd(
    modules: readonly GuardedModule[],
    _unhandledErrors: readonly unknown[],
    reason: TestRunEndReason,
  ): void {
    if (reason !== 'passed' || this.narrowed) {
      return;
    }
    const lines = skippedLines(modules);
    if (lines.length === 0) {
      return;
    }
    const count = lines.length === 1 ? '1 test' : `${String(lines.length)} tests`;
    this.print([`✖ ${count} ${MESSAGE_END}`, ...lines].join('\n'));
    this.fail();
  }
}
