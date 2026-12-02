// The figures of one set of tracked cases of a validation row, its testing set or its
// late-forecast part (SUI-24 to SUI-27), and the pieces that the row's separate parts share.
import { createElement, useId } from 'react';

import { DefinitionList, GlossaryTerm, MeanGap } from '@/lib/ui';
import { formatCount, formatExpectedCount, formatGap, formatShare, sentence } from '@/lib/wording';

import type {
  CaseSetValues,
  CategoryCounts,
  ChanceExpectedCounts,
  GapSummary,
  RowAssessment,
  TooFewTrackedCases,
} from '@/lib/stats-engine';
import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

/** The parameters in force that the figures of a row are written with. */
export type RowDisplayParams = Readonly<{
  /** `sensitivity.countsBelowCases`: below it, a proportion is written as two counts (SEN-39). */
  countsBelowCases: number;
  /** `tracking.minTrackedCasesForAssessment`: the minimum of SUI-26, the 10 of "(k of 10)". */
  minTrackedCasesForAssessment: number;
}>;

/**
 * The level of a group's heading inside a row: the groups of its testing set and its separate
 * parts, the late-forecast part and the post-tip-off counts in them, the groups of that part.
 */
type GroupLevel = 'h3' | 'h4' | 'h5';

/** A group of figures, a region named by its heading, so that each figure reads under its own label. */
export function Group({
  level,
  title,
  children,
}: Readonly<{ level: GroupLevel; title: ReactNode; children: ReactNode }>): ReactNode {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      {createElement(level, { id: headingId, className: 'font-semibold' }, title)}
      {children}
    </section>
  );
}

/** The label of a row assessment, written as glossary section 7.2 writes it inside a text (SUI-27). */
function assessmentLabel(assessment: RowAssessment): string {
  switch (assessment) {
    case 'confirmed': {
      return sentence('tracking.confirmedAssessment');
    }
    case 'confirmed_weaker_than_announced': {
      return sentence('tracking.confirmedWeakerAssessment');
    }
    case 'refuted': {
      return sentence('tracking.refutedAssessment');
    }
    case 'undecided': {
      return sentence('tracking.undecidedAssessment');
    }
  }
}

/**
 * The assessment of a set of tracked cases as it is written (SUI-26, SUI-27, CL-SUI-08): its
 * label, or below the minimum "too few tracked cases to conclude (k of 10)", 10 being the
 * minimum in force.
 */
export function assessmentText(
  assessment: RowAssessment | TooFewTrackedCases,
  minTrackedCasesForAssessment: number,
): string {
  return typeof assessment === 'string'
    ? assessmentLabel(assessment)
    : sentence('tracking.tooFewTrackedCases', {
        k: formatCount(assessment.tooFew),
        n: formatCount(minTrackedCasesForAssessment),
      });
}

/**
 * The category counts beside what chance alone would give (SUI-24, CL-SUI-15, SEN-39): each
 * count as two counts, "6 of 12", below the case number of SEN-39, with its percentage from
 * it on, and the chance-expected count with one decimal.
 */
function CategoryFigures({
  counts,
  chance,
  countsBelowCases,
}: Readonly<{
  counts: CategoryCounts;
  chance: ChanceExpectedCounts;
  countsBelowCases: number;
}>): ReactNode {
  const { withForecast } = counts;
  const againstChance = (count: number, expected: number): string => {
    const values = {
      k: formatCount(count),
      m: formatCount(withForecast),
      e: formatExpectedCount(expected),
    };
    return withForecast < countsBelowCases
      ? sentence('tracking.categoryAgainstChance', values)
      : sentence('tracking.categoryShareAgainstChance', {
          ...values,
          share: formatShare(count, withForecast),
        });
  };
  return (
    <DefinitionList
      items={[
        {
          term: sentence('tracking.confirmedCategory'),
          details: againstChance(counts.confirmed, chance.confirmed),
        },
        {
          term: sentence('tracking.refutedCategory'),
          details: againstChance(counts.refuted, chance.refuted),
        },
        {
          term: sentence('tracking.neutralCategory'),
          details: againstChance(counts.neutral, chance.neutral),
        },
        { term: sentence('tracking.noForecastCategory'), details: formatCount(counts.noForecast) },
      ]}
    />
  );
}

/**
 * A mean gap in the forecast direction with its plausible range and the number of cases with
 * a gap it rests on (SUI-24, SUI-17, SEN-22, CL-SUI-10). It writes no direction: a positive
 * value goes the way of the forecast, whatever that way is.
 */
