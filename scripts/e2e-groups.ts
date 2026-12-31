/**
 * The groups of the end-to-end tests: CI runs them on the runners of the matrix of
 * .github/workflows/e2e.yml. A group is a set of whole projects of playwright.config.ts with the
 * servers that their specs ask, since Playwright starts, and builds, every server of its
 * configuration whatever `--project` names. Its `runners` is the number of runners that share it:
 * with more than one, each runs a shard of the group. Playwright cuts between whole spec files of
 * a project, never inside one, and weighs a file by its number of tests, not by their duration.
 *
 * The workflow names the runner in `EGOSCOPE_E2E_GROUP`, an environment variable because
 * Playwright's workers load the configuration again with other arguments but the same environment.
 * Without it, as in `bun run e2e`, one command runs everything. On a developer's machine,
 * `EGOSCOPE_E2E_GROUP=whole-app-3 bun run e2e` runs what that runner runs, and `whole-app` the
 * whole group; `bun x playwright test --list` under the same variable says what it holds, and
 * starts no server. A share is cut after the filters of the command line: to run one spec file,
 * leave the variable unset or name the group, never a share.
 *
 * A new project or server joins a group here; e2e-groups.test.ts fails until it does. When the
 * slowest runner of a group passes 10 minutes on `main`, half of the limit of its job, `runners`
 * goes up here and in the matrix, never the limit. A group that holds
 * a project of one worker, such as the account journeys and those of the Lot 2 installation, keeps
 * one runner: its journeys run in order, and a shard could cut between two of them. No group
 * takes the name of another followed by a hyphen, which would read as a runner of that other.
 * This file imports nothing, so that both playwright.config.ts and its test can load it.
 */

/** A group: its number of runners, the names of its projects, and those of its servers. */
type E2eGroup = Readonly<{
  name: string;
  runners: number;
  projects: readonly string[];
  servers: readonly string[];
}>;

/** The part of a group that one of its runners runs, as Playwright's `shard` takes it. */
type E2eShard = Readonly<{ current: number; total: number }>;

/** A runner of CI: its value of `EGOSCOPE_E2E_GROUP`, and its shard, null for a whole group. */
type E2eRunner = Readonly<{ name: string; shard: E2eShard | null }>;

// The sweeps open every screen on each device: six is the fewest that keep each near 10 minutes.
const WHOLE_APP_RUNNERS = 6;

/** The groups, in the order of the matrix of the workflow and of the projects. */
export const E2E_GROUPS: readonly E2eGroup[] = [
  { name: 'desktop', runners: 2, projects: ['desktop'], servers: ['lot 1'] },
  { name: 'phone', runners: 2, projects: ['phone'], servers: ['lot 1'] },
  {
    name: 'other-servers',
    runners: 1,
    projects: ['account', 'desktop-first-start', 'phone-first-start', 'desktop-lot2', 'phone-lot2'],
    // The two second starts run the Lot 1 build, and the Lot 2 specs also ask the Lot 1 server.
    servers: ['lot 1', 'account journeys', 'first start', 'lot 2'],
  },
  {
    name: 'whole-app',
    runners: WHOLE_APP_RUNNERS,
    projects: ['desktop-sweeps', 'phone-sweeps', 'phone-lot1-journey'],
    // The two second starts run the build that the Lot 1 server makes.
    servers: ['lot 1', 'sweeps', 'lot 1 journey'],
  },
  // The second start of each of the last two runs the build that the Lot 2 server makes.
  {
    name: 'lot2-installation',
    runners: 1,
    projects: ['phone-lot2-installation'],
    servers: ['lot 2', 'lot 2 installation'],
  },
  {
    name: 'lot2-sweeps',
    runners: 1,
    projects: ['desktop-lot2-sweeps', 'phone-lot2-sweeps'],
    servers: ['lot 2', 'lot 2 sweeps'],
  },
];

/** The runners of one group: itself when it has one, `<group>-1` to `<group>-<runners>` else. */
function runnersOf({ name, runners }: E2eGroup): E2eRunner[] {
  if (runners === 1) {
    return [{ name, shard: null }];
  }
  return Array.from({ length: runners }, (_, index) => ({
    name: `${name}-${String(index + 1)}`,
    shard: { current: index + 1, total: runners },
  }));
}

/** The runners of CI, in the order of the table: the matrix of the workflow lists their names. */
export const E2E_RUNNERS: readonly E2eRunner[] = E2E_GROUPS.flatMap((group) => runnersOf(group));

/**
 * What `value`, that of `EGOSCOPE_E2E_GROUP`, selects: a whole group by its name, or a runner's
 * share of its group; undefined, for everything, when it is unset or empty. Any other value is a
 * bug, since the workflow and the table then disagree.
 */
function selectionOf(
  value: string | undefined,
): Readonly<{ group: E2eGroup; shard: E2eShard | null }> | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  for (const group of E2E_GROUPS) {
    const found = [{ name: group.name, shard: null }, ...runnersOf(group)].find(
      ({ name }) => name === value,
    );
    if (found !== undefined) {
      return { group, shard: found.shard };
    }
  }
  const names = new Set(
    E2E_GROUPS.flatMap((group) => [group.name, ...runnersOf(group).map(({ name }) => name)]),
  );
  throw new Error(
    `EGOSCOPE_E2E_GROUP is "${value}", which is no group and no runner: use one of ${[...names].join(', ')}.`,
  );
}

/**
 * The entries of `entries`, the projects or the servers of playwright.config.ts, that the group
 * or the runner named `value` loads, in their order: all of them when `value` is undefined or
 * empty. A runner loads all those of its group, whatever its share of the spec files.
 */
export function entriesOfGroup<Entry extends { readonly name?: string | undefined }>(
  value: string | undefined,
  kind: 'projects' | 'servers',
  entries: readonly Entry[],
): Entry[] {
  const selection = selectionOf(value);
  if (selection === undefined) {
    return [...entries];
  }
  const members = selection.group[kind];
  return entries.filter(({ name }) => members.some((member) => member === name));
}

/**
 * The shard that the runner named `value` runs, for the `shard` of playwright.config.ts: null,
 * for no shard, when `value` names a whole group, is undefined or is empty.
 */
export function shardOf(value: string | undefined): E2eShard | null {
  return selectionOf(value)?.shard ?? null;
}
