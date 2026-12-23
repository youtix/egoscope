import { describe, expect, it } from 'vitest';

import { profilesQueryOf } from './schema';

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';

describe('profilesQueryOf', () => {
  it('[IHM-49] [CA-IHM-12] reads the verdict, the player and the type that the address filters', () => {
    expect(
      profilesQueryOf({ verdict: 'probable', player: PLAYER_ID, type: 'media-storm' }),
    ).toStrictEqual({
      verdict: 'probable',
      playerId: PLAYER_ID,
      eventTypeId: 'media-storm',
      page: 1,
    });
    expect(profilesQueryOf({ verdict: 'inconclusive' })).toStrictEqual({
      verdict: 'inconclusive',
      playerId: null,
      eventTypeId: null,
      page: 1,
    });
    expect(profilesQueryOf({ verdict: 'possible' }).verdict).toBe('possible');
  });

  it('[IHM-49] applies no filter without parameters, or for a value that is empty, repeated or outside the verdict levels', () => {
    const none = { verdict: null, playerId: null, eventTypeId: null, page: 1 };

    expect(profilesQueryOf({})).toStrictEqual(none);
    expect(profilesQueryOf({ verdict: '', player: '', type: '' })).toStrictEqual(none);
    expect(
      profilesQueryOf({
        verdict: ['probable', 'possible'],
        player: [PLAYER_ID, PLAYER_ID],
        type: ['media-storm'],
      }),
    ).toStrictEqual(none);
    expect(profilesQueryOf({ verdict: 'Probable' })).toStrictEqual(none);
    expect(profilesQueryOf({ verdict: 'likely', player: PLAYER_ID })).toStrictEqual({
      ...none,
      playerId: PLAYER_ID,
    });
  });

  it('[IHM-18] reads the page that the address names', () => {
    expect(profilesQueryOf({ page: '3', verdict: 'probable' })).toStrictEqual({
      verdict: 'probable',
      playerId: null,
      eventTypeId: null,
      page: 3,
    });
  });

  it('[IHM-18] reads the first page for a page that is not a whole number of at least 1', () => {
    const pages = [undefined, '', ['2', '2'], ['3'], '0', '-2', '1.5', 'two', '9007199254740993'];

    expect(pages.map((page) => profilesQueryOf({ page }).page)).toStrictEqual(pages.map(() => 1));
  });
});
