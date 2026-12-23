import { describe, expect, it } from 'vitest';

import { toIsoDate } from '@/lib/time';

import { distributionOf } from './preview-distribution';

import type { EventSeason, FiledEvent } from './preview-distribution';
import type { RetainedPeriod, SeasonSpan } from '@/lib/stats-engine';

const MEDIA_STORM = 'media-storm';
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
const OFF_SEASON = 'summer-camp';
const SURVIVOR = 'press-conflict';

// Four stored seasons, the last still in progress.
const SPANS: readonly SeasonSpan[] = [
  { season: '2023-24', firstGameOn: toIsoDate('2023-10-24'), lastGameOn: toIsoDate('2024-06-17') },
  { season: '2024-25', firstGameOn: toIsoDate('2024-10-22'), lastGameOn: toIsoDate('2025-06-20') },
  { season: '2025-26', firstGameOn: toIsoDate('2025-10-21'), lastGameOn: toIsoDate('2026-06-19') },
  { season: '2026-27', firstGameOn: toIsoDate('2026-10-20'), lastGameOn: null },
];

const period = (eventTypeId: string, startOn: string, endOn: string): RetainedPeriod => ({
  eventTypeId,
  startOn: toIsoDate(startOn),
  endOn: toIsoDate(endOn),
});

const inSeason = (season: string): EventSeason => ({ kind: 'season', season });

const filed = (eventTypeId: string, seasons: readonly EventSeason[]): readonly FiledEvent[] =>
  seasons.map((season) => ({ eventTypeId, season }));

describe('the distribution of the events to add by type and season', () => {
  it('[BKT-28] [IMP-22] lists every stored season of the retained period of each covered type, bounds included, those without any event and the types without one too', () => {
    const coverage = [
      period(MEDIA_STORM, '2024-07-01', '2026-06-30'),
      period(DISPUTE, '2024-06-17', '2024-10-22'),
      period(RUMOR, '2026-11-01', '2027-03-01'),
      period(OFF_SEASON, '2024-06-18', '2024-10-21'),
    ];

    const distribution = distributionOf(
      filed(MEDIA_STORM, [inSeason('2025-26'), inSeason('2025-26')]),
      coverage,
      SPANS,
    );

    expect(distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [
          { season: '2024-25', count: 0 },
          { season: '2025-26', count: 2 },
        ],
        toConfirm: [],
      },
      {
        eventTypeId: DISPUTE,
        seasons: [
          { season: '2023-24', count: 0 },
          { season: '2024-25', count: 0 },
        ],
        toConfirm: [],
      },
      { eventTypeId: RUMOR, seasons: [{ season: '2026-27', count: 0 }], toConfirm: [] },
      { eventTypeId: OFF_SEASON, seasons: [], toConfirm: [] },
    ]);
  });

  it('[CL-IMP-21] [IMP-22] lists a type outside the coverage from the first to the last season that holds one of its events, in their order, a season of an event that no span gives included, and no stored season before or after them', () => {
    const earlier: SeasonSpan = {
      season: '2021-22',
      firstGameOn: toIsoDate('2021-10-19'),
      lastGameOn: toIsoDate('2022-06-16'),
    };

    const distribution = distributionOf(
      [
        ...filed(MEDIA_STORM, [inSeason('2024-25')]),
        ...filed(SURVIVOR, [inSeason('2025-26'), inSeason('2022-23'), inSeason('2025-26')]),
      ],
      [period(MEDIA_STORM, '2024-10-22', '2024-10-22')],
      [earlier, ...SPANS],
    );

    expect(distribution).toStrictEqual([
      { eventTypeId: MEDIA_STORM, seasons: [{ season: '2024-25', count: 1 }], toConfirm: [] },
      {
        eventTypeId: SURVIVOR,
        seasons: [
          { season: '2022-23', count: 1 },
          { season: '2023-24', count: 0 },
          { season: '2024-25', count: 0 },
          { season: '2025-26', count: 2 },
        ],
        toConfirm: [],
      },
    ]);
  });

  it('[CL-IMP-36] [IMP-22] gives one row "season to confirm" per pair of candidate seasons of a type, in the order first met', () => {
    const later: EventSeason = { kind: 'season_to_confirm', candidates: ['2027-28', '2028-29'] };
    const earlier: EventSeason = { kind: 'season_to_confirm', candidates: ['2019-20', '2020-21'] };

    const distribution = distributionOf(filed(MEDIA_STORM, [later, earlier, later]), [], []);

    expect(distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [],
        toConfirm: [
          { candidates: ['2027-28', '2028-29'], count: 2 },
          { candidates: ['2019-20', '2020-21'], count: 1 },
        ],
      },
    ]);
  });
});
