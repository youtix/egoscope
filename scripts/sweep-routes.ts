/**
 * The comparison of the lists of routes of the interface sweeps (e2e/sweeps/routes.ts) with
 * the addresses that the app builds: sweep-routes.test.ts runs it on `paths` of
 * `@/lib/navigation`, so that no screen joins the app without a sweep, or a word that says
 * why none opens it. This file imports nothing.
 */

/** A route of a list: the name of its builder, and its address. */
type ListedRoute = Readonly<{ name: string; address: string }>;

/** The addresses that the app builds, by the name of their builder. */
type BuiltAddresses = Readonly<Record<string, readonly string[]>>;

/** The lists of routes, by the name that a problem gives them. */
type RouteLists = Readonly<Record<string, readonly ListedRoute[]>>;

/** The addresses built that no list holds under the name of their builder. */
function unlisted(built: BuiltAddresses, lists: RouteLists): readonly string[] {
  const listed = Object.values(lists).flat();
  return Object.entries(built).flatMap(([name, addresses]) =>
    addresses
      .filter((address) =>
        listed.every((route) => route.name !== name || route.address !== address),
      )
      .map((address) => `No list holds ${address}, which ${name} builds.`),
  );
}

/** The addresses listed that the builder of their name does not build. */
function unbuilt(built: BuiltAddresses, lists: RouteLists): readonly string[] {
  return Object.entries(lists).flatMap(([list, routes]) =>
    routes
      .filter(({ name, address }) => built[name]?.includes(address) !== true)
      .map(({ name, address }) => `${list} holds ${address}, which ${name} does not build.`),
  );
}

/** The names that two lists or more hold, in the order of the first one. */
function listedTwice(lists: RouteLists): readonly string[] {
  const names = new Set(
    Object.values(lists)
      .flat()
      .map(({ name }) => name),
  );
  return [...names]
    .map((name) => ({
      name,
      holders: Object.entries(lists)
        .filter(([, routes]) => routes.some((route) => route.name === name))
        .map(([list]) => list),
    }))
    .filter(({ holders }) => holders.length > 1)
    .map(({ name, holders }) => `${name} is in several lists: ${holders.join(', ')}.`);
}

/**
 * What sets `lists`, the routes of the sweeps, apart from `built`, the addresses that the app
 * builds: each address that no list holds, then each listed address that its builder does not
 * give, then each name in two lists, one sentence each; none when they agree.
 */
export function sweepRouteProblems(built: BuiltAddresses, lists: RouteLists): readonly string[] {
  return [...unlisted(built, lists), ...unbuilt(built, lists), ...listedTwice(lists)];
}
