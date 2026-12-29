# Egoscope

Egoscope is a personal, single-user web application that tests one hypothesis: do some NBA players
perform differently from their season norm in the first game after a public event that touches
their ego? For each followed player and each type of event, it measures the gap, with its sources
and a confidence level, then keeps testing every profile against new events.

It is a research tool, not a betting tool: it has no betting features. The hypothesis is unproven,
and the application is built to test it, which includes showing clearly when there is no effect.

The functional reference is the French specification in [`docs/`](docs/README.md); start with
[`docs/00-vue-d-ensemble.md`](docs/00-vue-d-ensemble.md). Code is tied to it by requirement IDs
such as `STA-11`. English reference documents (a glossary of the specification's terms, the module
map, the clarifications and the domain model in `docs/engineering/`, decision records in
`docs/adr/`, service sheets in `docs/services/`) sit beside it; `docs/engineering/README.md` lists
them in reading order.

## Stack

- [Next.js](https://nextjs.org) 16 with the App Router, React Server Components, Server Actions and
  Cache Components; React 19; Tailwind CSS 4, with Base UI for the dialogs and tabs of the design
  system (decision record 0029).
- TypeScript 6 at its strictest settings.
- [Bun](https://bun.com) 1.4 installs dependencies and runs the scripts; Node.js 22 is the runtime,
  locally, in CI and in production.
- Vitest 5 with V8 coverage, Testing Library with user-event, axe-core and fast-check.
- ESLint 10 with type-aware rules, Prettier, markdownlint and knip; lefthook and commitlint for git
  hooks; GitHub Actions for CI.
- Planned hosting: Vercel Hobby with Neon Postgres, on free tiers only.

## Getting started

You need Node.js 22 (the exact version is in `.nvmrc`), Bun 1.4 (`packageManager` in
`package.json`) and git. The lock that the heavy scripts share needs `flock`, which Linux
distributions ship; without it they run unlocked.

```sh
bun install                  # dependencies, and the git hooks
cp .env.example .env.local   # local settings; every variable is documented there
bun run dev                  # http://localhost:3000
bun x playwright install chromium   # once, before `bun run e2e`: the browser it drives
```

## Scripts

| Script                       | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `bun run dev`                | Development server.                                                                     |
| `bun run build`              | Production build, type check included.                                                  |
| `bun run start`              | Serves the production build.                                                            |
| `bun run test [path]`        | Unit tests, optionally only those under `path`.                                         |
| `bun run test:coverage`      | All unit tests, with the coverage thresholds enforced.                                  |
| `bun run test:mutation`      | Mutation tests of the pure core; a score below 100% fails.                              |
| `bun run test:remote <path>` | The unit tests under `path` of the pushed branch, on a GitHub runner, without the lock. |
| `bun run e2e`                | Builds the app and runs the end-to-end specs with Playwright, under the lock.           |
| `bun run e2e:ui`             | Playwright's UI on the end-to-end specs, without the lock.                              |
| `bun run lint`               | ESLint, markdownlint and the structure check.                                           |
| `bun run lint:fix`           | ESLint and markdownlint, fixing what they can.                                          |
| `bun run format`             | Formats every file with Prettier (`format:check` only checks).                          |
| `bun run typecheck`          | TypeScript, whole repository; the pure core with ES types only.                         |
| `bun run knip`               | Unused files, exports and dependencies.                                                 |
| `bun run trace`              | Requirement traceability: title IDs exist, the waiver register is sound.                |
| `bun run trace:strict`       | The same, and every requirement and criterion is tested or waived.                      |
| `bun run docs:generate`      | Both generated pages: `docs:status`, then `docs:parameters`.                            |
| `bun run docs:status`        | The requirement status, to `reports/`; `--committed` writes it to `docs/guide/`.        |
| `bun run docs:parameters`    | The parameter page, `docs/guide/parameters.md`, from the parameter registry.            |
| `bun run check`              | Every static check: formatting, linters, knip, workflows, types, traceability.          |
| `bun run check:changed`      | The fast local check of what differs from `origin/main`.                                |
| `bun run gate`               | Everything CI runs, in CI's order, under a single lock.                                 |
| `bun run gate:ci`            | The same steps, each taking the lock on its own.                                        |
| `bun run lint:workflows`     | actionlint on the workflows, when actionlint is installed.                              |

`test:remote` waits up to 45 minutes while runs queue on GitHub, asking every 30 seconds, and a pull
request's own CI already runs the whole suite on every push, so a remote run of the same commit
adds nothing once the pull request is open.

`lint` and `lint:fix` lint the whole project in parts, one ESLint process after another
(`scripts/lint-parts.ts`): the modules of `src/lib` in four ranges of the first letter of their
name, then the rest of the project without them. An ESLint process holds the types of the files it
lints and of what they import, so the peak of the lint is that of its largest part, which grows with
that part rather than with the whole project: 4.3 to 4.5 GiB of resident memory on GitHub runners on
19 December 2026, against 5.7 to 6.3 GiB for one process over the whole project, for about a fifth
more time. Each part runs through `lint:eslint`, which gives ESLint a Node heap of 8 GiB, a ceiling
above the 4 GiB or so that Node gives a process by itself (`scripts/lint-heap.ts`), and prints the
part's peak on a line that starts with `Lint peak memory:`, with a GitHub warning annotation past
three quarters of the heap. CI runs the same parts on three runners at once, each with
`--shard=<n>/3`: the peak lines are in the logs of its `eslint` job. `lint:eslint` is called only
through the whole-project lint scripts, which hold the lock: a hand run of `bun run lint:eslint .`
lints the whole project outside it, so run `bun run lint`.

The other whole-project commands of CI, measured on a GitHub runner (4 cores, 15.6 GiB) on 18 and
19 December 2026, by the peak resident memory of their largest process: the type check 2.5 GiB,
the production build 2.4 GiB, knip 0.4 GiB and a shard of the unit tests 1.4 GiB, each at least
1.5 GiB under the 4 GiB or so of a Node heap. Memory in use on the whole runner peaked at 3.6 GiB
for the type check and the build, and at 4.0 GiB for a test shard, whose workers run at once,
leaving more than 11 GiB of its 15.6 GiB.

`check:changed` runs Prettier, ESLint, markdownlint and the structure check on the files that
differ from `origin/main` (committed, staged, unstaged or untracked; deletions and renames count),
runs `bun run trace` when a specification, a ruling, a test, the waiver register, the criteria
index or the check's own code and settings differ (its scripts, and `prettier.config.ts`, which
formats the criteria index), type-checks the whole project incrementally, then runs the tests
related to the changed files and, when a glossary addition changed, those of `src/lib/wording/`, or
all of them when tooling changed or a source file was deleted or renamed. It refuses a change to a
frozen French specification, unless the checksum list `docs/frozen-specs.sha256` changes in the same
diff: that is the coordinator's path, when the owner changes a specification. It stops at the first
failing step. CI runs the full gate on every push.

`gate` runs the mutation tests from scratch, and only when a file of their scope, which
[`CLAUDE.md`](CLAUDE.md) lists under "Mutation testing", differs from `origin/main`: the fixtures of
`data/` count only when a file of the pure core imports them. The `mutation` workflow does the same
in CI, against the base branch of a pull request, and on `main` against the last commit on which it
succeeded.

Several agents may share one machine, so the heavy scripts (`build`, `typecheck`, `lint`,
`lint:fix`, `test`, `test:coverage`, `test:mutation`, `e2e`, `knip`, `check:changed` and `gate`)
take turns, in arrival order, on a lock with two slots that every worktree of the clone shares:
`egoscope-heavy.lock` in the git directory, managed by
[`scripts/with-lock.ts`](scripts/with-lock.ts). A whole-project script, every test run included,
runs alone on the first slot, and a narrow one, an ESLint run with paths (`bun scripts/with-lock.ts
node_modules/.bin/eslint <paths>`), on either. The command holds the lock itself, so the lock lasts
as long as the command, even if the script that started it is killed, and SIGINT, SIGTERM and SIGHUP
reach the command. Watch, UI and dev-server modes are refused under the lock. A waiting script says
its place in line, whom it waits for and for how long, and gives up when one run has held the lock
for more than 30 minutes. CI never locks. Once it holds its slot, the command runs under a memory
ceiling of its own wherever `systemd-run --user --scope` works, half of the installed memory for a
whole-project script and a quarter for a narrow one, without swap, so that a command that runs away
is ended alone with status 137 and a line that says so; the cure is to find what grows, never a
larger ceiling. Each Node process under it gets the 4 GiB V8 heap it has without a ceiling on a
machine of 16 GB, or the whole ceiling where that is smaller. The pre-commit hook's ESLint run takes
turns on a line of its own, one slot per 5 GiB of installed memory and at least one, under the
ceiling of a narrow command, and never waits behind a heavy script; a lint that has waited five
minutes fails the commit with a sentence that says the machine is busy, and the commit can be made
again a few minutes later. The first command of each line starts whatever the memory; any other, on
either line, starts only while the available memory, less what the running commands may still take,
holds two thirds of its own ceiling. On Linux the wrapper raises the out-of-memory kill priority of
every command it starts, so that the system ends one of them before anything else.

## Layout

```text
src/app/                 Routes. Code used by one page sits flat in its route folder.
src/app/layout.tsx       The entry point of the user interface.
src/lib/<module>/        Shared code and code that belongs to no page. index.ts is the API.
src/lib/stats-engine/    The pure statistics core, covered at 100%.
src/lib/env/             The validated server environment, the only reader of process.env.
src/lib/log/             The server logger, the only writer to the console.
data/                    Seeds, fixtures and raw data. Never code.
docs/                    French functional specifications, frozen and checksummed in docs/frozen-specs.sha256.
scripts/                 Tooling: the shared lock, the structure and fast checks, the ci-ok verdict.
e2e/                     End-to-end specs and their fixtures, run by Playwright.
.github/                 The workflows, their shared setup action, the pull request template.
```

## Entry points

- **User interface**: [`src/app/layout.tsx`](src/app/layout.tsx), the root layout that wraps every
  page.
- **HTTP**: route handlers under `src/app/**/route.ts`, such as the health probe
  [`src/app/api/health/route.ts`](src/app/api/health/route.ts). Scheduled work will enter through a
  single route handler, protected by a secret (TRV-65), when the first scheduled job lands.

## Quality gate

Every pull request runs the CI workflow, whose ordinary checks all feed one final job, `ci-ok`,
which passes only when each of them succeeded: the `lint` job runs Prettier, markdownlint, the
structure check, knip and actionlint; `eslint` runs ESLint over the whole project, its parts shared
by three runners; `typecheck-migrations-build` runs the type check, the migration check and the
production build; the unit tests run on three runners, and `coverage` judges the thresholds on their
merged reports and fails when a test ended skipped or to do. Each check of a job is a step of its
own, which runs whatever the other checks of the job found and fails the job when it fails. A
concern with its own triggers, permissions or runtime gets its own workflow instead: end-to-end
tests, mutation testing, requirement traceability and security scanning, with the final jobs `e2e`,
`mutation`, `trace` and `security`. Such a final job always starts and always reports a result, even
when nothing relevant changed: no path filter ever skips it. `ci-ok` and those final jobs are the
required checks of `main`. The title of a pull request is checked by the trace workflow
(`pr-title`), the only one that runs again when the title or the description is edited. Lint rules
have no warnings, coverage is enforced per file (100% on the statistics core, 90% elsewhere), and
pull requests are squash-merged with a Conventional Commits title. The rules that every contributor,
human or agent, must follow are in [`CLAUDE.md`](CLAUDE.md).

## Security

See [`SECURITY.md`](SECURITY.md) to report a vulnerability privately.

## License

No license is granted: all rights reserved.
