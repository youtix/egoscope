import { describe, expect, it } from 'vitest';

import { leftAsShown } from './historical-edit-shown';

import type { ShownDates } from './historical-edit-shown';
import type { HistoricalCorrection, TypedSource } from '@/lib/imports';

const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const SECOND_LINK = 'https://daily.example.org/2024/11/20/storm';

// The form of an event whose public date is 3 November 2024 at 01:30 at -05:00, and whose
// two sources are the second 01:30 of that night in New York and a day alone.
const SHOWN: ShownDates = {
  publicDate: { on: '2024-11-03', time: '01:30', zone: 'Etc/GMT+5' },
  sources: [
    {
      url: STORED_LINK,
      outlet: 'News',
      title: '',
      published: { on: '2024-11-03', time: '01:30', zone: 'Etc/GMT+5' },
    },
    {
      url: SECOND_LINK,
      outlet: '',
      title: 'Storm',
      published: { on: '2024-11-04', time: '', zone: '' },
    },
  ],
};

// The two sources as the form posts them, left as shown.
const FIRST: TypedSource = {
  url: STORED_LINK,
  outlet: 'News',
  title: null,
  publication: { on: '2024-11-03', time: '01:30', timeZone: 'Etc/GMT+5' },
};
const SECOND: TypedSource = {
  url: SECOND_LINK,
  outlet: null,
  title: 'Storm',
  publication: { on: '2024-11-04', time: null, timeZone: null },
};

// The correction of a description, its public date and sources posted as shown.
const POSTED: HistoricalCorrection = {
  expectedVersion: 3,
  injuryReturn: 'unknown',
  gameStakes: 'high',
  description: 'A media storm after a heated interview.',
  publicDate: { on: '2024-11-03', time: '01:30', timeZone: 'Etc/GMT+5' },
  sources: [FIRST, SECOND],
};

// What is left of it once its public date and its sources are left out.
const WITHOUT_DATES: HistoricalCorrection = {
  expectedVersion: 3,
  injuryReturn: 'unknown',
  gameStakes: 'high',
  description: 'A media storm after a heated interview.',
};

describe('leftAsShown', () => {
  it('[IMP-32] [CL-IMP-31] leaves out a public date and sources posted as the form shows them', () => {
    expect(leftAsShown(POSTED, SHOWN)).toStrictEqual(WITHOUT_DATES);
  });

  it('[CL-IHM-21] keeps every field of an event that has no public date or sources to show', () => {
    expect(leftAsShown(POSTED, null)).toStrictEqual(POSTED);
  });

  it('[CL-IHM-21] adds no date or source to a correction of the context alone', () => {
    const context: HistoricalCorrection = { expectedVersion: 3, injuryReturn: 'yes' };

    expect(leftAsShown(context, SHOWN)).toStrictEqual(context);
  });

  it.each([
    ['its day alone', { on: '2024-11-04', time: '01:30', timeZone: 'Etc/GMT+5' }],
    ['its time alone', { on: '2024-11-03', time: '02:30', timeZone: 'Etc/GMT+5' }],
    ['its zone alone', { on: '2024-11-03', time: '01:30', timeZone: 'America/New_York' }],
    ['the removal of its time', { on: '2024-11-03', time: null, timeZone: 'Etc/GMT+5' }],
  ])('[IMP-32] [CL-IMP-31] keeps a public date that the owner changed: %s', (_case, changed) => {
    expect(leftAsShown({ ...POSTED, publicDate: changed }, SHOWN)).toStrictEqual({
      ...WITHOUT_DATES,
      publicDate: changed,
    });
  });

  it.each([
    ['its link', { ...FIRST, url: 'https://news.example.com/2024/11/03/storm' }],
    ['its outlet', { ...FIRST, outlet: 'Morning News' }],
    ['its outlet, removed', { ...FIRST, outlet: null }],
    ['its title, added', { ...FIRST, title: 'Storm' }],
    [
      'its publication day',
      { ...FIRST, publication: { on: '2024-11-02', time: '01:30', timeZone: 'Etc/GMT+5' } },
    ],
    [
      'its publication time',
      { ...FIRST, publication: { on: '2024-11-03', time: '01:45', timeZone: 'Etc/GMT+5' } },
    ],
    [
      'its publication zone',
      { ...FIRST, publication: { on: '2024-11-03', time: '01:30', timeZone: null } },
    ],
  ])('[IMP-32] keeps every source when the owner changed one: %s', (_case, changed) => {
    const sources = [changed, SECOND];

    expect(leftAsShown({ ...POSTED, sources }, SHOWN)).toStrictEqual({
      ...WITHOUT_DATES,
      sources,
    });
  });

  it.each([
    ['the last one removed', [FIRST]],
    ['the first one removed', [SECOND]],
    ['the two of them swapped', [SECOND, FIRST]],
    [
      'one added after them',
      [FIRST, SECOND, { ...SECOND, url: 'https://evening.example.net/2024/11/04/storm' }],
    ],
  ])('[IMP-32] keeps the sources posted in other rows than shown: %s', (_case, sources) => {
    expect(leftAsShown({ ...POSTED, sources }, SHOWN)).toStrictEqual({
      ...WITHOUT_DATES,
      sources,
    });
  });
});
