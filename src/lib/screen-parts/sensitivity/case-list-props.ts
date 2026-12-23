import { paths } from '@/lib/navigation';
import { formatDate, formatGameTime, formatInstant } from '@/lib/time';
import {
  definition,
  formatCount,
  formatDecimal,
  formatIndex,
  label,
  sentence,
  valueLabel,
} from '@/lib/wording';

import { keepOrigin, originField } from './origin-filter';

import type { CaseOrigin } from './origin-filter';
import type { CaseEvent, CaseGroups, CaseLine } from '@/lib/sensitivity';
import type {
  CaseListFact,
  CaseListGroup,
  CaseListItem,
  CaseListLabel,
  CaseListProps,
} from '@/lib/ui';
import type { DefinedTerm } from '@/lib/wording';
import type { Route } from 'next';

/** The address of a case's page, which every case of the list opens (IHM-24). */
type CasePath = `/cases/${string}`;

/** Whether a term's label is plain: false at its first label in the block, true after (IHM-15, CL-IHM-26). */
type IsPlain = (term: DefinedTerm) => boolean;

/** A tracker of the terms labeled so far in one render of the block. */
function firstLabels(): IsPlain {
  const shown = new Set<DefinedTerm>();
  return (term) => {
    const isPlain = shown.has(term);
    shown.add(term);
    return isPlain;
  };
}

/** The label of a term, in the glossary's words unless `text` gives another form, plain after its first one. */
const termLabel = (
  term: DefinedTerm,
  isPlain: IsPlain,
  text = definition(term).label,
): CaseListLabel => ({ text, term, plain: isPlain(term) });

/** The labels of the facts of a case that name no term. */
type FactWords =
  | 'sensitivity.caseOrigin'
  | 'sensitivity.statusReason'
  | 'sensitivity.criteriaMet'
  | 'sensitivity.minutesPlayed';

/** A fact of a case under a label that names no term. */
const fact = (key: string, words: FactWords, values: readonly string[]): CaseListFact => ({
  key,
  label: { text: sentence(words) },
  values,
  marks: [],
});

// The groups of IHM-24, in its order, each with its heading and the term it names.
const GROUPS: readonly Readonly<{
  key: keyof CaseGroups;
  heading:
    | 'sensitivity.validCases'
    | 'sensitivity.excludedCases'
    | 'sensitivity.notMeasurableCases'
    | 'sensitivity.awaitingGameCases';
  term?: DefinedTerm;
}>[] = [
  { key: 'measured', heading: 'sensitivity.validCases', term: 'validCase' },
  { key: 'excluded', heading: 'sensitivity.excludedCases' },
  { key: 'notMeasurable', heading: 'sensitivity.notMeasurableCases' },
  { key: 'awaitingGame', heading: 'sensitivity.awaitingGameCases' },
];

// The decimals of the minutes, as the case detail writes them (CL-STA-06).
const MINUTE_DECIMALS = 1;

/** The date of an event, or its instant in the owner's zone when it has one (IHM-24). */
function whenOf(event: CaseEvent, zone: string): string {
  if (event.referenceAt !== null) {
    return formatInstant(event.referenceAt, zone, 'short');
  }
  if (event.referenceDateOn === null) {
    throw new Error(`Event ${String(event.id)} has neither a reference date nor an instant.`);
  }
  return formatDate(event.referenceDateOn);
}

/** Its reference instant, none for a type known in advance, marked when an uncertain precedence moved it (SEN-40, CL-SEN-02). */
function referenceFact(line: CaseLine, zone: string, isPlain: IsPlain): CaseListFact[] {
  if (line.referenceInstantAt === null) {
    return [];
  }
  const isShifted = line.referenceInstantOrigin === 'uncertain_precedence_shift';
  return [
    {
      key: 'referenceInstant',
      label: termLabel('referenceInstant', isPlain),
      values: [formatInstant(line.referenceInstantAt, zone, 'short')],
      marks: isShifted ? [sentence('sensitivity.uncertainPrecedence')] : [],
    },
  ];
}

/** Its measured game, its US day recalled when it differs, and its opponent, or the mention of none (IHM-24, CL-TRV-02). */
function gameFact(line: CaseLine, zone: string, isPlain: IsPlain): CaseListFact {
  const game = line.measuredGame;
  const values =
    game === null
      ? [sentence('sensitivity.noMeasuredGame')]
      : [
          formatGameTime(game, zone, 'short'),
          ...(game.opponent === null ? [] : [sentence('sensitivity.againstTeam', game.opponent)]),
        ];
  return {
    key: 'measuredGame',
    label: termLabel('measuredGame', isPlain),
    values,
    marks: [],
  };
}

/** The season baseline the case used, marked provisional or partial (SEN-40, STA-21). */
function baselineFact(line: CaseLine, isPlain: IsPlain): CaseListFact[] {
  const { season, phase, status, isPartial } = line.baseline;
  if (season === null) {
    return [];
  }
  return [
    {
      key: 'baseline',
      label: termLabel('seasonBaseline', isPlain),
      values: [season, ...(phase === null ? [] : [valueLabel('BaselinePhase', phase)])],
      marks: [
        ...(status === 'provisional' ? [label('SeasonBaselineStatus', status)] : []),
        ...(isPartial === true ? [sentence('sensitivity.partialBaseline')] : []),
      ],
    },
  ];
}

