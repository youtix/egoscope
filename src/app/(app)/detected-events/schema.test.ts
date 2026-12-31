import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';

import { detectedEventsQueryOf, FIRST_PAGE, PARAMS, STATUSES } from './schema';

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const NONE = { status: null, playerId: null, eventTypeId: null, page: 1 };

describe('detectedEventsQueryOf', () => {
  it('[IHM-32] names the four parameters, the first page and the two statuses in the order of the glossary', () => {
    expect(PARAMS).toStrictEqual({
      status: 'status',
      player: 'player',
      type: 'type',
      page: 'page',
    });
    expect(FIRST_PAGE).toBe(1);
    expect(STATUSES).toStrictEqual(['detected', 'dismissed']);
  });

  it('[IHM-32] reads the player of the address that the player page links to', () => {
    const address = new URL(paths.detectedEvents(PLAYER_ID), 'http://app.test');

    expect(address.pathname).toBe('/detected-events');
    expect(detectedEventsQueryOf(Object.fromEntries(address.searchParams))).toStrictEqual({
      ...NONE,
      playerId: PLAYER_ID,
    });
  });

  it.each([
    ['the status detected', { status: 'detected' }, { status: 'detected' }],
    ['the status dismissed', { status: 'dismissed' }, { status: 'dismissed' }],
    ['the player', { player: PLAYER_ID }, { playerId: PLAYER_ID }],
    ['the type', { type: 'media-storm' }, { eventTypeId: 'media-storm' }],
    [
      'the three filters together',
      { status: 'dismissed', player: PLAYER_ID, type: 'media-storm' },
      { status: 'dismissed', playerId: PLAYER_ID, eventTypeId: 'media-storm' },
    ],
  ])('[IHM-32] filters on %s', (_name, params, read) => {
    expect(detectedEventsQueryOf(params)).toStrictEqual({ ...NONE, ...read });
  });

  it.each([
    ['no parameter', {}],
    ['a status outside the two', { status: 'historical' }],
    ['a status in another case', { status: 'Detected' }],
    ['an empty status', { status: '' }],
    ['a repeated status', { status: ['detected', 'dismissed'] }],
    ['an empty player', { player: '' }],
    ['a repeated player', { player: [PLAYER_ID, PLAYER_ID] }],
    ['an empty type', { type: '' }],
    ['a repeated type', { type: ['media-storm'] }],
    ['a missing value', { status: undefined, player: undefined, type: undefined }],
  ])('[IHM-32] applies no filter for %s', (_name, params) => {
    expect(detectedEventsQueryOf(params)).toStrictEqual(NONE);
  });

  it('[IHM-18] reads the page that the address names, beside the filters', () => {
    expect(detectedEventsQueryOf({ page: '3', status: 'detected' })).toStrictEqual({
      ...NONE,
      status: 'detected',
      page: 3,
    });
  });

  it.each([
    ['no page', undefined],
    ['an empty page', ''],
    ['a repeated page', ['2', '2']],
    ['a page in a list', ['3']],
    ['the page zero', '0'],
    ['a negative page', '-2'],
    ['a fraction', '1.5'],
    ['a word', 'two'],
    ['an unsafe number', '9007199254740993'],
  ])('[IHM-18] reads the first page for %s', (_name, page) => {
    expect(detectedEventsQueryOf({ page })).toStrictEqual(NONE);
  });
});
