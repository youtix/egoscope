/**
 * The groups of the end-to-end tests: CI runs them in the four jobs of the matrix of
 * .github/workflows/e2e.yml, one group each. A group is a set of whole projects of
 * playwright.config.ts with the servers that their specs ask, since Playwright starts, and
 * builds, every server of its configuration whatever `--project` names. The workflow names the
 * group in `EGOSCOPE_E2E_GROUP`, an environment variable because Playwright's workers load the
 * configuration again with other arguments but the same environment; without it, as in
 * `bun run e2e`, one command runs everything.
 *
 * A new project or server joins a group here; e2e-groups.test.ts fails until it does. Every
 * group stays at 10 minutes or less on `main`, half of the limit of its job. When `desktop`,
 * `phone` or `whole-app` passes that mark, the next split is `--shard` in two inside those three
 * groups, whose files are independent. The group that holds the account journeys is never sharded:
 * they run in order on one account, and a shard could cut between two of them. This file imports
 * nothing, so that both playwright.config.ts and its test can load it.
 */

/** A group: the names of its projects, and those of the servers that it starts. */
type E2eGroup = Readonly<{
  name: string;
  projects: readonly string[];
  servers: readonly string[];
}>;

/** The groups, in the order of the matrix of the workflow and of the projects. */
export const E2E_GROUPS: readonly E2eGroup[] = [
  { name: 'desktop', projects: ['desktop'], servers: ['lot 1'] },
  { name: 'phone', projects: ['phone'], servers: ['lot 1'] },
  {
    name: 'other-servers',
    projects: ['account', 'desktop-first-start', 'phone-first-start', 'desktop-lot2', 'phone-lot2'],
    // The two second starts run the Lot 1 build, and the Lot 2 specs also ask the Lot 1 server.
    servers: ['lot 1', 'account journeys', 'first start', 'lot 2'],
  },
  {
    name: 'whole-app',
    projects: ['desktop-sweeps', 'phone-sweeps', 'phone-lot1-journey'],
    // The two second starts run the build that the Lot 1 server makes.
    servers: ['lot 1', 'sweeps', 'lot 1 journey'],
  },
];

/**
 * The entries of `entries`, the projects or the servers of playwright.config.ts, that the group
 * named `group` runs, in their order: all of them when `group` is undefined or empty. A name
 * that is no group is a bug, since the workflow and the table then disagree.
 */
export function entriesOfGroup<Entry extends { readonly name?: string | undefined }>(
  group: string | undefined,
  kind: 'projects' | 'servers',
  entries: readonly Entry[],
): Entry[] {
  if (group === undefined || group === '') {
    return [...entries];
  }
  const found = E2E_GROUPS.find(({ name }) => name === group);
  if (found === undefined) {
    const names = E2E_GROUPS.map(({ name }) => name).join(', ');
    throw new Error(`EGOSCOPE_E2E_GROUP is "${group}", which is no group: use one of ${names}.`);
  }
  return entries.filter(({ name }) => found[kind].some((member) => member === name));
}
