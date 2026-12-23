import { describe, expect, it } from 'vitest';

import { parameterFormOf } from './schema';

// The largest version that the integer column holds, and the first beyond it.
const LARGEST_VERSION = '2147483647';
const BEYOND_LARGEST_VERSION = '2147483648';

/** A form of the parameters screen with these fields. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

describe('parameterFormOf', () => {
  it('[CL-IHM-18] reads the key and the version that the screen showed, the value left to the parameters', () => {
    expect(
      parameterFormOf(form({ key: 'players.maxActive', version: '12', value: 'not read here' })),
    ).toStrictEqual({ key: 'players.maxActive', version: 12 });
    expect(parameterFormOf(form({ key: 'players.maxActive', version: '0' }))).toStrictEqual({
      key: 'players.maxActive',
      version: 0,
    });
    expect(
      parameterFormOf(form({ key: 'players.maxActive', version: LARGEST_VERSION })),
    ).toStrictEqual({ key: 'players.maxActive', version: 2_147_483_647 });
  });

  it.each([
    ['a missing key', { version: '3' }],
    ['a key sent as a file', { key: new Blob(['players.maxActive']), version: '3' }],
    ['a missing version', { key: 'players.maxActive' }],
    ['a version with a leading zero', { key: 'players.maxActive', version: '03' }],
    ['a negative version', { key: 'players.maxActive', version: '-1' }],
    ['a fractional version', { key: 'players.maxActive', version: '1.5' }],
    [
      'a version beyond the integer column',
      { key: 'players.maxActive', version: BEYOND_LARGEST_VERSION },
    ],
  ])('[CL-IHM-18] refuses a form that no screen sends: %s', (_case, fields) => {
    expect(parameterFormOf(form(fields))).toBeUndefined();
  });
});