export function DirectedGap({
  summary,
  plain,
}: Readonly<{ summary: GapSummary; plain: boolean }>): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{sentence('tracking.meanGapInForecastDirection')}</span>
        <span className="tabular-nums">{formatGap(summary.meanGap)}</span>
      </p>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <GlossaryTerm term="plausibleRange" plain={plain} />
        <span className="tabular-nums">
          {sentence('sensitivity.rangeBounds', {
            low: formatGap(summary.rangeLow),
            high: formatGap(summary.rangeHigh),
          })}
        </span>
      </p>
      <p className="text-sm">
        {sentence('tracking.gapCaseCount', { k: formatCount(summary.count) })}
      </p>
    </div>
  );
}

/** A mean normalized gap of the set's cases or of the row's historical cases, under its term. */
function CaseMeanGap({
  term,
  summary,
  plain,
  plainRange,
}: Readonly<{
  term: DefinedTerm;
  summary: GapSummary;
  plain: boolean;
  plainRange: boolean;
}>): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium">
        <GlossaryTerm term={term} plain={plain} />
      </p>
      <MeanGap
        meanGap={summary.meanGap}
        rangeLow={summary.rangeLow}
        rangeHigh={summary.rangeHigh}
        validCount={summary.count}
        plain={plainRange}
      />
    </div>
  );
}

type CaseSetFiguresProps = RowDisplayParams &
  Readonly<{
    /** The values of the testing set or of the late-forecast part of a row. */
    values: CaseSetValues;
    /**
     * The current mean gap of the row's valid historical cases, beside the testing set (SUI-24):
     * null without one, and for the late-forecast part, which the row shows below it.
     */
    historicalMeanGap: GapSummary | null;
    /** The level of the headings of the figures' groups: the testing set's, or the late part's below its own. */
    level: 'h3' | 'h5';
    /** Whether the terms are written as plain text, their definitions given earlier on the screen (IHM-15). */
    plain: boolean;
  }>;

/**
 * What SUI-24 shows of a set of tracked cases, the testing set of a row or its late-forecast
 * part (SUI-24 to SUI-27, CL-SUI-08, CL-SUI-15): its assessment, or "too few tracked cases to
 * conclude (k of 10)"; its category counts beside the chance-expected counts; the mean gap in
 * the forecast direction with its cases and range, and the announced gap; and the mean gap of
 * all its cases beside the current mean gap of the row's historical cases, each with its
 * cases and range. A figure without a case is left out. Unless `plain`, the first label of
 * each term opens its definition (IHM-15).
 */
export function CaseSetFigures({
  values,
  historicalMeanGap,
  level,
  plain,
  countsBelowCases,
  minTrackedCasesForAssessment,
}: CaseSetFiguresProps): ReactNode {
  const directed = values.meanGapInForecastDirection;
  const tracked = values.trackedMeanGap;
  const firstRange = [directed, tracked, historicalMeanGap].findIndex((gap) => gap !== null);
  const isPlainRange = (index: number): boolean => plain || index !== firstRange;
  return (
    <div className="flex flex-col gap-4">
      <Group level={level} title={<GlossaryTerm term="assessment" plain={plain} />}>
        <p>{assessmentText(values.assessment, minTrackedCasesForAssessment)}</p>
      </Group>
      <Group level={level} title={<GlossaryTerm term="caseCategory" plain={plain} />}>
        <CategoryFigures
          counts={values.categoryCounts}
          chance={values.chanceExpectedCounts}
          countsBelowCases={countsBelowCases}
        />
      </Group>
      {directed !== null && values.announcedGap !== null && (
        <div className="flex flex-col gap-2">
          <DirectedGap summary={directed} plain={isPlainRange(0)} />
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{sentence('tracking.announcedGap')}</span>
            <span className="tabular-nums">{formatGap(values.announcedGap)}</span>
          </p>
        </div>
      )}
      {tracked !== null && (
        <CaseMeanGap
          term="trackedCase"
          summary={tracked}
          plain={plain}
          plainRange={isPlainRange(1)}
        />
      )}
      {historicalMeanGap !== null && (
        <CaseMeanGap
          term="historicalCase"
          summary={historicalMeanGap}
          plain={plain}
          plainRange={isPlainRange(2)}
        />
      )}
    </div>
  );
}
