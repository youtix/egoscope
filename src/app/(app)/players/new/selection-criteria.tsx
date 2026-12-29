import { Card, Notice } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

// The criteria of JOU-01, each with its reason, in the order of the specification.
const CRITERIA = [
  'players.criterionLeague',
  'players.criterionTalent',
  'players.criterionExposure',
] as const;

/**
 * What the owner reads before he adds a player (JOU-01, CA-JOU-01, IHM-66): the selection
 * criteria with their reasons, and that ego sensitivity is not one of them, since the
 * backtest reveals it; then his `activePlayers`, paused and withdrawn ones not counted,
 * against the `maximum` in force (JOU-04), and the full-list notice with its ways out once
 * they reach it (JOU-05). It informs only: the save, not this block, refuses an addition.
 */
export function SelectionCriteria({
  activePlayers,
  maximum,
}: Readonly<{ activePlayers: number; maximum: number }>): ReactNode {
  const max = formatCount(maximum);
  return (
    <Card title={sentence('players.criteriaTitle')}>
      <ul className="flex list-disc flex-col gap-2 pl-5">
        {CRITERIA.map((criterion) => (
          <li key={criterion}>{sentence(criterion)}</li>
        ))}
      </ul>
      <p>{sentence('players.egoNotCriterion')}</p>
      <p className="font-medium">
        {sentence('players.activeAgainstMaximum', { n: formatCount(activePlayers), max })}
      </p>
      {activePlayers >= maximum ? (
        <Notice tone="warning" message={sentence('players.fullList', { max })} />
      ) : null}
    </Card>
  );
}
