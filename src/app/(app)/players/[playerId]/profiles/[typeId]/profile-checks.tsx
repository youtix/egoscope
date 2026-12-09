import { Card, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, formatGap, sentence } from '@/lib/wording';

import type { CalculationValues } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

/**
 * The checks of a profile's values, and whether the label of the plausible range was shown
 * before on the screen, so that only its first label opens the definition (IHM-15,
 * CL-IHM-26).
 */
type ProfileChecksProps = Readonly<{
  values: Pick<CalculationValues, 'control' | 'dependsOnManualExclusions'>;
  isRangeShownBefore: boolean;
}>;

/**
 * The control mean gap with its plausible range, none while no case has a gap, then its
 * cases (SEN-27, SEN-38). The verdict that the control would give is not shown: it has no
 * profile confidence and rests on cases that are not all valid, and no verdict shows
 * without its valid cases and its profile confidence (SEN-38, IHM-45).
 */
function controlOf(
  { control }: ProfileChecksProps['values'],
  isRangeShownBefore: boolean,
): ReactNode {
  const { meanGap, rangeLow, rangeHigh, caseCount } = control;
  return (
    <div className="flex flex-col gap-1">
      {meanGap !== null && rangeLow !== null && rangeHigh !== null && (
        <>
          <span className="text-lg font-semibold tabular-nums">{formatGap(meanGap)}</span>
          <span className="flex flex-wrap gap-x-2 text-sm">
            <GlossaryTerm term="plausibleRange" plain={isRangeShownBefore} />
            <span className="tabular-nums">
              {sentence('sensitivity.rangeBounds', {
                low: formatGap(rangeLow),
                high: formatGap(rangeHigh),
              })}
            </span>
          </span>
        </>
      )}
      <span className="text-sm">
        {sentence('tracking.gapCaseCount', { k: formatCount(caseCount) })}
      </span>
    </div>
  );
}

/**
 * The two checks of a profile, neither of which replaces its verdict (SEN-27, SEN-38,
 * H-SEN-12): the control mean gap, of the valid cases and of the excluded ones whose gap
 * is known, with its range and its cases, under "Including excluded cases"; and the
 * warning of a verdict that depends on manual exclusions, while it does.
 */
export function ProfileChecks({ values, isRangeShownBefore }: ProfileChecksProps): ReactNode {
  return (
    <Card title={sentence('sensitivity.checks')}>
      <DefinitionList
        items={[
          {
            key: 'control',
            term: sentence('sensitivity.includingExcludedCases'),
            details: controlOf(values, isRangeShownBefore),
          },
        ]}
      />
      {values.dependsOnManualExclusions && (
        <p className="font-semibold">{sentence('sensitivity.dependsOnManualExclusions')}</p>
      )}
    </Card>
  );
}
