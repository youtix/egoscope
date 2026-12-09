import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { instantOf, instantOrNull, required } from './stored-values';

const AT = toEpochMs(Date.UTC(2026, 10, 10, 0, 30));

describe('the stored values of tracking', () => {
  it('[CL-SUI-13] gives a stored instant back as its epoch milliseconds, an absent one as null', () => {
    expect(instantOf(new Date(AT))).toBe(AT);
    expect(instantOrNull(new Date(AT))).toBe(AT);
    expect(instantOrNull(null)).toBeNull();
  });

  it('gives a present value back and throws on a value that the checks should have kept', () => {
    expect(required(0)).toBe(0);
    expect(() => required(null)).toThrow(
      'A stored value is missing despite the checks of its table.',
    );
    expect(() => required(undefined)).toThrow(
      'A stored value is missing despite the checks of its table.',
    );
  });
});
