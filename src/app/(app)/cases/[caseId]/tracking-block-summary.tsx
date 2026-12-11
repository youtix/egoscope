import { formatGameTime, formatInstant } from '@/lib/time';
import { Card, GlossaryTerm, StatusPill } from '@/lib/ui';
import { definition, sentence, valueLabel } from '@/lib/wording';

import { factOf, Facts, Part, TermHeading } from './case-block-facts';

import type { Fact } from './case-block-facts';
import type { TipOff } from '@/lib/time';
import type { TrackedCase } from '@/lib/tracking';
import type { ReactNode } from 'react';

type Games = Readonly<{ expected: TipOff | null; measured: TipOff | null }>;

type TrackingSummaryProps = Readonly<{
  tracked: Pick<TrackedCase, 'createdAt' | 'recordingTiming'>;
  /** The expected game and the measured game of the case, each null while unknown. */
  games: Games;
  zone: string;
}>;

/**
 * The game of a tracked case: the expected game, with its tip-off in the owner's zone, its US
 * day when it differs and a note that it is only expected, until the measured game is
 * established, and that game after (SUI-03, CL-TRV-02, CL-IHM-07).
 */
function gameFact({ expected, measured }: Games, zone: string): Fact {
  if (measured !== null) {
    return {
      key: 'measured',
      term: <GlossaryTerm term="measuredGame" plain />,
      details: formatGameTime(measured, zone, 'full'),
    };
  }
  return {
    key: 'expected',
    term: sentence('tracking.expectedGame'),
    details:
      expected === null ? (
        sentence('tracking.noExpectedGame')
      ) : (
        <>
          <span>{formatGameTime(expected, zone, 'full')}</span>
          <span className="text-sm text-ink-muted">{sentence('tracking.expectedGameNote')}</span>
        </>
      ),
  };
}

/**
 * The summary of the tracking of a case: its creation instant, whether it was recorded in
 * time or after tip-off, and its expected game, or its measured game once established
 * (SUI-03, SUI-06, CL-SUI-03).
 */
export function TrackingSummary({ tracked, games, zone }: TrackingSummaryProps): ReactNode {
  const facts: readonly Fact[] = [
    {
      key: 'created',
      term: sentence('tracking.trackedCreated'),
      details: formatInstant(tracked.createdAt, zone, 'full'),
    },
    ...factOf(
      { key: 'recording', term: sentence('tracking.trackedRecording') },
      tracked.recordingTiming,
      (timing) => <StatusPill label={valueLabel('RecordingTiming', timing)} />,
    ),
    gameFact(games, zone),
  ];
  return (
    <Part name={definition('trackedCase').label}>
      <Card>
        <TermHeading>
          <GlossaryTerm term="trackedCase" />
        </TermHeading>
        <Facts facts={facts} />
      </Card>
    </Part>
  );
}
