import { describe, expect, it } from 'vitest';

import { runIdOf } from './run-id';

describe('runIdOf', () => {
  it('[CL-IHM-19] reads a whole number of at least 1 that the identity column can hold', () => {
    expect(['1', '41', '2147483647'].map((segment) => runIdOf(segment))).toStrictEqual([
      1, 41, 2_147_483_647,
    ]);
  });

  it('[CL-IHM-19] names no run for any other segment, a number past the column included', () => {
    expect(
      ['abc', '0', '07', '-3', '4.5', '', '2147483648', '99999999999'].map((segment) =>
        runIdOf(segment),
      ),
    ).toStrictEqual([null, null, null, null, null, null, null, null]);
  });
});
