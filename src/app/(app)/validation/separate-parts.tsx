import { DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { CaseSetFigures, DirectedGap, Group, termsShown } from './case-set-figures';

import type { RowDisplayParams } from './case-set-figures';
import type { TouchedCount, ValidationRow } from '@/lib/stats-engine';
import type { ReactNode } from 'react';

/**
 * A post-tip-off count with the mean gap in the forecast direction of its cases (SUI-17,
 * CL-SUI-10), its range written plain unless it is the first on the screen (IHM-15).
 */
function TouchedFigures({
  touched,
  plainRange,
  children,
}: Readonly<{ touched: TouchedCount; plainRange: boolean; children?: ReactNode }>): ReactNode {
  const { count, meanGapInForecastDirection: meanGap } = touched;
  return (
    <div className="flex flex-col gap-1">
      <p className="tabular-nums">{formatCount(count)}</p>
      {children}
      {meanGap !== null && <DirectedGap summary={meanGap} plain={plainRange} />}
    </div>
  );
}

type SeparatePartsProps = RowDisplayParams &
  Readonly<{
    /** The row whose separate parts these are. */
    row: ValidationRow;
    /** Whether the terms that the row defines first here are written as plain text (IHM-15). */
    plain: boolean;
  }>;

/**
 * The separate parts of a validation row, apart from its testing set (SUI-25, SUI-17,
 * CL-SUI-06, CL-SUI-08, CL-SUI-10, CL-SUI-16): its late-forecast cases with the same figures
 * and their own assessment, the row's historical cases being shown once, beside its testing
 * set; its cases recorded after tip-off, excluded, not measurable and
 * pending; its three post-tip-off counts, each with the mean gap in the forecast direction of
 * its cases, the first saying how many of them were grouped into another case; its cases with
 * a provisional gap and its co-occurring cases. The terms that the testing set defined above
 * it are plain, and the first label of each other term opens its definition, the range's at
 * the first post-tip-off gap when neither the testing set nor the late part shows a gap;
 * `plain` writes them all plain (IHM-15, CL-IHM-26).
 */
export function SeparateParts({
  row,
  plain,
  countsBelowCases,
  minTrackedCasesForAssessment,
}: SeparatePartsProps): ReactNode {
  const { separateCounts: counts } = row;
  const testingTerms = termsShown(row, row.currentHistoricalMeanGap);
  const isRangeDefinedAbove = [...testingTerms, ...termsShown(row.latePart, null)].includes(
    'plausibleRange',
  );
  const firstTouchedGap = [counts.exit, counts.entry, counts.measuredGameChange].findIndex(
    (touched) => touched.meanGapInForecastDirection !== null,
  );
  const isPlainTouchedRange = (index: number): boolean =>
    plain || isRangeDefinedAbove || index !== firstTouchedGap;
  return (
    <Group level="h3" title={sentence('tracking.countedApart')}>
      <Group level="h4" title={<GlossaryTerm term="lateForecast" plain={plain} />}>
        <CaseSetFigures
          values={row.latePart}
          historicalMeanGap={null}
          level="h5"
          plain={plain}
          definedAbove={testingTerms}
          countsBelowCases={countsBelowCases}
          minTrackedCasesForAssessment={minTrackedCasesForAssessment}
        />
      </Group>
      {/* A rule sets the counts below apart from the late-forecast part, to read under "Counted apart". */}
      <div className="flex flex-col gap-2 border-t border-line pt-2">
        <DefinitionList
          items={[
            {
              term: sentence('tracking.recordedAfterTipOff'),
              details: formatCount(counts.recordedAfterTipOff),
            },
            { term: label('CaseStatus', 'excluded'), details: formatCount(counts.excluded) },
            {
              term: label('CaseStatus', 'not_measurable'),
              details: formatCount(counts.notMeasurable),
            },
            {
              term: label('CaseStatus', 'awaiting_game'),
              details: formatCount(counts.awaitingGame),
            },
            {
              term: sentence('tracking.provisionalGapCases'),
              details: formatCount(row.provisionalGapCount),
            },
          ]}
        />
        <p className="flex flex-wrap items-baseline gap-x-2">
          <GlossaryTerm term="coOccurringCase" plain={plain} />
          <span className="tabular-nums">{formatCount(row.coOccurringCount)}</span>
        </p>
      </div>
      <Group level="h4" title={sentence('tracking.afterTipOff')}>
        <DefinitionList
          items={[
            {
              term: valueLabel('PostTipOffDecisionEffect', 'exit'),
              details: (
                <TouchedFigures touched={counts.exit} plainRange={isPlainTouchedRange(0)}>
                  <p className="text-sm">
                    {sentence('tracking.groupedIntoAnotherCase', {
                      n: formatCount(row.regroupingExitCount),
                    })}
                  </p>
                </TouchedFigures>
              ),
            },
            {
              term: valueLabel('PostTipOffDecisionEffect', 'entry'),
              details: (
                <TouchedFigures touched={counts.entry} plainRange={isPlainTouchedRange(1)} />
              ),
            },
            {
              term: valueLabel('PostTipOffDecisionEffect', 'measured_game_change'),
              details: (
                <TouchedFigures
                  touched={counts.measuredGameChange}
                  plainRange={isPlainTouchedRange(2)}
                />
              ),
            },
          ]}
        />
      </Group>
    </Group>
  );
}
