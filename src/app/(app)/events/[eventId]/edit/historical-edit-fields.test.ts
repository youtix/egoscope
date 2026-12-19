import { describe, expect, it } from 'vitest';

import { eventIdOf, SOURCE_LINK_FIELD, sourceField } from './historical-edit-fields';

describe('sourceField', () => {
  it('[IMP-32] names each part of a source row under the key of its row', () => {
    expect(sourceField(3, 'url')).toBe('sources.3.url');
    expect(sourceField(12, 'zone')).toBe('sources.12.zone');
  });
});

describe('SOURCE_LINK_FIELD', () => {
  it.each([
    ['sources.0.url', '0'],
    ['sources.123456.url', '123456'],
  ])('[IMP-32] reads the key of the source row of the link field %s', (name, key) => {
    expect(SOURCE_LINK_FIELD.exec(name)?.groups?.['key']).toBe(key);
  });

  it.each([
    'sources.1234567.url',
    'sources..url',
    'sources.a.url',
    'sources.1.outlet',
    'sources.1.urls',
    'my.sources.1.url',
    'sources.1-url',
  ])('[IMP-32] names no source row for the field %s', (name) => {
    expect(SOURCE_LINK_FIELD.exec(name)).toBeNull();
  });
});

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
