import { formatInstant } from '@/lib/time';
import { sentence, valueLabel } from '@/lib/wording';

import { Facts, NamedCard } from './case-block-facts';

import type { TrackedCase } from '@/lib/tracking';
import type { ReactNode } from 'react';

/** The results transmitted about a tracked case, in the order they were sent: when, and whether each was indicative or final, never its content (SUI-19, SUI-20). */
export function TrackingResults({
  results,
  zone,
}: Readonly<{ results: TrackedCase['results']; zone: string }>): ReactNode {
  return results.length === 0 ? null : (
    <NamedCard title={sentence('tracking.transmittedResults')}>
      <Facts
        facts={results.map((result) => ({
          key: String(result.id),
          term: formatInstant(result.transmittedAt, zone, 'short'),
          details: valueLabel('TrackedGameResultKind', result.kind),
        }))}
      />
    </NamedCard>
  );
}

/**
 * The decisions that the owner took on a tracked case at or after the start of its game,
 * in the order they were recorded: when, what, and its effect on the counts (SUI-17,
 * CL-SUI-10, CL-SUI-19). A decision before the start is not shown, whatever its kind.
 */
export function TrackingDecisions({
  decisions,
  zone,
}: Readonly<{ decisions: TrackedCase['decisions']; zone: string }>): ReactNode {
  const afterTipOff = decisions.filter(({ isPostTipOff }) => isPostTipOff);
  return afterTipOff.length === 0 ? null : (
    <NamedCard title={sentence('tracking.postTipOffDecisions')}>
      <Facts
        facts={afterTipOff.map((decision) => ({
          key: String(decision.id),
          term: formatInstant(decision.decidedAt, zone, 'short'),
          details: (
            <>
              <span className="font-medium">
                {valueLabel('PostTipOffDecisionKind', decision.kind)}
              </span>
              <span>{valueLabel('PostTipOffDecisionEffect', decision.effect)}</span>
            </>
          ),
        }))}
      />
    </NamedCard>
  );
}
