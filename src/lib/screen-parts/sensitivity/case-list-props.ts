import { formatDate, formatGameTime, formatInstant } from '@/lib/time';
import {
  formatCount,
  formatDecimal,
  formatIndex,
  label,
  sentence,
  valueLabel,
} from '@/lib/wording';

import { termLabel } from './first-labels';
import { keepOrigin, originField } from './origin-filter';

import type { IsPlain } from './first-labels';
import type { CaseOrigin } from './origin-filter';
import type { CaseEvent, CaseGroups, CaseLine } from '@/lib/sensitivity';
import type { CaseListFact, CaseListGroup, CaseListItem, CaseListProps } from '@/lib/ui';
import type { DefinedTerm } from '@/lib/wording';
import type { Route } from 'next';

/** The address of a case's page, which every case of the list opens (IHM-24). */
type CasePath = `/cases/${string}`;

/**
 * The address of a case's sheet, `paths.case` of `@/lib/navigation`, which the route passes
 * in: the barrel of `@/lib/navigation` carries the server-only screen guard, and client
 * components import the barrel of the screen parts.
 */
type CasePathOf = (caseId: number) => Route<CasePath>;

/** The names of the players of a trend's cases, by their identifiers. */
type PlayerNames = ReadonlyMap<string, string>;

/** What a case of the list is written with: the owner's zone, the block's tracker, and the players' names on a trend's list alone. */
type LineContext = Readonly<{
  zone: string;
  isPlain: IsPlain;
  playerNames: PlayerNames | undefined;
}>;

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

/** The player of a case, on the list of a trend, which holds every player's cases; none on a profile's (SEN-28, SEN-40). */
function playerFact(line: CaseLine, { isPlain, playerNames }: LineContext): CaseListFact[] {
  const name = playerNames?.get(line.playerId);
  return name === undefined
    ? []
    : [
        {
          key: 'player',
          label: termLabel('followedPlayer', isPlain),
          values: [name],
          marks: [],
        },
      ];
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
function factsOf(line: CaseLine, context: LineContext): CaseListFact[] {
  const { statusReason, criteria, minutes, performanceIndex } = line;
  const { zone, isPlain } = context;
  return [
    ...playerFact(line, context),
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
function itemOf(
  line: CaseLine,
  { casePath, ...context }: LineContext & Readonly<{ casePath: CasePathOf }>,
): CaseListItem<CasePath> {
  const { zone, isPlain } = context;
  const facts = factsOf(line, context);
  const gap = line.normalizedGap;
  return {
    key: String(line.id),
    href: casePath(line.id),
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
 * way back while it applies and, above the four groups, why the list is empty when it
 * leaves none; each case opening its sheet at `casePath`; every date in the owner's
 * `zone`; and the first label of each term in the block opening its
 * definition, by the block's tracker `isPlain`, which its other parts share. On a trend,
 * `playerNames` gives the player of each case, whose name comes first among its facts; a
 * profile, whose cases are all of one player, passes none (SEN-28).
 */
export function caseListProps<F extends string>(
  input: Readonly<{
    groups: CaseGroups;
    origin: CaseOrigin | null;
    path: Route<F>;
    casePath: CasePathOf;
    zone: string;
    isPlain: IsPlain;
    playerNames?: PlayerNames;
  }>,
): CaseListProps<F, CasePath> {
  const { origin, path, casePath, zone, isPlain, playerNames } = input;
  const groups = keepOrigin(input.groups, origin);
  const shown = caseCount(groups);
  const heading = termLabel('case', isPlain, sentence('sensitivity.tallyCases'));
  const groupProps = GROUPS.map(({ key, heading: words, term }): CaseListGroup<CasePath> => ({
    key,
    heading:
      term === undefined ? { text: sentence(words) } : termLabel(term, isPlain, sentence(words)),
    count: formatCount(groups[key].length),
    empty: sentence('sensitivity.emptyCaseGroup'),
    cases: groups[key].map((line) => itemOf(line, { zone, isPlain, casePath, playerNames })),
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
