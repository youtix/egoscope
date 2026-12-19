import { describe, expect, it } from 'vitest';

import { addressInputOf, zoneInputOf } from './form-input';

// The largest version that the integer column holds, and the first beyond it.
const LARGEST_VERSION = 2_147_483_647;
const LARGEST_VERSION_SENT = '2147483647';
const BEYOND_LARGEST_VERSION = '2147483648';

type Fields = readonly (readonly [string, string | Blob])[];

/** A form with these fields, in this order. */
function form(fields: Fields): FormData {
  const formData = new FormData();
  for (const [name, value] of fields) {
    formData.append(name, value);
  }
  return formData;
}

/** The zone form of Tokyo time, sent with `version`. */
const tokyoWith = (version: string | Blob): FormData =>
  form([
    ['zone', 'Asia/Tokyo'],
    ['version', version],
  ]);

describe('zoneInputOf', () => {
  it('[IHM-14] [CL-IHM-18] reads the zone as sent and the version as a number, and nothing else', () => {
    const sent = form([
      ['$ACTION_ID_1', ''],
      ['zone', 'Europe/Atlantis'],
      ['version', '12'],
    ]);

    expect(zoneInputOf(sent)).toStrictEqual({ zone: 'Europe/Atlantis', version: 12 });
  });

  it('[CL-IHM-18] reads the first and the largest versions that the column holds', () => {
    expect(zoneInputOf(tokyoWith('0'))).toStrictEqual({ zone: 'Asia/Tokyo', version: 0 });
    expect(zoneInputOf(tokyoWith(LARGEST_VERSION_SENT))).toStrictEqual({
      zone: 'Asia/Tokyo',
      version: LARGEST_VERSION,
    });
  });

  it('reads an empty zone as sent, so that the action refuses it in its field', () => {
    const sent = form([
      ['zone', ''],
      ['version', '5'],
    ]);

    expect(zoneInputOf(sent)).toStrictEqual({ zone: '', version: 5 });
  });

  it('reads the first value of a field that the form holds twice', () => {
    const sent = form([
      ['zone', 'Asia/Tokyo'],
      ['zone', 'Europe/Paris'],
      ['version', '2'],
      ['version', '3'],
    ]);

    expect(zoneInputOf(sent)).toStrictEqual({ zone: 'Asia/Tokyo', version: 2 });
  });

  it.each<readonly [string, Fields]>([
    ['no zone', [['version', '0']]],
    [
      'a zone that is a file',
      [
        ['zone', new Blob(['Europe/Paris'])],
        ['version', '0'],
      ],
    ],
    ['no version', [['zone', 'Asia/Tokyo']]],
  ])('refuses a form with %s, which no screen sends', (_, fields) => {
    expect(zoneInputOf(form(fields))).toBeUndefined();
  });

  it.each<readonly [string, string | Blob]>([
    ['empty', ''],
    ['a file', new Blob(['0'])],
    ['negative', '-1'],
    ['written with a leading zero', '01'],
    ['written with a sign', '+1'],
    ['written with spaces', ' 1 '],
    ['not whole', '1.5'],
    ['in hexadecimal', '0x1'],
    ['beyond the column', BEYOND_LARGEST_VERSION],
    ['of eleven digits', '10000000000'],
  ])('refuses a form whose version is %s, which no screen sends', (_, version) => {
    expect(zoneInputOf(tokyoWith(version))).toBeUndefined();
  });
});

describe('addressInputOf', () => {
  it('[IHM-44] reads the address as sent, the empty one included, and the version as a number', () => {
    const http = form([
      ['address', 'http://research.example'],
      ['version', '7'],
    ]);
    const empty = form([
      ['address', ''],
      ['version', '0'],
    ]);

    expect(addressInputOf(http)).toStrictEqual({ address: 'http://research.example', version: 7 });
    expect(addressInputOf(empty)).toStrictEqual({ address: '', version: 0 });
  });

  it.each<readonly [string, Fields]>([
    ['no address', [['version', '0']]],
    [
      'an address that is a file',
      [
        ['address', new Blob(['https://a.example'])],
        ['version', '0'],
      ],
    ],
    ['no version', [['address', 'https://research.example']]],
    [
      'a version with a leading zero',
      [
        ['address', ''],
        ['version', '00'],
      ],
    ],
    [
      'a version beyond the column',
      [
        ['address', ''],
        ['version', BEYOND_LARGEST_VERSION],
      ],
    ],
  ])('refuses a form with %s, which no screen sends', (_, fields) => {
    expect(addressInputOf(form(fields))).toBeUndefined();
  });
});
