import { Card, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import type { CalculationValues, CaseStatusReason, DoubtfulCaseCriterion } from '@/lib/sensitivity';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** A reason that an event left the tally for (SEN-33). */
type ExitReason = keyof CalculationValues['exits'];

/** What the tally reads of a profile's values. */
type TallyValues = Pick<CalculationValues, 'tally' | 'reasons' | 'exits'>;

/** The values of `K` that the tally shows, in their order, and the label of each. */
type Labeled<K extends string> = Readonly<{ values: readonly K[]; labelOf: (value: K) => string }>;

/** How many cases or events have each value of `K`, values that none has left out. */
type Counts<K extends string> = Readonly<Partial<Record<K, number>>>;

/** The values of `K` that `L` leaves out. */
type LeftOut<K extends string, L extends readonly K[]> = Exclude<K, L[number]>;

/** `list` itself. */
function sameList<L>(list: L): L {
  return list;
}

/**
 * A list of every value of `K`, which the type check refuses while it leaves one out, so
 * that a value added to a stored set never drops out of the tally unseen.
 */
function everyValueOf<K extends string>(): <const L extends readonly K[]>(
  list: L & ([LeftOut<K, L>] extends [never] ? unknown : Readonly<{ leftOut: LeftOut<K, L> }>),
) => L {
  return sameList;
}

// The values that the tally counts, in the order of their glossary tables (section 4.1).
const STATUS_REASONS = everyValueOf<CaseStatusReason>()([
  'game_not_played_yet',
  'statistics_pending',
  'mapping_not_established',
  'baseline_building',
  'precedence_to_verify',
  'dating_to_verify',
  'no_game_within_window',
  'box_score_incomplete',
  'box_score_suspect',
  'box_score_unavailable',
  'insufficient_baseline',
  'season_not_covered',
  'precedence_not_established',
  'derived_game_missed',
]);
const CRITERIA = everyValueOf<DoubtfulCaseCriterion>()([
  'playing_time_too_low',
  'injury_return',
  'unusual_stakes',
  'opponent_strength',
  'co_occurring',
  'manual',
]);
const EXIT_REASONS = everyValueOf<ExitReason>()([
  'dismissed',
  'merged',
  'deleted',
  'replaced_at_import',
  'erased',
  'no_longer_derived',
]);
const STATUS_REASON_LABELS: Labeled<CaseStatusReason> = {
  values: STATUS_REASONS,
  labelOf: (reason) => valueLabel('CaseStatusReason', reason),
};
const CRITERION_LABELS: Labeled<DoubtfulCaseCriterion> = {
  values: CRITERIA,
  labelOf: (criterion) => valueLabel('DoubtfulCaseCriterion', criterion),
};
const EXIT_LABELS: Labeled<ExitReason> = {
  values: EXIT_REASONS,
  labelOf: (reason) => valueLabel('TallyExitReason', reason),
};

/** The values that `counts` counts, each with its label and its written count, in their order. */
function counted<K extends string>(
  { values, labelOf }: Labeled<K>,
  counts: Counts<K>,
): readonly (readonly [key: K, text: string, written: string])[] {
  return values.flatMap((value) => {
    const count = counts[value];
    return count === undefined ? [] : [[value, labelOf(value), formatCount(count)] as const];
  });
}

/** The values that `counts` counts, each with its count, in a list while it counts some (SEN-20, SEN-33, IHM-48). */
function reasonList<K extends string>(labels: Labeled<K>, counts: Counts<K>): ReactNode {
  const reasons = counted(labels, counts);
  return reasons.length === 0 ? null : (
    <ul className="flex flex-col gap-0.5 text-sm">
      {reasons.map(([key, text, written]) => (
        <li key={key} className="flex flex-wrap gap-x-2">
          <span>{text}</span> <span>{written}</span>
        </li>
      ))}
    </ul>
  );
}

/** A count of the tally followed by its reasons, each with its own count (SEN-20, IHM-48). */
function withReasons<K extends string>(
  count: number,
  labels: Labeled<K>,
  counts: Counts<K>,
): ReactNode {
  const list = reasonList(labels, counts);
  return (
    <>
      <span>{formatCount(count)}</span>
      {list !== null && ' '}
      {list}
    </>
  );
}

/** The fact of the events that left the tally, by reason, while some did; a withdrawal never shows (SEN-33). */
function exitsFact(exits: CalculationValues['exits']): readonly DefinitionItem[] {
  const details = reasonList(EXIT_LABELS, exits);
  return details === null
    ? []
    : [{ key: 'exits', term: sentence('sensitivity.leftTheTally'), details }];
}

/** The counts of the tally, each case once under its state, with the reasons of each state (SEN-20, SEN-32, IHM-48). */
function tallyFacts({ tally, reasons }: TallyValues): readonly DefinitionItem[] {
  const term = (key: string, text: ReactNode, details: ReactNode): DefinitionItem => ({
    key,
    term: text,
    details,
  });
  return [
    term(
      'events',
      <GlossaryTerm term="event" label={sentence('sensitivity.tallyEvents')} />,
      formatCount(tally.eventCount),
    ),
    term(
      'cases',
      <GlossaryTerm term="case" label={sentence('sensitivity.tallyCases')} />,
      formatCount(tally.caseCount),
    ),
    term('grouped', sentence('sensitivity.groupedEvents'), formatCount(tally.groupedEventCount)),
    term(
      'awaiting',
      label('CaseStatus', 'awaiting_game'),
      withReasons(tally.awaitingCount, STATUS_REASON_LABELS, reasons.awaitingGame),
    ),
    term(
      'valid',
      <GlossaryTerm term="validCase" label={sentence('sensitivity.validCases')} />,
      formatCount(tally.validCount),
    ),
    term(
      'excluded',
      <GlossaryTerm term="doubtfulCase" label={label('CaseStatus', 'excluded')} />,
      withReasons(tally.excludedCount, CRITERION_LABELS, reasons.excluded),
    ),
    term(
      'not-measurable',
      label('CaseStatus', 'not_measurable'),
      withReasons(tally.notMeasurableCount, STATUS_REASON_LABELS, reasons.notMeasurable),
    ),
    term(
      'co-occurring',
      <GlossaryTerm term="coOccurringCase" />,
      formatCount(tally.coOccurringCount),
    ),
    term('provisional', label('GapStatus', 'provisional'), formatCount(tally.provisionalGapCount)),
  ];
}

/**
 * The tally of a profile (SEN-20, SEN-32, SEN-33, IHM-24, IHM-48): its events and cases,
 * the events grouped into an existing case, its cases by state, each with its reasons, the
 * excluded ones by criterion, a manual exclusion among them, its co-occurring cases and
 * those whose gap is provisional, then the events that left it, by reason.
 */
export function ProfileTally({ values }: Readonly<{ values: TallyValues }>): ReactNode {
  return (
    <Card title={sentence('sensitivity.tally')}>
      <DefinitionList items={[...tallyFacts(values), ...exitsFact(values.exits)]} />
    </Card>
  );
}
