import { Card, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, formatGap, sentence } from '@/lib/wording';

import type { CalculationValues } from '@/lib/sensitivity';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

type ControlVerdict = CalculationValues['control']['verdict'];

// The words of each level and direction of the verdict that the control would give.
const LEVEL_WORDS = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<ControlVerdict['level'], SentenceKey>;
const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Record<NonNullable<ControlVerdict['direction']>, SentenceKey>;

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
 * The sentence that says what the verdict of the control would be, such as "The verdict
 * would be probable, increase." (SEN-27, CL-SEN-32).
 */
function controlVerdictOf({ level, direction }: ControlVerdict): string {
  const levelWord = sentence(LEVEL_WORDS[level]);
  return sentence('sensitivity.controlVerdict', {
    verdict:
      direction === null
        ? levelWord
        : sentence('sensitivity.levelAndDirection', {
            level: levelWord,
            direction: sentence(DIRECTION_WORDS[direction]),
          }),
  });
}

/**
 * The control mean gap with its plausible range, none while no case has a gap, its cases,
 * then the sentence of the verdict that it would give, in every state (SEN-27, SEN-38,
 * CL-SEN-32). That verdict is no verdict of the profile: it is plain text, without the
 * verdict figure and without a profile confidence, which the control does not have.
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
      <span className="text-sm">{controlVerdictOf(control.verdict)}</span>
    </div>
  );
}

/**
 * The two checks of a profile, neither of which replaces its verdict (SEN-27, SEN-38,
 * H-SEN-12): the control mean gap, of the valid cases and of the excluded ones whose gap
 * is known, with its range, its cases and the sentence of the verdict that it would give
 * (CL-SEN-32), under "Including excluded cases"; and the warning of a verdict that depends
 * on manual exclusions, while it does.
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
