# 0030. The account journeys run from numbered files, one file at a time

- Status: Accepted
- Date: 2026-12-23
- Decided by: the coordinator, for the task of the numbered account journeys (issue #914), under records [0003](0003-public-repository-and-pull-request-workflow.md) and [0004](0004-quality-bar.md)

## Context

The end-to-end journeys that change the account, or a state of the whole installation that no instance isolates, run in the `account` project of `playwright.config.ts`, on a server of their own, one after another: the access journeys choose the password that every later journey logs in with, and a closing check proves that the last journey left the account as it found it. Pull request #764 ordered them with a list: the project ran one file, `e2e/account/journey-order.spec.ts`, which imported the function that each journey file exported and called them in order, and `scripts/journey-order.ts` held their names in `ACCOUNT_JOURNEYS`, which its test pinned against the list.

Every new journey therefore edited the same two places of two shared files: its import and its call at the end of the list, and its name at the end of `ACCOUNT_JOURNEYS`. Two pull requests that each add a journey always conflicted there, and since pull requests are squash-merged (record 0003), each merge sent every other one back to a rebase, a full CI run and a review. Seven open pull requests and sixteen planned tasks add a journey. Git's `merge=union` attribute would join such lines, but GitHub's merge does not honor it.

## Decision

- **The folder is the list.** Each account journey is a spec file of its own, `e2e/account/journey-NNN-<name>.spec.ts`, whose tests stand at the top level of the file. The `account` project runs every spec file of `e2e/account/`, none below it (`testMatch: 'account/*.spec.ts'`), with `workers: 1`: one file at a time, in the order of their names, which is the order of their numbers. A new journey adds its own file and edits no shared file: no list, barrel, registry or generated file.
- **The numbers.** The access journeys hold `000` and `010` and open the run; the closing check holds `999`, which no journey takes, and ends it. A new journey takes the next multiple of ten above the highest number that a journey of `main` holds when it is written, and keeps that number at every rebase. Two journeys of the same number run in the order of their names.
- **The word `journey` starts every name.** The lint rule on file names, `check-file/filename-naming-convention`, refuses a name that starts with a digit; it stays as it is, and the prefix makes every journey name kebab-case for it and for the structure check alike.
- **A guard replaces the list.** `journeyFolderProblems` of `scripts/account-journeys.ts`, which its test runs on the folder as it stands, refuses a spec file in a subfolder, a name of another form, a number that is not a multiple of ten (999 excepted), 999 on any other file than the closing check, 000 or 010 on any other file than the access journeys, a file named as a journey that is no spec file, a spec file that sets a mode of its own or calls `test.use`, a file that extends `test` or declares a test lock, a closing check that does not log the owner in and expect Home, and a missing access journey or closing check. The same test pins the account project: its `testMatch`, one worker, no `fullyParallel` and no `testIgnore`.
- **No journey depends on another of the same or a higher number.** Two journeys written at the same time share a number and run in an order that no run tried before both reached `main`. So, the access journeys excepted, a journey starts from the account that the access journeys leave and asserts only what it seeded, created or set itself; puts back every setting of the installation that it changes in an `afterEach` that runs whatever step fails, and says so in its opening comment where the app offers no way back; takes its rows from the `instance` fixture; moves the server's clock only forward; and waits for nothing but its own work. `e2e/account/account-state.ts` states these rules.

## Why the order holds

Playwright 1.65.1, which this rests on:

- `collectFiles` of `lib/runner/index.js` sorts the entries of each folder by `a.name.localeCompare(b.name)` and visits them depth first, so the files of a project come in the order of their names.
- `createTestGroups` makes one group per worker hash and file, in that order. The `Dispatcher` takes its queue first in, first out, skips a group of a project that already runs as many groups as its `workers` allow, or whose test lock is held (`_findFirstJobToRun`), and after a failure puts the rest of the same file at the head of the queue, so the next file waits for it.
- `FullProjectInternal` of `lib/common/index.js` lets no `--workers` of the command line override the `workers` of a project; `TestProject.workers` is documented for "a single resource like a test account".
- The guide "Parallelism", section "Control test order", says that with parallelism disabled Playwright runs the test files in alphabetical order, and suggests numbered names.

Three things that a file can say would change that order, and the guard refuses each in the files of the folder:

- another worker hash for its tests (a `test.use` of a worker-scoped option, or a `test` extended with a worker fixture), which would run them after every file of the common hash;
- a mode of its own (`test.describe.configure`, `serial`, `parallel`), which reorders the tests inside a file;
- a test lock (`lock` in the details of a test or of a describe): while a test of another project holds the same lock, or, for the lock `-exclusive-`, while anything runs, the dispatcher passes over the file and starts the next one.

The guard reads the folder alone: a journey takes `test` from `e2e/fixtures/test.ts`, and the review sees one that imports a `test` extended, or details that hold a lock, from another place. The flags `--shuffle`, `--fully-parallel` and `--repeat-each` change it too; `bun run e2e` passes none.

## Alternatives not chosen

- **The list.** It gave the order in one place, at the price of a conflict between every two pull requests that add a journey.
- **Names that start with their number, with a lint block that allows a leading digit in this folder.** An exception to a naming rule, where a prefix needs none.
- **Three projects chained by `dependencies` and `teardown`:** the access journeys, the later journeys and the closing check. A failed project skips every project after it, and the later journeys would run in parallel, in no order.
- **`test.describe.configure({ mode: 'serial' })`.** A failure skips the rest of the journeys, which then prove nothing.

## Consequences

- A new journey is one new file, named with its number; the recipe of the pull request of issue #914 converts a journey that a pull request added through the list.
- The order rests on a behavior of the runner that Playwright documents only for disabled parallelism: the review of a Playwright upgrade reads the order of the `[account]` tests in the list reporter of the `e2e` run.
- Ties sort by `localeCompare` in the default locale of the machine, which a locale that tailors Latin letters may order otherwise: harmless, since no journey depends on another of the same number.

## What would change it

- A Playwright release that no longer runs a project's files in the order of their names under one worker: the order then needs a mechanism that the runner documents, and this record is amended.
