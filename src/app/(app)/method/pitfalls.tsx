import { DefinitionList, Disclosure } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

type Pitfall = Readonly<{ title: string; trap: string; limits: string; remains: string }>;

/** The six interpretation pitfalls of 08, in its order, each written in plain words (IHM-69). */
function pitfalls(): readonly Pitfall[] {
  return [
    {
      title: sentence('overview.pitfallSmallSamplesTitle'),
      trap: sentence('overview.pitfallSmallSamples'),
      limits: sentence('overview.pitfallSmallSamplesLimits'),
      remains: sentence('overview.pitfallSmallSamplesRemains'),
    },
    {
      title: sentence('overview.pitfallRegressionTitle'),
      trap: sentence('overview.pitfallRegression'),
      limits: sentence('overview.pitfallRegressionLimits'),
      remains: sentence('overview.pitfallRegressionRemains'),
    },
    {
      title: sentence('overview.pitfallComparisonsTitle'),
      trap: sentence('overview.pitfallComparisons'),
      limits: sentence('overview.pitfallComparisonsLimits'),
      remains: sentence('overview.pitfallComparisonsRemains'),
    },
    {
      title: sentence('overview.pitfallHighStakesTitle'),
      trap: sentence('overview.pitfallHighStakes'),
      limits: sentence('overview.pitfallHighStakesLimits'),
      remains: sentence('overview.pitfallHighStakesRemains'),
    },
    {
      title: sentence('overview.pitfallPressBiasTitle'),
      trap: sentence('overview.pitfallPressBias'),
      limits: sentence('overview.pitfallPressBiasLimits'),
      remains: sentence('overview.pitfallPressBiasRemains'),
    },
    {
      title: sentence('overview.pitfallHindsightTitle'),
      trap: sentence('overview.pitfallHindsight'),
      limits: sentence('overview.pitfallHindsightLimits'),
      remains: sentence('overview.pitfallHindsightRemains'),
    },
  ];
}

/**
 * The interpretation pitfalls of 08, one block each that opens on demand (IHM-69): why a
 * verdict can mislead, what the app does about it and what it cannot do.
 */
export function Pitfalls(): ReactNode {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {pitfalls().map(({ title, trap, limits, remains }) => (
        <li key={title}>
          <Disclosure summary={title}>
            <div className="flex flex-col gap-3">
              <p>{trap}</p>
              <DefinitionList
                items={[
                  { term: sentence('overview.pitfallLimitedBy'), details: limits },
                  { term: sentence('overview.pitfallRemains'), details: remains },
                ]}
              />
            </div>
          </Disclosure>
        </li>
      ))}
    </ul>
  );
}
