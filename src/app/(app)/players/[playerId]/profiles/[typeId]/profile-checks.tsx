import { Card, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { formatCount, formatGap, sentence } from '@/lib/wording';

import type { CalculationValues } from '@/lib/sensitivity';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

/**
 * The checks of a profile's values, and whether the labels of the plausible range and of
 * the verdict were shown before on the screen, so that only their first label opens the
 * definition (IHM-15, CL-IHM-26).
 */
type ProfileChecksProps = Readonly<{
  values: Pick<CalculationValues, 'control' | 'dependsOnManualExclusions'>;
  isRangeShownBefore: boolean;
  isVerdictShownBefore: boolean;
}>;

// The words of a verdict's level and direction (SEN-23, SEN-24, D-16).
const LEVEL_WORDS = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Readonly<Record<CalculationValues['verdict']['level'], SentenceKey>>;
const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Readonly<Record<'increase' | 'decrease', SentenceKey>>;

/** A verdict in words, "possible, increase", or its level alone without a direction (SEN-23, SEN-24). */
function verdictWords({ level, direction }: CalculationValues['verdict']): string {
  const levelWords = sentence(LEVEL_WORDS[level]);
  return direction === null
    ? levelWords
    : sentence('sensitivity.levelAndDirection', {
        level: levelWords,
        direction: sentence(DIRECTION_WORDS[direction]),
      });
}

/**
 * The control mean gap with its plausible range, none while no case has a gap, then its
 * cases and the verdict it would give (SEN-27, SEN-38).
 */
function controlOf(
  { control }: ProfileChecksProps['values'],
  plain: ProfileChecksProps,
): ReactNode {
  const { meanGap, rangeLow, rangeHigh, caseCount, verdict } = control;
  return (
    <div className="flex flex-col gap-1">
      {meanGap !== null && rangeLow !== null && rangeHigh !== null && (
        <>
          <span className="text-lg font-semibold tabular-nums">{formatGap(meanGap)}</span>
          <span className="flex flex-wrap gap-x-2 text-sm">
            <GlossaryTerm term="plausibleRange" plain={plain.isRangeShownBefore} />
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
      <span className="flex flex-wrap gap-x-2 text-sm">
        <GlossaryTerm term="verdict" plain={plain.isVerdictShownBefore} />
        <span>{verdictWords(verdict)}</span>
      </span>
    </div>
  );
}

/**
 * The two checks of a profile, neither of which replaces its verdict (SEN-27, SEN-38,
 * H-SEN-12): the control mean gap, of the valid cases and of the excluded ones whose gap
 * is known, with its range, its cases and the verdict it would give, under "Including
 * excluded cases"; and the warning of a verdict that depends on manual exclusions, while
 * it does.
 */
export function ProfileChecks(props: ProfileChecksProps): ReactNode {
  const { values } = props;
  return (
    <Card title={sentence('sensitivity.checks')}>
      <DefinitionList
        items={[
          {
            key: 'control',
            term: sentence('sensitivity.includingExcludedCases'),
            details: controlOf(values, props),
          },
        ]}
      />
      {values.dependsOnManualExclusions && (
        <p className="font-semibold">{sentence('sensitivity.dependsOnManualExclusions')}</p>
      )}
    </Card>
  );
}
