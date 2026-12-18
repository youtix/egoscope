// Drives the guard as Vitest does, onInit, onTestRunStart, then onTestRunEnd, with
// plain objects of the members it reads, and records its two effects instead of
// setting the exit code of the worker that runs this file.
import { describe, expect, it } from 'vitest';

import { SkipGuard } from './vitest-skip-guard';

type Mode = 'run' | 'only' | 'skip' | 'todo';
type State = 'passed' | 'failed' | 'skipped' | 'pending';
type Reason = 'passed' | 'failed' | 'interrupted';

type Filters = {
  readonly testLines?: number[];
  readonly testIds?: string[];
  readonly testNames?: string[];
  readonly testNamePattern?: RegExp;
  readonly testTagsFilter?: string[];
  readonly projectPattern?: RegExp;
};

const MESSAGE_END =
  'ended skipped or to do in a run that no filter narrows: a test runs and passes, ' +
  'or it is deleted (CLAUDE.md, "Never weaken the gate").';

/** A test as the guard reads it. */
function testCase(fullName: string, state: State, mode: Mode = 'run') {
  return { fullName, options: { mode }, result: () => ({ state }) };
}

/** A test file as the guard reads it, with its tests in their order. */
function testModule(relativeModuleId: string, tests: ReturnType<typeof testCase>[]) {
  return { relativeModuleId, children: { allTests: () => tests } };
}

/** A specification of the run, with the filters it carries. */
function specification({ projectPattern, ...filters }: Filters = {}) {
  return {
    testLines: filters.testLines,
    testIds: filters.testIds,
    testNames: filters.testNames,
    testNamePattern: filters.testNamePattern,
    testTagsFilter: filters.testTagsFilter,
    project: { config: { testNamePattern: projectPattern } },
  };
}

/** The filters that the Vitest instance gives for the whole run. */
type RunFilters = {
  readonly globalPattern?: RegExp;
  readonly tagsFilter?: string[];
};

/** A guard whose report and failures are recorded, with one Vitest instance for its runs. */
function recordedGuard(vitest: RunFilters = {}) {
  // One run: the filters of its specifications, its test files and how it ended.
  type Run = {
    readonly specifications?: readonly Filters[];
    readonly modules: ReturnType<typeof testModule>[];
    readonly reason?: Reason;
  };
  const printed: string[] = [];
  let failures = 0;
  const guard = new SkipGuard({
    print: (text) => {
      printed.push(text);
    },
    fail: () => {
      failures += 1;
    },
  });
  const instance = {
    logger: { error: () => undefined },
    config: { tagsFilter: vitest.tagsFilter },
    getGlobalTestNamePattern: () => vitest.globalPattern,
  };
  guard.onInit(instance);
  return {
    printed,
    failures: () => failures,
    run({ specifications = [{}], modules, reason = 'passed' }: Run): void {
      guard.onTestRunStart(specifications.map((filters) => specification(filters)));
      guard.onTestRunEnd(modules, [], reason);
    },
  };
}

// One test skipped by its code and one to do, in two files, given out of order.
const SKIPPING_MODULES = [
  testModule('src/lib/zeta/b.test.ts', [
    testCase('b > runs', 'passed'),
    testCase('b > is planned', 'skipped', 'todo'),
  ]),
  testModule('scripts/a.test.ts', [
    testCase('a > skips itself', 'skipped'),
    testCase('a > runs', 'passed'),
  ]),
];

const SKIPPING_REPORT = [
  `✖ 2 tests ${MESSAGE_END}`,
  '  scripts/a.test.ts > a > skips itself (skipped)',
  '  src/lib/zeta/b.test.ts > b > is planned (to do)',
].join('\n');

