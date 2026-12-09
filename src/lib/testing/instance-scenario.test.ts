import { describe, expect, it } from 'vitest';

import { INSTANCE_KEY } from './instance-scenario';

describe('INSTANCE_KEY', () => {
  it.each(['188785e9f1', '0000000000'])('accepts %j: ten lowercase hexadecimal digits', (key) => {
    expect(INSTANCE_KEY.test(key)).toBe(true);
  });

  it.each([
    ['an uppercase digit', '188785E9F1'],
    ['nine digits', '188785e9f'],
    ['eleven digits', '188785e9f10'],
    ['a leading space', ' 188785e9f1'],
    ['a letter that is no hexadecimal digit', '188785e9g1'],
  ])('refuses a key with %s: %j', (_case, key) => {
    expect(INSTANCE_KEY.test(key)).toBe(false);
  });
});
