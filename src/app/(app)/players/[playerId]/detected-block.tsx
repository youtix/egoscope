import 'server-only';

import { io } from 'next/cache';

import { getDb, isUuid } from '@/lib/db';
import { detectedEvents, exposure } from '@/lib/detection';
import { isLotActive, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import { Card, DefinitionList, EmptyState, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { DetectedEventLine } from '@/lib/detection';
import type { ReactNode } from 'react';

/** The separator of the marks of a line, which read as one phrase. */
const MARK_SEPARATOR = ', ';

/** What the block shows of a player: his exposure over its window and the first page of his detected events. */
type BlockData = Readonly<{
  playerId: string;
  exposureCount: number;
  windowDays: number;
  lines: readonly DetectedEventLine[];
  hasNextPage: boolean;
}>;

/** What the block shows of the player `playerId`, or null when no player has it (JOU-03, JOU-26). */
async function blockData(db: Database, playerId: string): Promise<BlockData | null> {
  // The exposure indicator reads the clock for the owner's day.
  await io();
  const player = await getPlayer(db, playerId);
  if (player === null) {
    return null;
  }
  const [exposureCount, windowDays, page] = await Promise.all([
    exposure(db, player.id),
    getParam(db, 'players.exposureWindowDays'),
    detectedEvents(db, { playerId: player.id }),
  ]);
  return {
    playerId: player.id,
    exposureCount,
    windowDays,
    lines: page.items,
    hasNextPage: page.hasNextPage,
  };
}

/** What a dismissal says: its reason, and whether it came before or after tip-off (DET-46, CL-DET-15). */
function dismissalText(dismissal: NonNullable<DetectedEventLine['dismissal']>): string {
  const reason = valueLabel('DismissalReason', dismissal.reason);
  return sentence(
    dismissal.isPostTipOff
      ? 'detection.playerDismissedAfterTipOff'
      : 'detection.playerDismissedBeforeTipOff',
    { reason },
  );
}

/** The detection confidence of a line, or "You" for an event that no model rated (DET-25, CL-DET-07). */
function confidenceText(line: DetectedEventLine): string {
  return line.detectionConfidence === null
    ? valueLabel('ClassificationOrigin', line.classificationOrigin)
    : formatCount(line.detectionConfidence);
}

/**
 * One detected event: its type, linking to its page, with its status when dismissed, its
 * detection confidence or "You", the reason of a dismissal and its marks (DET-43, DET-25,
 * DET-32, DET-33, DET-58). The reason and the marks appear only when the event has them.
 * The `first` line of the block opens the definitions of its terms, the later ones write
 * them as text (IHM-15, CL-IHM-26).
 */
function DetectedLine({
  line,
  first,
}: Readonly<{ line: DetectedEventLine; first: boolean }>): ReactNode {
  const { dismissal, marks } = line;
  return (
    <DefinitionList
      items={[
        {
          term: <GlossaryTerm term="eventType" plain={!first} />,
          key: 'type',
          details: (
            <span className="flex flex-wrap items-center gap-2">
              <TextLink href={paths.event(line.id)} label={line.typeName} />
              {dismissal === null ? null : (
                <StatusPill label={label('DetectedEventStatus', 'dismissed')} />
              )}
            </span>
          ),
        },
        {
          term: <GlossaryTerm term="detectionConfidence" plain={!first} />,
          key: 'confidence',
          details: confidenceText(line),
        },
        ...(dismissal === null
          ? []
          : [
              {
                term: sentence('detection.playerDetectedReason'),
                details: dismissalText(dismissal),
              },
            ]),
        ...(marks.length === 0
          ? []
          : [
              {
                term: sentence('detection.playerDetectedMarks'),
                details: marks.map((mark) => valueLabel('EventMark', mark)).join(MARK_SEPARATOR),
              },
            ]),
      ]}
    />
  );
}

/** The player's detected events, newest first, or why there is none (IHM-56). */
function DetectedList({ data }: Readonly<{ data: BlockData }>): ReactNode {
  if (data.lines.length === 0) {
    return (
      <EmptyState
        title={sentence('detection.playerDetectedNone')}
        reason={sentence('detection.playerDetectedNoneReason')}
        headingLevel="h3"
      />
    );
  }
  return (
    <>
      <ol className="flex flex-col gap-4">
        {data.lines.map((line, index) => (
          <li key={line.id}>
            <DetectedLine line={line} first={index === 0} />
          </li>
        ))}
      </ol>
      {data.hasNextPage && (
        <TextLink
          href={paths.detectedEvents(data.playerId)}
          label={sentence('detection.playerDetectedShowAll')}
        />
      )}
    </>
  );
}

/**
 * The Lot 2 detected-events block of the player page (JOU-03, JOU-26, DET-57, CL-JOU-19,
 * IHM-22, IHM-56): his exposure indicator, the articles that cited him over
 * `players.exposureWindowDays`, read from the prefilter's daily counts, which outlive the
 * articles and call no model; then his detected events, dismissed ones included, newest
 * first, the first page of them with a link to the screen of all of them when he has
 * more. Nothing in Lot 1, for a malformed identifier or for an identifier that names no
 * player.
 */
export async function DetectedBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  if (!isLotActive(2) || !isUuid(playerId)) {
    return null;
  }
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The detected events block cannot be read: ${database.error.kind}.`);
  }
  const data = await blockData(database.db, playerId);
  if (data === null) {
    return null;
  }
  return (
    <section aria-label={sentence('interface.detectedEvents')}>
      <Card
        title={<GlossaryTerm term="detectedEvent" label={sentence('interface.detectedEvents')} />}
      >
        <DefinitionList
          items={[
            {
              term: sentence('detection.playerExposure'),
              details: sentence('detection.playerExposureCount', {
                count: formatCount(data.exposureCount),
                days: formatCount(data.windowDays),
              }),
            },
          ]}
        />
        <DetectedList data={data} />
      </Card>
    </section>
  );
}
