import { describe, expect, it } from 'vitest';

import { validationQueryOf } from './schema';

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const TYPE_ID = 'media-storm';
const NO_FILTER = { playerId: null, eventTypeId: null };

describe('validationQueryOf', () => {
  it('[IHM-35] reads the player and the type that the address filters, each alone or both', () => {
    expect(validationQueryOf({ player: PLAYER_ID, type: TYPE_ID })).toStrictEqual({
      playerId: PLAYER_ID,
      eventTypeId: TYPE_ID,
    });
    expect(validationQueryOf({ player: PLAYER_ID })).toStrictEqual({
      playerId: PLAYER_ID,
      eventTypeId: null,
    });
    expect(validationQueryOf({ type: TYPE_ID })).toStrictEqual({
      playerId: null,
      eventTypeId: TYPE_ID,
    });
  });

  it('[IHM-35] applies no filter for a player or a type that is missing, empty or repeated, and keeps the other one', () => {
    expect(validationQueryOf({})).toStrictEqual(NO_FILTER);
    expect(validationQueryOf({ player: '', type: '' })).toStrictEqual(NO_FILTER);
    expect(
      validationQueryOf({ player: [PLAYER_ID, PLAYER_ID], type: [TYPE_ID, 'birthday'] }),
    ).toStrictEqual(NO_FILTER);
    expect(validationQueryOf({ player: '', type: TYPE_ID })).toStrictEqual({
      playerId: null,
      eventTypeId: TYPE_ID,
    });
    expect(validationQueryOf({ player: PLAYER_ID, type: [TYPE_ID] })).toStrictEqual({
      playerId: PLAYER_ID,
      eventTypeId: null,
    });
  });
});
