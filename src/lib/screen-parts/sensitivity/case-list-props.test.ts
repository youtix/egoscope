import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { caseListProps } from './case-list-props';
import { firstLabels } from './first-labels';

import type { CaseGroups, CaseLine } from '@/lib/sensitivity';

const PARIS = 'Europe/Paris';
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const OTHER_PLAYER_ID = '0b6f3c1e-2d4a-4e5f-9a8b-7c6d5e4f3a2b';
const PATH = `/players/${PLAYER_ID}/profiles/media-storm` as const;
/** An address of a case's sheet of the test's own, so that each link proves which one it took. */
const sampleCasePath = (caseId: number) => `/cases/sample-${String(caseId)}` as const;

// The second event of the valid case, and its reference instant: Tuesday 17 November
// 2026 at 09:30 in Paris.
const REFERENCE_AT = toEpochMs(Date.UTC(2026, 10, 17, 8, 30));
// The measured game: Wednesday 18 November 2026 at 01:30 in Paris, Tuesday evening in
// the US; then a game of Wednesday 25 November 2026 whose time is to be determined.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const TBD_TIP_OFF = toEpochMs(Date.UTC(2026, 10, 25, 17));

const NO_BASELINE: CaseLine['baseline'] = {
  season: null,
  phase: null,
  gameCount: null,
  mean: null,
  standardDeviation: null,
  status: null,
  isPartial: null,
};

/**
 * A historical valid case of two grouped events, measured against the Harbor City Gulls
 * at a gap of +1.26 on a final baseline.
 */
const VALID: CaseLine = {
  id: 12,
  playerId: PLAYER_ID,
  eventTypeId: 'media-storm',
  origin: 'historical',
  status: 'measured',
  statusReason: null,
  criteria: [],
  events: [
    {
      id: 40,
      origin: 'historical',
      referenceDateOn: toIsoDate('2026-11-16'),
      referenceAt: null,
      description: 'A storm over his comments on the coach',
    },
    {
      id: 41,
      origin: 'historical',
      referenceDateOn: toIsoDate('2026-11-17'),
      referenceAt: REFERENCE_AT,
      description: 'The storm reaches a second outlet',
    },
  ],
  referenceInstantAt: REFERENCE_AT,
  referenceInstantOrigin: 'known_instant',
  measuredGame: {
    id: 7,
    gameDay: toIsoDate('2026-11-17'),
    scheduledStartAt: TIP_OFF,
    isStartTimeTbd: false,
    season: '2026-27',
    opponent: { location: 'Harbor City', name: 'Gulls', abbreviation: 'HCG' },
  },
  minutes: 31,
  performanceIndex: 0.7514,
  baseline: {
    season: '2026-27',
    phase: 'regular_season',
    gameCount: 12,
    mean: 0.5,
    standardDeviation: 0.2,
    status: 'final',
    isPartial: false,
  },
  normalizedGap: 1.257,
  gapStatus: 'final',
};

/** A tracked case of a type known in advance, excluded by two criteria, its game to be timed. */
const EXCLUDED: CaseLine = {
  ...VALID,
  id: 13,
  origin: 'tracked',
  status: 'excluded',
  criteria: ['unusual_stakes', 'manual'],
  events: [
    {
      id: 42,
      origin: 'calendar',
      referenceDateOn: toIsoDate('2026-11-25'),
      referenceAt: null,
      description: 'His birthday',
    },
  ],
  referenceInstantAt: null,
  referenceInstantOrigin: 'known_in_advance',
  measuredGame: {
    id: 8,
    gameDay: toIsoDate('2026-11-25'),
    scheduledStartAt: TBD_TIP_OFF,
    isStartTimeTbd: true,
    season: '2026-27',
    opponent: null,
  },
  baseline: { ...VALID.baseline, status: 'provisional', isPartial: true },
  normalizedGap: -0.5,
  gapStatus: 'provisional',
};

/** A case awaiting the check of its precedence, which an uncertain precedence moved. */
const AWAITING: CaseLine = {
  ...VALID,
  id: 14,
  status: 'awaiting_game',
  statusReason: 'precedence_to_verify',
  events: [
    {
      id: 43,
      origin: 'historical',
      referenceDateOn: toIsoDate('2026-11-16'),
      referenceAt: null,
      description: 'A quarrel on a podcast',
    },
  ],
  referenceInstantOrigin: 'uncertain_precedence_shift',
  measuredGame: null,
  minutes: null,
  performanceIndex: null,
  baseline: NO_BASELINE,
  normalizedGap: null,
  gapStatus: null,
};

/** A case not measurable, its season not covered by the source, of the origin `origin`. */
const notMeasurable = (id: number, origin: CaseLine['origin']): CaseLine => ({
  ...AWAITING,
  id,
  origin,
  status: 'not_measurable',
  statusReason: 'season_not_covered',
  referenceInstantOrigin: 'date_only',
});

