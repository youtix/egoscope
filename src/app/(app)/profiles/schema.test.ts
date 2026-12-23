import { describe, expect, it } from 'vitest';

import { profilesQueryOf } from './schema';

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';

describe('profilesQueryOf', () => {
  it('[IHM-49] [CA-IHM-12] reads the verdict, the player and the type that the address filters', () => {
    expect(
      profilesQueryOf({ verdict: 'probable', player: PLAYER_ID, type: 'media-storm' }),
    ).toStrictEqual({ verdict: 'probable', playerId: PLAYER_ID, eventTypeId: 'media-storm' });
    expect(profilesQueryOf({ verdict: 'inconclusive' })).toStrictEqual({
      verdict: 'inconclusive',
      playerId: null,
      eventTypeId: null,
    });
    expect(profilesQueryOf({ verdict: 'possible' }).verdict).toBe('possible');
  });

  it('[IHM-49] applies no filter without parameters, or for a value that is empty, repeated or outside the verdict levels', () => {
    const none = { verdict: null, playerId: null, eventTypeId: null };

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
});
