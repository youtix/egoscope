import { paths } from '@/lib/navigation';
import { Card, EmptyState, TextLink } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import type { ArticleFate, RecognizedPlayer } from '@/lib/detection';
import type { ReactNode } from 'react';

/** One recognized player: his name, who recognized him, and why his part is not relevant, if it is (DET-54, DET-49). */
function PlayerLine({ player }: Readonly<{ player: RecognizedPlayer }>): ReactNode {
  return (
    <li className="flex flex-col gap-1">
      <TextLink href={paths.player(player.playerId)} label={player.displayName} />
      <span className="text-ink-muted">{valueLabel('PartRecognition', player.recognizedBy)}</span>
      {player.notRelevantReason !== null && (
        <span>
          {sentence('detection.articlePartReason', {
            reason: valueLabel('NotRelevantReason', player.notRelevantReason),
          })}
        </span>
      )}
    </li>
  );
}

/**
 * The players recognized in the article, in the order of their parts, each linked to his
 * page and written with who recognized him (DET-54, DET-49); with none, the empty state
 * that says why: the detection has not read the article yet, or the prefilter recognized
 * nobody in it, for an article stored with no part (IHM-56, CL-DET-01).
 */
export function RecognizedPlayers({
  players,
  processingStatus,
}: Readonly<{
  players: readonly RecognizedPlayer[];
  processingStatus: ArticleFate['processingStatus'];
}>): ReactNode {
  if (players.length === 0) {
    return (
      <EmptyState
        title={sentence('detection.articleNoRecognizedPlayer')}
        reason={sentence(
          processingStatus === 'to_analyze'
            ? 'detection.articleNoRecognizedPlayerReason'
            : 'detection.articleNoRecognizedPlayerPrefilter',
        )}
      />
    );
  }
  return (
    <Card title={sentence('detection.articleRecognizedPlayers')}>
      <ul className="flex flex-col gap-3">
        {players.map((player) => (
          <PlayerLine key={player.playerId} player={player} />
        ))}
      </ul>
    </Card>
  );
}