const ALL: CaseGroups = {
  measured: [VALID],
  excluded: [EXCLUDED],
  notMeasurable: [notMeasurable(15, 'historical'), notMeasurable(16, 'tracked')],
  awaitingGame: [AWAITING],
};

const NONE: CaseGroups = { measured: [], excluded: [], notMeasurable: [], awaitingGame: [] };

/** The props of the list of `groups` of `origin`, in Paris, the first part of its block. */
const propsOf = (groups: CaseGroups, origin: CaseLine['origin'] | null = null) =>
  caseListProps({
    groups,
    origin,
    path: PATH,
    casePath: sampleCasePath,
    zone: PARIS,
    isPlain: firstLabels(),
  });

/** The props of the group `key`. */
const groupOf = (props: ReturnType<typeof propsOf>, key: keyof CaseGroups) =>
  props.groups.find((group) => group.key === key);

/** The labels of a case's facts, then of its gap. */
const labelsOf = (item: ReturnType<typeof propsOf>['groups'][number]['cases'][number]) => [
  ...item.facts.map(({ label }) => label),
  ...(item.gap === null ? [] : [item.gap.label]),
];

/** The fact of a case's player on a trend's list, its label plain after the first. */
const playerFactOf = (name: string, isPlain: boolean) => ({
  key: 'player',
  label: { text: 'Player', term: 'followedPlayer', plain: isPlain },
  values: [name],
  marks: [],
});

