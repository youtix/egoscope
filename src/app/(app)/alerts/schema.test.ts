import { describe, expect, it } from 'vitest';

import { readAddress } from './schema';

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const OPEN_PERIOD = { from: null, to: null };
const NO_FILTER = {
  playerId: null,
  eventTypeId: null,
  verdict: null,
  period: OPEN_PERIOD,
  lateOnly: false,
};
const NO_DAYS = { from: '', to: '' };
const UNREADABLE = 'This date cannot be read: choose a day in the field.';
const ENDS_BEFORE_START =
  'The last day is before the first day: choose the first day or a later one.';

describe('readAddress', () => {
  it('[IHM-33] reads the player, the type, the verdict, the period and the late sheets that the address filters', () => {
    expect(
      readAddress({
        player: PLAYER_ID,
        type: 'media-storm',
        verdict: 'probable',
        from: '2026-11-18',
        to: '2026-11-20',
        late: 'on',
      }),
    ).toStrictEqual({
      query: {
        playerId: PLAYER_ID,
        eventTypeId: 'media-storm',
        verdict: 'probable',
        period: { from: '2026-11-18', to: '2026-11-20' },
        lateOnly: true,
      },
      days: { from: '2026-11-18', to: '2026-11-20' },
      errors: {},
    });
    expect(
      ['inconclusive', 'possible', 'probable'].map(
        (verdict) => readAddress({ verdict }).query.verdict,
      ),
    ).toStrictEqual(['inconclusive', 'possible', 'probable']);
  });

  it('[IHM-33] applies no filter, and refuses nothing, without parameters or for a choice that is empty, repeated or outside its list', () => {
    const none = { query: NO_FILTER, days: NO_DAYS, errors: {} };

    expect(readAddress({})).toStrictEqual(none);
    expect(
      readAddress({ player: '', type: '', verdict: '', from: '', to: '', late: '' }),
    ).toStrictEqual(none);
    expect(
      readAddress({
        player: [PLAYER_ID, PLAYER_ID],
        type: ['media-storm'],
        verdict: ['probable', 'possible'],
        late: ['on', 'on'],
      }),
    ).toStrictEqual(none);
    expect(readAddress({ verdict: 'Probable', late: 'yes' })).toStrictEqual(none);
  });

  it('[IHM-33] [TRV-72] leaves open the bound of the period that the address does not give', () => {
    expect(readAddress({ from: '2026-11-18', to: '' })).toMatchObject({
      query: { period: { from: '2026-11-18', to: null } },
      days: { from: '2026-11-18', to: '' },
      errors: {},
    });
    expect(readAddress({ to: '2026-11-20' })).toMatchObject({
      query: { period: { from: null, to: '2026-11-20' } },
      days: { from: '', to: '2026-11-20' },
      errors: {},
    });
  });

  it('[IHM-49] refuses a day that cannot be read, on its own field, and applies no period', () => {
    expect(readAddress({ from: 'yesterday', to: '2026-11-20' })).toStrictEqual({
      query: NO_FILTER,
      days: { from: 'yesterday', to: '2026-11-20' },
      errors: { from: UNREADABLE },
    });
    expect(readAddress({ from: 'yesterday', to: 'tomorrow' })).toStrictEqual({
      query: NO_FILTER,
      days: { from: 'yesterday', to: 'tomorrow' },
      errors: { from: UNREADABLE, to: UNREADABLE },
    });
  });

  it('[IHM-33] [IHM-49] keeps the player, the type, the verdict and the late mark of an address whose period is refused', () => {
    const others = { player: PLAYER_ID, type: 'media-storm', verdict: 'possible', late: 'on' };

    expect(readAddress({ ...others, from: '2026-11-18', to: 'tomorrow' })).toStrictEqual({
      query: {
        playerId: PLAYER_ID,
        eventTypeId: 'media-storm',
        verdict: 'possible',
        period: OPEN_PERIOD,
        lateOnly: true,
      },
      days: { from: '2026-11-18', to: 'tomorrow' },
      errors: { to: UNREADABLE },
    });
  });

  it('[IHM-49] refuses a repeated day, which its field shows empty, and an end before the start, on the last day', () => {
    expect(readAddress({ from: ['2026-11-18', '2026-11-19'], to: '2026-11-20' })).toStrictEqual({
      query: NO_FILTER,
      days: { from: '', to: '2026-11-20' },
      errors: { from: UNREADABLE },
    });
    expect(readAddress({ from: '2026-11-18', to: ['2026-11-19', '2026-11-20'] })).toStrictEqual({
      query: NO_FILTER,
      days: { from: '2026-11-18', to: '' },
      errors: { to: UNREADABLE },
    });
    expect(readAddress({ from: '2026-11-20', to: '2026-11-18' })).toStrictEqual({
      query: NO_FILTER,
      days: { from: '2026-11-20', to: '2026-11-18' },
      errors: { to: ENDS_BEFORE_START },
    });
  });
});
