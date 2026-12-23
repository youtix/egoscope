import { describe, expect, it } from 'vitest';

import { eventIdOf } from './event-id';

describe('eventIdOf', () => {
  it.each([
    ['1', 1],
    ['2147483647', 2_147_483_647],
  ])('[CL-IHM-19] reads the event of the segment %s', (segment, id) => {
    expect(eventIdOf(segment)).toBe(id);
  });

  it.each(['0', '-1', '01', '1.5', 'abc', '', '2147483648', '99999999999'])(
    '[CL-IHM-19] names no event for the segment %s',
    (segment) => {
      expect(eventIdOf(segment)).toBeNull();
    },
  );
});
