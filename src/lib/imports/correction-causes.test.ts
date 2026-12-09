import { describe, expect, it } from 'vitest';

import { readDate } from '@/lib/ai-exchange';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { unchangedSources } from './correction-causes';

import type { ResearchEvent, ResearchSource } from '@/lib/ai-exchange';

const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const TIMED_LINK = 'https://daily.example.org/storm';
const NOVEMBER_20 = toIsoDate('2024-11-20');
// 23:00 UTC on 20 November 2024, 18:00 in New York.
const EVENING = toEpochMs(Date.UTC(2024, 10, 20, 23));

// Two stored sources: one dated to the day, with its outlet and title; one with a time,
// without them.
const STORED = [
  {
    url: STORED_LINK,
    outlet: 'News',
    title: 'Storm',
    publicationDate: { on: NOVEMBER_20, at: null },
  },
  {
    url: TIMED_LINK,
    outlet: null,
    title: null,
    publicationDate: { on: NOVEMBER_20, at: EVENING, offsetMinutes: -300 },
  },
] as const;

/** A source as the checks read it, its texts as typed. */
function typed(
  url: string,
  date: string,
  texts: Readonly<{ outlet?: string; title?: string }> = {},
): ResearchSource {
  return { url, outlet: texts.outlet, title: texts.title, publicationDate: readDate(date) };
}

/** The corrected event as the checks read it, with these sources alone. */
function withSources(sources: readonly ResearchSource[]): ResearchEvent {
  return {
    eventType: 'media-storm',
    publicDate: readDate('2024-11-20'),
    description: 'Every outlet covered the player on the same day.',
    sources,
    context: { injuryReturn: undefined, gameStakes: undefined, detail: undefined },
    researchConfidence: undefined,
    unverifiedNote: undefined,
  };
}

const AS_STORED = { outlet: 'News', title: 'Storm' } as const;

describe('unchangedSources', () => {
  it('[IMP-32] finds the stored source that a source leaves as it is, by its link, outlet and title once trimmed, and by the same day and instant, whatever its position', () => {
    const sources = [
      typed(` ${TIMED_LINK} `, '2024-11-20T20:00:00-03:00'),
      typed(STORED_LINK, '2024-11-20', { outlet: ' News ', title: 'Storm ' }),
    ];

    expect(unchangedSources(STORED, withSources(sources))).toStrictEqual([
      { position: 2, source: STORED[1] },
      { position: 1, source: STORED[0] },
    ]);
  });

  it('[IMP-32] leaves each stored source as it is once, in the corrected order, so that a copy of it is an added source', () => {
    const asStored = typed(STORED_LINK, '2024-11-20', AS_STORED);
    const timed = typed(TIMED_LINK, '2024-11-20T18:00:00-05:00');

    expect(unchangedSources(STORED, withSources([asStored, timed, asStored, timed]))).toStrictEqual(
      [
        { position: 1, source: STORED[0] },
        { position: 2, source: STORED[1] },
        undefined,
        undefined,
      ],
    );
  });

  it.each([
    ['another link', typed(`${STORED_LINK}/more`, '2024-11-20', AS_STORED)],
    ['another outlet', typed(STORED_LINK, '2024-11-20', { ...AS_STORED, outlet: 'Daily' })],
    ['no outlet', typed(STORED_LINK, '2024-11-20', { title: 'Storm' })],
    ['another title', typed(STORED_LINK, '2024-11-20', { ...AS_STORED, title: 'Calm' })],
    ['another day', typed(STORED_LINK, '2024-11-21', AS_STORED)],
    ['a time where none is stored', typed(STORED_LINK, '2024-11-20T12:00:00+00:00', AS_STORED)],
    ['a date that cannot be read', typed(STORED_LINK, '20/11/2024', AS_STORED)],
    ['no time where one is stored', typed(TIMED_LINK, '2024-11-20')],
    ['another instant of the same day', typed(TIMED_LINK, '2024-11-20T17:00:00-05:00')],
    [
      'an outlet where none is stored',
      typed(TIMED_LINK, '2024-11-20T18:00:00-05:00', { outlet: 'Daily' }),
    ],
    [
      'a title where none is stored',
      typed(TIMED_LINK, '2024-11-20T18:00:00-05:00', { title: 'Calm' }),
    ],
  ])('[IMP-32] takes a source with %s for a changed one', (_case, source) => {
    expect(unchangedSources(STORED, withSources([source]))).toStrictEqual([undefined]);
  });
});