/** The facts of a case, in the order of the list (SEN-40, IHM-24, IHM-46, IHM-48). */
function factsOf(line: CaseLine, zone: string, isPlain: IsPlain): CaseListFact[] {
  const { statusReason, criteria, minutes, performanceIndex } = line;
  return [
    fact('origin', 'sensitivity.caseOrigin', [valueLabel('CaseOrigin', line.origin)]),
    ...(statusReason === null
      ? []
      : [
          fact('reason', 'sensitivity.statusReason', [
            valueLabel('CaseStatusReason', statusReason),
          ]),
        ]),
    ...(criteria.length === 0
      ? []
      : [
          fact(
            'criteria',
            'sensitivity.criteriaMet',
            criteria.map((criterion) => valueLabel('DoubtfulCaseCriterion', criterion)),
          ),
        ]),
    ...referenceFact(line, zone, isPlain),
    gameFact(line, zone, isPlain),
    ...(minutes === null
      ? []
      : [fact('minutes', 'sensitivity.minutesPlayed', [formatDecimal(minutes, MINUTE_DECIMALS)])]),
    ...(performanceIndex === null
      ? []
      : [
          {
            key: 'index',
            label: termLabel('performanceIndex', isPlain),
            values: [formatIndex(performanceIndex)],
            marks: [],
          },
        ]),
    ...baselineFact(line, isPlain),
  ];
}

/** A case of the list: its events, its facts, and its gap, marked while provisional (SEN-09, IHM-52). */
function itemOf(line: CaseLine, zone: string, isPlain: IsPlain): CaseListItem<CasePath> {
  const facts = factsOf(line, zone, isPlain);
  const gap = line.normalizedGap;
  return {
    key: String(line.id),
    href: paths.case(line.id),
    events: line.events.map((event) => ({
      key: String(event.id),
      when: whenOf(event, zone),
      description: event.description,
    })),
    facts,
    gap:
      gap === null
        ? null
        : {
            label: termLabel('normalizedGap', isPlain),
            value: gap,
            marks: line.gapStatus === 'provisional' ? [label('GapStatus', line.gapStatus)] : [],
          },
  };
}

/** The number of cases of every group. */
const caseCount = (groups: CaseGroups): number =>
  GROUPS.reduce((count, { key }) => count + groups[key].length, 0);

/**
 * The props of the case list of a profile or a trend (SEN-40, IHM-24, IHM-46, IHM-48,
 * IHM-56, VUE-05, CL-STA-06, CL-IHM-26): its cases of the origin chosen, in the four
 * groups of IHM-24, each with its count, in the order of the read; the filter by origin
 * on the screen at `path`, with the cases it leaves of the total of every origin, the
 * way back while it applies and why the list is empty when it leaves none; every date
 * in the owner's `zone`; and the first label of each term opening its definition.
 */
export function caseListProps<F extends string>(
  input: Readonly<{ groups: CaseGroups; origin: CaseOrigin | null; path: Route<F>; zone: string }>,
): CaseListProps<F, CasePath> {
  const { origin, path, zone } = input;
  const groups = keepOrigin(input.groups, origin);
  const shown = caseCount(groups);
  const isPlain = firstLabels();
  const heading = termLabel('case', isPlain, sentence('sensitivity.tallyCases'));
  const groupProps = GROUPS.map(({ key, heading: words, term }): CaseListGroup<CasePath> => ({
    key,
    heading:
      term === undefined ? { text: sentence(words) } : termLabel(term, isPlain, sentence(words)),
    count: formatCount(groups[key].length),
    empty: sentence('sensitivity.emptyCaseGroup'),
    cases: groups[key].map((line) => itemOf(line, zone, isPlain)),
  }));
  return {
    heading,
    filter: {
      label: sentence('sensitivity.caseOriginFilter'),
      path,
      fields: [originField(origin)],
      applyLabel: sentence('sensitivity.showTheCases'),
      ...(origin !== null && { resetLabel: sentence('interface.clearFilters') }),
    },
    filterStatus:
      origin === null
        ? null
        : sentence('sensitivity.casesOfOrigin', {
            k: formatCount(shown),
            origin: valueLabel('CaseOrigin', origin),
            total: formatCount(caseCount(input.groups)),
          }),
    notice: sentence('overview.minutesRounded'),
    groups: groupProps,
    openLabel: sentence('alerts.openCase'),
    noMatch:
      origin !== null && shown === 0
        ? {
            title: sentence('sensitivity.noCaseOfOrigin'),
            reason: sentence('sensitivity.noCaseOfOriginReason'),
            clearLabel: sentence('interface.clearFilters'),
            clearHref: path,
          }
        : null,
  };
}
