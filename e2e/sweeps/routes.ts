/**
 * The routes that the sweeps of the interface open: every address of Lot 1 with its
 * first-level heading, and how to seed the object that it shows; the Lot 2 routes, which
 * the Lot 1 server does not serve; and the two access screens, outside the sweeps. No entry
 * says whether its screen is built: `visit` of crawl.ts finds out.
 *
 * scripts/sweep-routes.test.ts compares these lists with `paths` of `@/lib/navigation`, so a
 * builder added there fails the unit suite until it joins one of them. This file imports
 * types only, so that the unit test loads it.
 */
import type { InstanceAnswer, InstanceName } from '../fixtures/instances';
import type { paths } from '@/lib/navigation';

/** The identifiers that an address may hold, by the kind of the object, as the address writes them. */
type Identifiers = Readonly<
  Record<'player' | 'type' | 'case' | 'event' | 'request' | 'import' | 'entry', string>
>;

// An invented player, the slug of a candidate type and integers: the addresses of a list,
// which need no object behind them.
const FIXED: Identifiers = {
  player: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b',
  type: 'media-storm',
  case: '7',
  event: '12',
  request: '31',
  import: '4',
  entry: '8',
};
// The largest integer that the database takes for an identifier, which no row reaches.
const NO_ROW = '2147483647';
// Identifiers of the right form that match nothing.
const UNKNOWN: Identifiers = {
  player: '00000000-0000-4000-8000-000000000000',
  type: 'no-type-has-this-slug',
  case: NO_ROW,
  event: NO_ROW,
  request: NO_ROW,
  import: NO_ROW,
  entry: NO_ROW,
};

/**
 * The `seed` of the `instance` fixture of the sweeps: writes a per-caller scenario once for the
 * worker, and gives every later test the same answer.
 */
export type Seed = <Name extends InstanceName>(name: Name) => Promise<InstanceAnswer<Name>>;

/** An address, and the name of the builder of `paths` that gives it. */
type ListedRoute = Readonly<{ name: keyof typeof paths; address: string }>;

/** A Lot 1 screen, with its first-level heading. */
export type Lot1Route = ListedRoute & Readonly<{ heading: string }>;

/** A Lot 1 screen that shows one object. */
export type ObjectRoute = Lot1Route &
  Readonly<{
    /** The address of an object that does not exist. */
    unknownAddress: string;
    /** Seeds an object, once per worker, and gives the address that shows it. */
    seededAddress: (seed: Seed) => Promise<string>;
  }>;

/** A route that shows an object: one template of its address, and the seed of its identifiers. */
function objectRoute<Kind extends keyof Identifiers>(
  { name, heading }: Omit<Lot1Route, 'address'>,
  template: (ids: Pick<Identifiers, Kind>) => string,
  seedIds: (seed: Seed) => Promise<Pick<Identifiers, Kind>>,
): ObjectRoute {
  return {
    name,
    heading,
    address: template(FIXED),
    unknownAddress: template(UNKNOWN),
    seededAddress: async (seed) => template(await seedIds(seed)),
  };
}

/** A player with a profile of a validated type, and one of the cases of that profile. */
async function profiledPlayer(seed: Seed): Promise<Pick<Identifiers, 'player' | 'type' | 'case'>> {
  const { player, eventType, cases } = await seed('own-player-with-cases');
  const [firstCase] = cases;
  if (firstCase === undefined) {
    throw new Error('The instance own-player-with-cases wrote no case.');
  }
  return { player: player.id, type: eventType.id, case: String(firstCase.id) };
}

/** A historical event, with the request and the saved import that brought it. */
async function importedEvent(
  seed: Seed,
): Promise<Pick<Identifiers, 'event' | 'request' | 'import'>> {
  const { event, request, imported } = await seed('own-profiled-player');
  return { event: String(event.id), request: String(request.id), import: String(imported.id) };
}

/** A request whose result no import has brought yet. */
async function requestToDo(seed: Seed): Promise<Pick<Identifiers, 'request'>> {
  const { request } = await seed('own-request-to-do');
  return { request: String(request.id) };
}

/** A proposed type, to validate. */
async function proposal(seed: Seed): Promise<Pick<Identifiers, 'type'>> {
  const { type } = await seed('own-type-to-reject');
  return { type: type.id };
}

/** An entry of the activity journal. */
async function journalEntry(seed: Seed): Promise<Pick<Identifiers, 'entry'>> {
  const { lateEntry } = await seed('own-journal-entries');
  return { entry: String(lateEntry.id) };
}