describe('SkipGuard', () => {
  it('fails a passed run in which a test skipped itself and one is to do, naming both in order', () => {
    const guard = recordedGuard();

    guard.run({ modules: SKIPPING_MODULES });

    expect(guard.printed).toStrictEqual([SKIPPING_REPORT]);
    expect(guard.failures()).toBe(1);
  });

  it('writes one test in the singular, and lists the skipped tests of a file in their order', () => {
    const guard = recordedGuard();

    guard.run({
      modules: [
        testModule('scripts/c.test.ts', [
          testCase('c > second', 'skipped'),
          testCase('c > first', 'skipped'),
        ]),
      ],
    });
    guard.run({ modules: [testModule('scripts/d.test.ts', [testCase('d > only', 'skipped')])] });

    expect(guard.printed).toStrictEqual([
      [
        `✖ 2 tests ${MESSAGE_END}`,
        '  scripts/c.test.ts > c > second (skipped)',
        '  scripts/c.test.ts > c > first (skipped)',
      ].join('\n'),
      [`✖ 1 test ${MESSAGE_END}`, '  scripts/d.test.ts > d > only (skipped)'].join('\n'),
    ]);
    expect(guard.failures()).toBe(2);
  });

  it('prints nothing and fails nothing in a passed run where no test was skipped', () => {
    const guard = recordedGuard();

    guard.run({
      modules: [
        testModule('scripts/a.test.ts', [testCase('a > runs', 'passed')]),
        testModule('scripts/b.test.ts', []),
      ],
    });

    expect(guard.printed).toStrictEqual([]);
    expect(guard.failures()).toBe(0);
  });

  it.each<[string, Filters]>([
    ['the lines of a specification', { testLines: [12] }],
    ['the ids of a specification', { testIds: ['1223128da3_0_0'] }],
    ['the names of a specification', { testNames: ['a > runs'] }],
    ['the test-name pattern of a specification', { testNamePattern: /runs/u }],
    ['the tags of a specification', { testTagsFilter: ['slow'] }],
    [
      "the test-name pattern of a specification's project, as Stryker sets it",
      { projectPattern: /runs\s*$/u },
    ],
  ])('steps aside when %s narrows the run', (_filter, filters) => {
    const guard = recordedGuard();

    guard.run({ specifications: [{}, filters], modules: SKIPPING_MODULES });

    expect(guard.printed).toStrictEqual([]);
    expect(guard.failures()).toBe(0);
  });

  it('acts when the specifications carry empty filter lists, which narrow nothing', () => {
    const guard = recordedGuard({ tagsFilter: [] });

    guard.run({
      specifications: [{ testLines: [], testIds: [], testNames: [], testTagsFilter: [] }],
      modules: SKIPPING_MODULES,
    });

    expect(guard.printed).toStrictEqual([SKIPPING_REPORT]);
    expect(guard.failures()).toBe(1);
  });

  it.each<[string, RunFilters]>([
    ['the global test-name pattern', { globalPattern: /runs/u }],
    ['the tags filter of the configuration', { tagsFilter: ['slow'] }],
  ])('steps aside when %s narrows the run', (_filter, vitest) => {
    const guard = recordedGuard(vitest);

    guard.run({ modules: SKIPPING_MODULES });

    expect(guard.printed).toStrictEqual([]);
    expect(guard.failures()).toBe(0);
  });

  it.each<Reason>(['failed', 'interrupted'])(
    'leaves a %s run as Vitest ended it, whatever it skipped',
    (reason) => {
      const guard = recordedGuard();

      guard.run({ modules: SKIPPING_MODULES, reason });

      expect(guard.printed).toStrictEqual([]);
      expect(guard.failures()).toBe(0);
    },
  );

  it('judges each run by its own filters: a filtered run does not quiet the next one', () => {
    const guard = recordedGuard();

    guard.run({ specifications: [{ testNamePattern: /runs/u }], modules: SKIPPING_MODULES });
    guard.run({ modules: SKIPPING_MODULES });

    expect(guard.printed).toStrictEqual([SKIPPING_REPORT]);
    expect(guard.failures()).toBe(1);
  });

  it('acts on a merge of blob reports, whose specifications carry no filter', () => {
    const guard = recordedGuard();

    guard.run({ specifications: [{}, {}, {}], modules: SKIPPING_MODULES });

    expect(guard.printed).toStrictEqual([SKIPPING_REPORT]);
    expect(guard.failures()).toBe(1);
  });

  it('prints with the logger of the Vitest instance by default', () => {
    const logged: unknown[] = [];
    let failures = 0;
    const guard = new SkipGuard({
      fail: () => {
        failures += 1;
      },
    });
    guard.onInit({
      logger: {
        error: (text: unknown) => {
          logged.push(text);
        },
      },
      config: { tagsFilter: undefined },
      getGlobalTestNamePattern: () => undefined,
    });

    guard.onTestRunStart([specification()]);
    guard.onTestRunEnd(SKIPPING_MODULES, [], 'passed');

    expect(logged).toStrictEqual([SKIPPING_REPORT]);
    expect(failures).toBe(1);
  });
});
