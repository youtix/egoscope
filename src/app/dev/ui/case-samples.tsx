import { CaseList, VerdictHistory } from '@/lib/ui';

import type {
  CaseListGroup,
  CaseListItem,
  CaseListProps,
  FilterField,
  VerdictHistoryProps,
} from '@/lib/ui';
import type { ReactNode } from 'react';

type GalleryPath = '/dev/ui';
type CasePath = `/cases/${string}`;
type Samples = CaseListProps<GalleryPath, CasePath>;

const GALLERY: GalleryPath = '/dev/ui';
const EMPTY_GROUP = 'No case in this group.';
// The gaps of the sample's valid case and of its excluded one.
const VALID_GAP = 1.257;
const EXCLUDED_GAP = -0.42;

/**
 * A valid case of two grouped events, its reference instant moved by an uncertain
 * precedence, measured against a team on a provisional, partial baseline, its gap
 * provisional. Its labels open their definitions, as the first ones of a screen do.
 */
const GROUPED: CaseListItem<CasePath> = {
  key: '12',
  href: '/cases/12',
  events: [
    { key: '40', when: 'Mon 16 Nov 2026', description: 'A storm over his comments on the coach' },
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
      marks: ['uncertain precedence'],
    },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: false },
      values: ['Wed 18 Nov 2026, 01:30 — Tuesday evening in the US', 'against Harbor City Gulls'],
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
      marks: ['Provisional', 'partial'],
    },
  ],
  gap: {
    label: { text: 'Gap', term: 'normalizedGap', plain: false },
    value: VALID_GAP,
    marks: ['Provisional'],
  },
};

/** A historical case excluded by two criteria, one of them the owner's, its labels plain. */
const EXCLUDED: CaseListItem<CasePath> = {
  key: '13',
  href: '/cases/13',
  events: [{ key: '42', when: 'Fri 20 Nov 2026', description: 'Questions about his contract' }],
  facts: [
    { key: 'origin', label: { text: 'Origin' }, values: ['Historical'], marks: [] },
    {
      key: 'criteria',
      label: { text: 'Criteria met' },
      values: ['Unusual stakes', 'Excluded by you'],
      marks: [],
    },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: true },
      values: ['Sat 21 Nov 2026, 02:00 — Friday evening in the US', 'against Pine Valley Owls'],
      marks: [],
    },
    { key: 'minutes', label: { text: 'MIN' }, values: ['28'], marks: [] },
  ],
  gap: {
    label: { text: 'Gap', term: 'normalizedGap', plain: true },
    value: EXCLUDED_GAP,
    marks: [],
  },
};

/** A historical case of a season that the source does not cover. */
const NOT_MEASURABLE: CaseListItem<CasePath> = {
  key: '14',
  href: '/cases/14',
  events: [{ key: '43', when: 'Mon 15 Jan 2024', description: 'A quarrel on a podcast' }],
  facts: [
    { key: 'origin', label: { text: 'Origin' }, values: ['Historical'], marks: [] },
    {
      key: 'reason',
      label: { text: 'Reason' },
      values: ['Season not covered by the source'],
      marks: [],
    },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: true },
      values: ['No measured game'],
      marks: [],
    },
  ],
  gap: null,
};

/** A tracked case derived from the calendar, known in advance, so without a reference instant, its game's time to be determined. */
const CALENDAR: CaseListItem<CasePath> = {
  key: '15',
  href: '/cases/15',
  events: [
    { key: '44', when: 'Wed 25 Nov 2026', description: 'The player plays on his birthday.' },
  ],
  facts: [
    { key: 'origin', label: { text: 'Origin' }, values: ['Tracked'], marks: [] },
    { key: 'reason', label: { text: 'Reason' }, values: ['Game not played yet'], marks: [] },
    {
      key: 'measuredGame',
      label: { text: 'Measured game', term: 'measuredGame', plain: true },
      values: ['Wed 25 Nov 2026, time TBD'],
      marks: [],
    },
  ],
  gap: null,
};

/** The four groups with `cases` by group key, each counted, the valid one first. */
function groupsOf(
  cases: Readonly<
    Record<'valid' | 'excluded' | 'notMeasurable' | 'awaiting', readonly CaseListItem<CasePath>[]>
  >,
  isPlain: boolean,
): readonly CaseListGroup<CasePath>[] {
  const group = (
    key: keyof typeof cases,
    heading: CaseListGroup<CasePath>['heading'],
  ): CaseListGroup<CasePath> => ({
    key,
    heading,
    count: String(cases[key].length),
    empty: EMPTY_GROUP,
    cases: cases[key],
  });
  return [
    group('valid', { text: 'Valid cases', term: 'validCase', plain: isPlain }),
    group('excluded', { text: 'Excluded cases' }),
    group('notMeasurable', { text: 'Cases not measurable' }),
    group('awaiting', { text: 'Cases awaiting their game' }),
  ];
}

/** The filter's one field, the choice of an origin, showing `value`. */
const originField = (value: string): FilterField => ({
  kind: 'choice',
  name: 'origin',
  label: 'Origin',
  options: [
    { value: '', label: 'Every origin' },
    { value: 'historical', label: 'Historical' },
    { value: 'tracked', label: 'Tracked' },
  ],
  value,
});

