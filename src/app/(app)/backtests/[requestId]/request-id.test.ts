import { describe, expect, it } from 'vitest';

import { requestIdOf } from './request-id';

describe('requestIdOf', () => {
  it('[CL-IHM-19] reads a whole number from 1 to the largest identifier of the column', () => {
    expect(['1', '42', '2147483647'].map((segment) => requestIdOf(segment))).toStrictEqual([
      1, 42, 2_147_483_647,
    ]);
  });

  it('[CL-IHM-19] names no request for a text that is not a whole number of at least 1', () => {
    expect(
      ['abc', '', '0', '-3', '1.5', '007', '1e3', ' 4', '4 ', '0x10'].map((segment) =>
        requestIdOf(segment),
      ),
    ).toStrictEqual(Array.from({ length: 10 }, () => null));
  });

  it('[CL-IHM-19] names no request beyond the identifier that the integer column holds', () => {
    expect(
      ['2147483648', '99999999999', '12345678901234567890'].map((segment) => requestIdOf(segment)),
    ).toStrictEqual([null, null, null]);
  });
});
