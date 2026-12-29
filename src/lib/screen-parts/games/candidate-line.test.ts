import { describe, expect, it } from 'vitest';

import { candidateLine } from './candidate-line';

import type { Candidate } from '@/lib/games';

const TEAM_NAMES: ReadonlyMap<number, string> = new Map([
  [2, 'Pine Valley Lynx'],
  [3, 'Redstone Comets'],
]);
const UNKNOWN_TEAM_ID = 99;
// A candidate of whom the directory gives the name alone.
const NAME_ALONE: Candidate = {
  sourcePlayerRef: 'p90',
  displayName: 'Orrin Talbec',
  currentTeamId: null,
  teamIds: [],
  firstSeason: null,
  lastSeason: null,
  followedAs: null,
};

/** The line of the candidate of a name alone, with what `known` adds to it. */
const lineOf = (known: Partial<Candidate>): string =>
  candidateLine({ ...NAME_ALONE, ...known }, TEAM_NAMES);

describe('the line of a mapping candidate', () => {
  it('[JOU-10] [IHM-66] writes his name, his teams in the order given, then his one season', () => {
    expect(lineOf({ teamIds: [3, 2], firstSeason: '2025-26', lastSeason: '2025-26' })).toBe(
      'Orrin Talbec, Redstone Comets, Pine Valley Lynx, season 2025-26',
    );
  });

  it('[JOU-10] [IHM-66] writes several seasons from the first to the last', () => {
    expect(lineOf({ firstSeason: '2023-24', lastSeason: '2025-26' })).toBe(
      'Orrin Talbec, seasons 2023-24 to 2025-26',
    );
  });

  it.each([
    ['first', { firstSeason: null, lastSeason: '2025-26' }],
    ['last', { firstSeason: '2023-24', lastSeason: null }],
  ])('[JOU-10] [IHM-66] writes no season when the %s is not known', (_which, seasons) => {
    expect(lineOf({ teamIds: [2], ...seasons })).toBe('Orrin Talbec, Pine Valley Lynx');
  });

  it('[JOU-10] [IHM-66] leaves out a team whose name is not known, and keeps the other', () => {
    expect(lineOf({ teamIds: [UNKNOWN_TEAM_ID, 2] })).toBe('Orrin Talbec, Pine Valley Lynx');
  });

  it('[JOU-10] [CL-JOU-04] says last, after his teams and seasons, whom he is followed as already', () => {
    expect(
      lineOf({
        teamIds: [3],
        firstSeason: '2023-24',
        lastSeason: '2024-25',
        followedAs: { playerId: '7f1c1c4e-5a55-4d0f-9f0e-0c1b2a3d4e5f', displayName: 'O. Talbec' },
      }),
    ).toBe(
      'Orrin Talbec, Redstone Comets, seasons 2023-24 to 2024-25, already followed as O. Talbec',
    );
  });

  it('[JOU-10] [IHM-66] writes a name alone when nothing else is known', () => {
    expect(lineOf({})).toBe('Orrin Talbec');
  });
});