/** A list of the gallery named `label`, with `groups` and no filter, unless `overrides` say otherwise. */
function listOf(
  label: string,
  groups: readonly CaseListGroup<CasePath>[],
  overrides: Partial<Samples> = {},
): Samples {
  return {
    heading: { text: 'Cases', term: 'case', plain: true },
    headingLevel: 'h3',
    filter: {
      label,
      path: GALLERY,
      fields: [originField('')],
      applyLabel: 'Show the cases',
    },
    filterStatus: null,
    notice: 'The source rounds minutes to the nearest minute.',
    groups,
    openLabel: 'Open the case',
    noMatch: null,
    ...overrides,
  };
}

/** The filter of `list` once it applies the tracked origin, with its way back. */
const filtered = (list: Samples): Samples['filter'] => ({
  ...list.filter,
  fields: [originField('tracked')],
  resetLabel: 'Clear the filters',
});

const FILLED = listOf(
  'Sample cases',
  groupsOf(
    {
      valid: [GROUPED],
      excluded: [EXCLUDED],
      notMeasurable: [NOT_MEASURABLE],
      awaiting: [CALENDAR],
    },
    false,
  ),
  { heading: { text: 'Cases', term: 'case', plain: false } },
);
const NONE = listOf(
  'Sample cases, none yet',
  groupsOf({ valid: [], excluded: [], notMeasurable: [], awaiting: [] }, true),
);
const TRACKED_BASE = listOf(
  'Sample cases, filtered',
  groupsOf({ valid: [], excluded: [], notMeasurable: [], awaiting: [CALENDAR] }, true),
);
const TRACKED: Samples = {
  ...TRACKED_BASE,
  filter: filtered(TRACKED_BASE),
  filterStatus: '1 "Tracked" case of 4',
};
const NO_MATCH_BASE = listOf(
  'Sample cases, filtered to none',
  groupsOf({ valid: [], excluded: [], notMeasurable: [], awaiting: [] }, true),
);
const NO_MATCH: Samples = {
  ...NO_MATCH_BASE,
  filter: filtered(NO_MATCH_BASE),
  filterStatus: '0 "Tracked" cases of 3',
  noMatch: {
    title: 'No case of this origin',
    reason: 'No case has the origin you chose. Clear the filters to see every case.',
    clearLabel: 'Clear the filters',
    clearHref: GALLERY,
  },
};

// The verdict figures of the section above open these two terms first on the gallery's
// page, so that every change of the history writes them plain (CL-IHM-26).
const HISTORY_TERMS: VerdictHistoryProps['entries'][number]['terms'] = {
  verdict: { text: 'Verdict', term: 'verdict', plain: true },
  confidence: { text: 'Profile confidence', term: 'profileConfidence', plain: true },
};
const HISTORY_LABELS: VerdictHistoryProps['labels'] = {
  before: 'Before',
  after: 'After',
  cause: 'Cause',
};
const NO_CHANGE: VerdictHistoryProps['empty'] = {
  title: 'No change recorded yet',
  reason: 'Neither the verdict nor the profile confidence has changed since the first calculation.',
};
const HISTORY: VerdictHistoryProps = {
  heading: 'Verdict history',
  headingLevel: 'h3',
  labels: HISTORY_LABELS,
  entries: [
    {
      key: '0',
      changedAt: 'Tue 1 Jul 2025, 09:00',
      terms: HISTORY_TERMS,
      before: { verdict: 'possible, increase', confidence: 'Medium' },
      after: { verdict: 'inconclusive', confidence: 'Low' },
      cause: 'Parameter change',
    },
    {
      key: '1',
      changedAt: 'Mon 17 Nov 2025, 08:30',
      terms: HISTORY_TERMS,
      before: { verdict: 'inconclusive', confidence: 'Low' },
      after: { verdict: 'possible, increase', confidence: 'Low' },
      cause: 'New cases',
    },
    {
      key: '2',
      changedAt: 'Fri 5 Dec 2025, 18:45',
      terms: HISTORY_TERMS,
      before: { verdict: 'possible, increase', confidence: 'Low' },
      after: { verdict: 'probable, increase', confidence: 'Medium' },
      cause: 'Baseline updated',
    },
  ],
  empty: NO_CHANGE,
};
const NO_HISTORY: VerdictHistoryProps = { ...HISTORY, entries: [] };

/**
 * The case list and the verdict history of a profile (SEN-37, SEN-40, IHM-24, IHM-46,
 * IHM-48), in each of their states: the four groups filled, with grouped events, a
 * case excluded by two criteria, one of them the owner's, a provisional gap on a
 * partial baseline, and a tracked case derived from the calendar, without a reference
 * instant, its game's time to be determined; every group empty; a filter by origin
 * with its total and its way back; a filter that leaves no case, above its four groups
 * said empty; a history of changes of several causes, and one without a change. As on
 * a screen, only the first label of each term on the gallery's page opens its
 * definition; the others are plain, the history's verdict and profile confidence among
 * them (CL-IHM-26).
 */
export function CaseSamples(): ReactNode {
  return (
    <div className="flex flex-col gap-6">
      <CaseList {...FILLED} />
      <CaseList {...NONE} />
      <CaseList {...TRACKED} />
      <CaseList {...NO_MATCH} />
      <VerdictHistory {...HISTORY} />
      <VerdictHistory {...NO_HISTORY} />
    </div>
  );
}
