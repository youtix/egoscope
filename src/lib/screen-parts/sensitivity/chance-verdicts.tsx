import { DefinitionList } from '@/lib/ui';
import { formatCount, formatExpectedCount, sentence } from '@/lib/wording';

import type { ProfileListing } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

export type ChanceVerdictsProps = Readonly<{
  /** The evaluated pairs and the verdicts chance alone would produce among them. */
  chance: ProfileListing['expectedFalseSignals'];
}>;

/**
 * The evaluated pairs and the verdicts chance alone would produce among them, as the
 * profile list and the Method and limits page show them (SEN-41, CL-SEN-20, CL-VUE-11):
 * the count of pairs, then the expected verdicts at least possible and probable, each
 * written "about", with one decimal (CL-SEN-20).
 */
export function ChanceVerdicts({ chance }: ChanceVerdictsProps): ReactNode {
  return (
    <>
      <DefinitionList
        items={[
          {
            term: sentence('overview.evaluatedPairs'),
            details: formatCount(chance.evaluatedPairCount),
          },
        ]}
      />
      <p>
        {sentence('overview.chanceVerdicts', {
          n: formatExpectedCount(chance.atLeastPossibleCount),
          m: formatExpectedCount(chance.probableCount),
        })}
      </p>
    </>
  );
}