describe('caseListProps', () => {
  it('[SEN-40] [IHM-24] [IHM-46] [VUE-05] writes a valid case: its events, its origin in full, its reference instant, its game with the US day and the opponent, its minutes, index and baseline, and its gap, which opens its page', () => {
    expect(groupOf(propsOf(ALL), 'measured')?.cases).toStrictEqual([
      {
        key: '12',
        href: '/cases/sample-12',
        events: [
          {
            key: '40',
            when: 'Mon 16 Nov 2026',
            description: 'A storm over his comments on the coach',
          },
          {
            key: '41',
            when: 'Tue 17 Nov 2026, 09:30',
            description: 'The storm reaches a second outlet',
          },
        ],
        facts: [
          { key: 'origin', label: { text: 'Origin' }, values: ['Historical'], marks: [] },
          {
            key: 'referenceInstant',
            label: { text: 'Reference instant', term: 'referenceInstant', plain: false },
            values: ['Tue 17 Nov 2026, 09:30'],
            marks: [],
          },
          {
            key: 'measuredGame',
            label: { text: 'Measured game', term: 'measuredGame', plain: false },
            values: [
              'Wed 18 Nov 2026, 01:30 — Tuesday evening in the US',
              'against Harbor City Gulls',
            ],
            marks: [],
          },
          { key: 'minutes', label: { text: 'MIN' }, values: ['31'], marks: [] },
          {
            key: 'index',
            label: { text: 'Index', term: 'performanceIndex', plain: false },
            values: ['0.751'],
            marks: [],
          },
          {
            key: 'baseline',
            label: { text: 'Season baseline', term: 'seasonBaseline', plain: false },
            values: ['2026-27', 'Regular season'],
            marks: [],
          },
        ],
        gap: {
          label: { text: 'Gap', term: 'normalizedGap', plain: false },
          value: 1.257,
          marks: [],
        },
      },
    ]);
  });

  it('[SEN-40] [IHM-24] [CA-IHM-11] [CL-SEN-02] writes an excluded case with its criteria, no reference instant for a type known in advance, a game without a time, and its provisional and partial marks', () => {
    const [excluded] = groupOf(propsOf(ALL), 'excluded')?.cases ?? [];

    expect(excluded?.events).toStrictEqual([
      { key: '42', when: 'Wed 25 Nov 2026', description: 'His birthday' },
    ]);
    expect(excluded?.facts.find(({ key }) => key === 'criteria')?.label).toStrictEqual({
      text: 'Criteria met',
    });
    expect(excluded?.facts.map(({ key, values, marks }) => ({ key, values, marks }))).toStrictEqual(
      [
        { key: 'origin', values: ['Tracked'], marks: [] },
        { key: 'criteria', values: ['Unusual stakes', 'Excluded by you'], marks: [] },
        { key: 'measuredGame', values: ['Wed 25 Nov 2026, time TBD'], marks: [] },
        { key: 'minutes', values: ['31'], marks: [] },
        { key: 'index', values: ['0.751'], marks: [] },
        {
          key: 'baseline',
          values: ['2026-27', 'Regular season'],
          marks: ['Provisional', 'partial'],
        },
      ],
    );
    expect(excluded?.gap?.marks).toStrictEqual(['Provisional']);
  });

  it('[SEN-40] [IHM-48] writes the reason of a case awaiting its game, its reference instant moved by an uncertain precedence, and that it has no measured game, minutes, index, baseline nor gap', () => {
    const [awaiting] = groupOf(propsOf(ALL), 'awaitingGame')?.cases ?? [];

    expect(awaiting?.facts.map(({ key, values, marks }) => ({ key, values, marks }))).toStrictEqual(
      [
        { key: 'origin', values: ['Historical'], marks: [] },
        { key: 'reason', values: ['Precedence to verify'], marks: [] },
        {
          key: 'referenceInstant',
          values: ['Tue 17 Nov 2026, 09:30'],
          marks: ['uncertain precedence'],
        },
        { key: 'measuredGame', values: ['No measured game'], marks: [] },
      ],
    );
    expect(awaiting?.gap).toBeNull();
    expect(awaiting?.facts.find(({ key }) => key === 'reason')?.label).toStrictEqual({
      text: 'Reason',
    });
  });

  it("[SEN-28] [SEN-40] names the player of each case first on a trend's list, the first label alone opening the definition, and leaves a case without a name as a profile lists it", () => {
    const list = (playerNames?: ReadonlyMap<string, string>) =>
      caseListProps({
        groups: { ...ALL, excluded: [{ ...EXCLUDED, playerId: OTHER_PLAYER_ID }] },
        origin: null,
        path: PATH,
        casePath: sampleCasePath,
        zone: PARIS,
        isPlain: firstLabels(),
        ...(playerNames !== undefined && { playerNames }),
      }).groups.flatMap(({ cases }) => cases.map(({ facts }) => facts));
    const names = new Map([
      [PLAYER_ID, 'Ansel Varga'],
      [OTHER_PLAYER_ID, 'Ilias Brenner'],
    ]);

    expect(list(names).map(([first]) => first)).toStrictEqual([
      playerFactOf('Ansel Varga', false),
      playerFactOf('Ilias Brenner', true),
      ...Array.from({ length: 3 }, () => playerFactOf('Ansel Varga', true)),
    ]);
    expect(list(names).map((facts) => facts.slice(1))).toStrictEqual(list());
    expect(list(new Map())).toStrictEqual(list());
    expect(list().map(([first]) => first?.key)).toStrictEqual(
      Array.from({ length: 5 }, () => 'origin'),
    );
  });

  it('[SEN-40] writes the decimal minutes of a source in seconds to one decimal, as the case sheet does', () => {
    const [valid] =
      groupOf(propsOf({ ...NONE, measured: [{ ...VALID, minutes: 31.44 }] }), 'measured')?.cases ??
      [];

    expect(valid?.facts.find(({ key }) => key === 'minutes')?.values).toStrictEqual(['31.4']);
  });

  it('[IHM-24] [IHM-48] [CA-IHM-11] gives the four groups in order, each with its heading, its count and the sentence of an empty group, the cases in the order of the read', () => {
    const props = propsOf({ ...ALL, measured: [VALID, { ...VALID, id: 11 }], awaitingGame: [] });

    expect(
      props.groups.map(({ key, heading, count, empty, cases }) => ({
        key,
        heading: heading.text,
        count,
        empty,
        cases: cases.map((item) => item.key),
      })),
    ).toStrictEqual([
      {
        key: 'measured',
        heading: 'Valid cases',
        count: '2',
        empty: 'No case in this group.',
        cases: ['12', '11'],
      },
      {
        key: 'excluded',
        heading: 'Excluded cases',
        count: '1',
        empty: 'No case in this group.',
        cases: ['13'],
      },
      {
        key: 'notMeasurable',
        heading: 'Cases not measurable',
        count: '2',
        empty: 'No case in this group.',
        cases: ['15', '16'],
      },
      {
        key: 'awaitingGame',
        heading: 'Cases awaiting their game',
        count: '0',
        empty: 'No case in this group.',
        cases: [],
      },
    ]);
  });

  it('[IHM-15] [CL-IHM-26] opens each term at its first label in the list and writes its later labels plain, in every later row', () => {
    const props = propsOf(ALL);
    const labels = [
      props.heading,
      ...props.groups.flatMap((group) => [
        group.heading,
        ...group.cases.flatMap((item) => labelsOf(item)),
      ]),
    ].filter((label) => label.term !== undefined);

    expect(labels.map(({ term, plain }) => `${term ?? ''}:${String(plain)}`)).toStrictEqual([
      'case:false',
      'validCase:false',
      'referenceInstant:false',
      'measuredGame:false',
      'performanceIndex:false',
      'seasonBaseline:false',
      'normalizedGap:false',
      'measuredGame:true',
      'performanceIndex:true',
      'seasonBaseline:true',
      'normalizedGap:true',
      'referenceInstant:true',
      'measuredGame:true',
      'referenceInstant:true',
      'measuredGame:true',
      'referenceInstant:true',
      'measuredGame:true',
    ]);
    expect(props.heading.text).toBe('Cases');
    expect(propsOf(NONE).heading).toStrictEqual({ text: 'Cases', term: 'case', plain: false });
  });

  it("[IHM-15] [CL-IHM-26] writes plain the terms that another part of its block labeled first, by the block's one tracker", () => {
    const isPlain = firstLabels();
    isPlain('case');
    isPlain('measuredGame');

    const props = caseListProps({
      groups: ALL,
      origin: null,
      path: PATH,
      casePath: sampleCasePath,
      zone: PARIS,
      isPlain,
    });

    expect(props.heading.plain).toBe(true);
    expect(
      groupOf(props, 'measured')?.cases[0]?.facts.map(
        ({ key, label }) => `${key}:${String(label.plain)}`,
      ),
    ).toStrictEqual([
      'origin:undefined',
      'referenceInstant:false',
      'measuredGame:true',
      'minutes:undefined',
      'index:false',
      'baseline:false',
    ]);
    expect(isPlain('normalizedGap')).toBe(true);
  });

  it('[IHM-46] [CL-STA-06] offers the filter by origin without a way back, states once that minutes are rounded, and shows every case while no origin is chosen', () => {
    const props = propsOf(ALL);

    expect(props.filter).toStrictEqual({
      label: 'Cases by origin',
      path: PATH,
      fields: [
        {
          kind: 'choice',
          name: 'origin',
          label: 'Origin',
          options: [
            { value: '', label: 'All origins' },
            { value: 'historical', label: 'Historical' },
            { value: 'tracked', label: 'Tracked' },
          ],
          value: '',
        },
      ],
      applyLabel: 'Show the cases',
    });
    expect(props).toMatchObject({
      filterStatus: null,
      noMatch: null,
      notice: 'The source rounds minutes to the nearest minute.',
      openLabel: 'Open the case',
    });
    expect(props.groups.map(({ count }) => count)).toStrictEqual(['1', '1', '2', '1']);
  });

  it('[IHM-46] [CL-VUE-13] keeps the cases of the origin chosen and counts them against the total of every origin, with the way back', () => {
    const props = propsOf(ALL, 'tracked');

    expect(props.groups.map(({ cases }) => cases.map((item) => item.key))).toStrictEqual([
      [],
      ['13'],
      ['16'],
      [],
    ]);
    expect(props.groups.map(({ count }) => count)).toStrictEqual(['0', '1', '1', '0']);
    expect(props).toMatchObject({
      filterStatus: '2 "Tracked" cases of 5',
      filter: { fields: [{ value: 'tracked' }], resetLabel: 'Clear the filters' },
      noMatch: null,
    });
    expect(
      [propsOf(ALL, 'historical'), propsOf({ ...NONE, measured: [VALID] }, 'historical')].map(
        ({ filterStatus }) => filterStatus,
      ),
    ).toStrictEqual(['3 "Historical" cases of 5', '1 "Historical" case of 1']);
  });

  it('[IHM-56] [IHM-46] [IHM-48] says why a filter that leaves no case empties the list, and offers the way back, above the four groups, each counted empty', () => {
    const props = propsOf({ ...ALL, excluded: [], notMeasurable: [] }, 'tracked');

    expect(props.filterStatus).toBe('0 "Tracked" cases of 2');
    expect(props.groups.map(({ key, count, cases }) => [key, count, cases.length])).toStrictEqual([
      ['measured', '0', 0],
      ['excluded', '0', 0],
      ['notMeasurable', '0', 0],
      ['awaitingGame', '0', 0],
    ]);
    expect(props.noMatch).toStrictEqual({
      title: 'No case of this origin',
      reason: 'No case has the origin you chose. Clear the filters to see every case.',
      clearLabel: 'Clear the filters',
      clearHref: PATH,
    });
  });

  it('[IHM-48] shows the four groups, each empty, for a list without a case and without a filter', () => {
    const props = propsOf(NONE);

    expect(props.noMatch).toBeNull();
    expect(props.groups.map(({ count }) => count)).toStrictEqual(['0', '0', '0', '0']);
  });

  it('refuses an event that has neither a reference date nor an instant, which no event row allows', () => {
    const broken: CaseLine = {
      ...AWAITING,
      events: [
        {
          id: 44,
          origin: 'detected',
          referenceDateOn: null,
          referenceAt: null,
          description: 'A rumor',
        },
      ],
    };

    expect(() => propsOf({ ...NONE, awaitingGame: [broken] })).toThrow(
      'Event 44 has neither a reference date nor an instant.',
    );
  });
});
