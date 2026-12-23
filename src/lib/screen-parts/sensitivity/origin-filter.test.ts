import { describe, expect, it } from 'vitest';

import { caseOriginOf, keepOrigin, originField } from './origin-filter';

import type { CaseGroups, CaseLine } from '@/lib/sensitivity';

/** A case of `origin` awaiting its game, of which the filter reads only the origin. */
const caseOf = (id: number, origin: CaseLine['origin']): CaseLine => ({
  id,
  playerId: '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f',
  eventTypeId: 'media-storm',
  origin,
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  criteria: [],
  events: [],
  referenceInstantAt: null,
  referenceInstantOrigin: 'known_in_advance',
  measuredGame: null,
  minutes: null,
  performanceIndex: null,
  baseline: {
    season: null,
    phase: null,
    gameCount: null,
    mean: null,
    standardDeviation: null,
    status: null,
    isPartial: null,
  },
  normalizedGap: null,
  gapStatus: null,
});

describe('caseOriginOf', () => {
  it('[IHM-46] reads the origin that the address names once', () => {
    expect(caseOriginOf({ origin: 'historical' })).toBe('historical');
    expect(caseOriginOf({ origin: 'tracked', page: '2' })).toBe('tracked');
  });

  it('[IHM-46] applies no filter for an address that names no origin, an empty, repeated or unknown one', () => {
    expect([
      caseOriginOf({}),
      caseOriginOf({ origin: '' }),
      caseOriginOf({ origin: ['tracked', 'tracked'] }),
      caseOriginOf({ origin: 'detected' }),
      caseOriginOf({ origin: 'Tracked' }),
    ]).toStrictEqual([null, null, null, null, null]);
  });
});

describe('originField', () => {
  it('[IHM-46] offers every origin first, then each origin by its label, showing the one that applies', () => {
    expect(originField('tracked')).toStrictEqual({
      kind: 'choice',
      name: 'origin',
      label: 'Origin',
      options: [
        { value: '', label: 'Every origin' },
        { value: 'historical', label: 'Historical' },
        { value: 'tracked', label: 'Tracked' },
      ],
      value: 'tracked',
    });
    expect(originField(null)).toMatchObject({ value: '' });
  });
});

describe('keepOrigin', () => {
  const groups: CaseGroups = {
    measured: [caseOf(1, 'historical'), caseOf(2, 'tracked'), caseOf(3, 'historical')],
    excluded: [caseOf(4, 'tracked')],
    notMeasurable: [caseOf(5, 'historical')],
    awaitingGame: [caseOf(6, 'tracked'), caseOf(7, 'tracked')],
  };
  const ids = (kept: CaseGroups) =>
    Object.values(kept).map((lines: readonly CaseLine[]) => lines.map(({ id }) => id));

  it('[IHM-46] keeps the cases of the origin chosen in each group, in their order', () => {
    expect(ids(keepOrigin(groups, 'historical'))).toStrictEqual([[1, 3], [], [5], []]);
    expect(ids(keepOrigin(groups, 'tracked'))).toStrictEqual([[2], [4], [], [6, 7]]);
  });

  it('[IHM-46] keeps every case while no origin is chosen', () => {
    expect(keepOrigin(groups, null)).toBe(groups);
  });
});
