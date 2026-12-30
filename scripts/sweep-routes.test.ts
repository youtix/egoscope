import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';

import { ACCESS_ROUTES, LOT_1_ROUTES, LOT_2_ROUTES, OBJECT_ROUTES } from '../e2e/sweeps/routes';
import { sweepRouteProblems } from './sweep-routes';

const PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const TYPE = 'media-storm';

// The arguments of each builder of `paths` that takes some, one list per address that it gives.
// A builder that is not here is called without any: a new one gives an address that no list
// of the sweeps holds, whatever it takes.
const ARGUMENTS: Readonly<Record<string, readonly (readonly (string | number)[])[]>> = {
  logIn: [['/']],
  player: [[PLAYER]],
  editPlayer: [[PLAYER]],
  deletePlayerData: [[PLAYER]],
  profile: [[PLAYER, TYPE]],
  case: [[7]],
  event: [[12]],
  correctEvent: [[12]],
  withdrawEvent: [[12]],
  request: [[31]],
  importResult: [[31]],
  importSummary: [[31, 4]],
  typeSheet: [[TYPE]],
  editTypeSheet: [[TYPE]],
  validateType: [[TYPE]],
  splitType: [[TYPE]],
  eventsToReview: [[TYPE]],
  generalTrend: [[TYPE]],
  journal: [[], [8]],
  alertSheet: [[40]],
  pressSource: [[52]],
  collectionRun: [[63]],
  article: [[75]],
};

/** The addresses that the builders of `builders` give, by name. */
function addressesOf(builders: Readonly<Record<string, unknown>>) {
  return Object.fromEntries(
    Object.entries(builders).map(([name, build]) => [
      name,
      (ARGUMENTS[name] ?? [[]]).map((args) =>
        typeof build === 'function' ? String(Reflect.apply(build, undefined, args)) : '',
      ),
    ]),
  );
}

const LISTS = {
  'The Lot 1 list': LOT_1_ROUTES,
  'The Lot 2 list': LOT_2_ROUTES,
  'The list of the access screens': ACCESS_ROUTES,
};

describe('the routes of the sweeps', () => {
  it('hold every address that paths builds, each under its builder and in one list', () => {
    expect(sweepRouteProblems(addressesOf(paths), LISTS)).toStrictEqual([]);
  });

  it('hold 35 addresses of Lot 1, 18 of them of one object, 16 of Lot 2 and the two access screens', () => {
    expect(
      [LOT_1_ROUTES, OBJECT_ROUTES, LOT_2_ROUTES, ACCESS_ROUTES].map(({ length }) => length),
    ).toStrictEqual([35, 18, 16, 2]);
  });

  it('miss a builder that paths gains, whether it takes an identifier or not', () => {
    const grown = {
      ...paths,
      seasons: () => '/seasons',
      season: (seasonId: number) => `/seasons/${String(seasonId)}`,
    };

    expect(sweepRouteProblems(addressesOf(grown), LISTS)).toStrictEqual([
      'No list holds /seasons, which seasons builds.',
      'No list holds /seasons/undefined, which season builds.',
    ]);
  });
});

describe('sweepRouteProblems', () => {
  const BUILT = { home: ['/'], journal: ['/journal', '/journal?entry=8'], alerts: ['/alerts'] };
  const HOME = { name: 'home', address: '/' };
  const JOURNAL = { name: 'journal', address: '/journal' };
  const ENTRY = { name: 'journal', address: '/journal?entry=8' };
  const ALERTS = { name: 'alerts', address: '/alerts' };

  it('finds nothing when each address is in one list, a builder with two addresses included', () => {
    expect(
      sweepRouteProblems(BUILT, { First: [HOME, JOURNAL, ENTRY], Second: [ALERTS] }),
    ).toStrictEqual([]);
  });

  it('names an address that no list holds, one of the two of a builder included', () => {
    expect(sweepRouteProblems(BUILT, { First: [HOME, JOURNAL], Second: [ALERTS] })).toStrictEqual([
      'No list holds /journal?entry=8, which journal builds.',
    ]);
  });

  it('names a listed address that its builder does not give, or whose builder is gone', () => {
    const settings = { name: 'settings', address: '/settings' };
    const other = { name: 'home', address: '/home' };

    expect(
      sweepRouteProblems(BUILT, {
        First: [HOME, other, JOURNAL, ENTRY],
        Second: [ALERTS, settings],
      }),
    ).toStrictEqual([
      'First holds /home, which home does not build.',
      'Second holds /settings, which settings does not build.',
    ]);
  });

  it('names a builder in two lists once, with both', () => {
    expect(
      sweepRouteProblems(BUILT, { First: [HOME, JOURNAL, ENTRY], Second: [ALERTS, JOURNAL] }),
    ).toStrictEqual(['journal is in several lists: First, Second.']);
  });
});