/** Every Lot 1 address of module map section 3.3 outside the access screens, in its order. */
export const LOT_1_ROUTES: readonly (Lot1Route | ObjectRoute)[] = [
  { name: 'home', heading: 'Home', address: '/' },
  { name: 'players', heading: 'Players', address: '/players' },
  { name: 'newPlayer', heading: 'Add a player', address: '/players/new' },
  objectRoute(
    { name: 'player', heading: 'Player page' },
    ({ player }) => `/players/${player}`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'editPlayer', heading: 'Edit identity' },
    ({ player }) => `/players/${player}/edit`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'deletePlayerData', heading: 'Delete player data' },
    ({ player }) => `/players/${player}/delete`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'profile', heading: 'Profile detail' },
    ({ player, type }) => `/players/${player}/profiles/${type}`,
    profiledPlayer,
  ),
  { name: 'profiles', heading: 'Profiles', address: '/profiles' },
  objectRoute(
    { name: 'case', heading: 'Case detail' },
    (ids) => `/cases/${ids.case}`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'event', heading: 'Event page' },
    ({ event }) => `/events/${event}`,
    importedEvent,
  ),
  objectRoute(
    { name: 'correctEvent', heading: 'Correct an event' },
    ({ event }) => `/events/${event}/edit`,
    importedEvent,
  ),
  objectRoute(
    { name: 'withdrawEvent', heading: 'Withdraw and erase this event' },
    ({ event }) => `/events/${event}/withdraw`,
    importedEvent,
  ),
  { name: 'backtestRequests', heading: 'Backtest requests', address: '/backtests' },
  objectRoute(
    { name: 'request', heading: 'Request' },
    ({ request }) => `/backtests/${request}`,
    requestToDo,
  ),
  objectRoute(
    { name: 'importResult', heading: 'Import' },
    ({ request }) => `/backtests/${request}/import`,
    requestToDo,
  ),
  objectRoute(
    { name: 'importSummary', heading: 'Import' },
    (ids) => `/backtests/${ids.request}/import?import=${ids.import}`,
    importedEvent,
  ),
  { name: 'types', heading: 'Types', address: '/types' },
  objectRoute(
    { name: 'typeSheet', heading: 'Type sheet' },
    ({ type }) => `/types/${type}`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'editTypeSheet', heading: 'Edit the type sheet' },
    ({ type }) => `/types/${type}/edit`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'validateType', heading: 'Validation' },
    ({ type }) => `/types/${type}/validate`,
    proposal,
  ),
  objectRoute(
    { name: 'splitType', heading: 'Split' },
    ({ type }) => `/types/${type}/split`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'eventsToReview', heading: 'Events to review' },
    ({ type }) => `/types/${type}/review-events`,
    profiledPlayer,
  ),
  objectRoute(
    { name: 'generalTrend', heading: 'General trend' },
    ({ type }) => `/types/${type}/trend`,
    profiledPlayer,
  ),
  { name: 'mergeTypes', heading: 'Merge', address: '/types/merge' },
  { name: 'exploreTypes', heading: 'Explore new types', address: '/types/explore' },
  { name: 'more', heading: 'More', address: '/more' },
  { name: 'settings', heading: 'Settings', address: '/settings' },
  { name: 'account', heading: 'Account', address: '/settings/account' },
  { name: 'display', heading: 'Display', address: '/settings/display' },
  { name: 'parameters', heading: 'Parameters', address: '/settings/parameters' },
  { name: 'journal', heading: 'Activity journal', address: '/journal' },
  objectRoute(
    { name: 'journal', heading: 'Activity journal' },
    ({ entry }) => `/journal?entry=${entry}`,
    journalEntry,
  ),
  { name: 'status', heading: 'App status', address: '/status' },
  { name: 'method', heading: 'Method and limits', address: '/method' },
  { name: 'help', heading: 'Help', address: '/help' },
];

/** The Lot 1 routes that show one object. */
export const OBJECT_ROUTES: readonly ObjectRoute[] = LOT_1_ROUTES.filter(
  (route) => 'seededAddress' in route,
);

/** The Lot 2 routes, not found while the lot is 1 (IHM-16). */
export const LOT_2_ROUTES: readonly ListedRoute[] = [
  { name: 'notifications', address: '/settings/notifications' },
  { name: 'alerts', address: '/alerts' },
  { name: 'alertSheet', address: '/alerts/40' },
  { name: 'detectedEvents', address: '/detected-events' },
  { name: 'validationTable', address: '/validation' },
  { name: 'collection', address: '/collection' },
  { name: 'pressSources', address: '/collection/sources' },
  { name: 'newPressSource', address: '/collection/sources/new' },
  { name: 'pressSource', address: '/collection/sources/52' },
  { name: 'collectionRuns', address: '/collection/runs' },
  { name: 'collectionRun', address: '/collection/runs/63' },
  { name: 'classificationQueue', address: '/collection/queue' },
  { name: 'notRelevantArticles', address: '/collection/not-relevant' },
  { name: 'detectionJournal', address: '/collection/detection-journal' },
  { name: 'modelInstructions', address: '/collection/instructions' },
  { name: 'article', address: '/collection/articles/75' },
];

/** The two access screens, which have no navigation: outside the sweeps. */
export const ACCESS_ROUTES: readonly ListedRoute[] = [
  { name: 'logIn', address: '/log-in?next=%2F' },
  { name: 'choosePassword', address: '/choose-password' },
];
