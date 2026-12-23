import 'server-only';

import { io } from 'next/cache';

import { attachedEvents } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { isLotActive, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { attachedEventText } from '@/lib/screen-parts';
import { now } from '@/lib/time';
import { Card, DefinitionList, GlossaryTerm, Notice, StatusPill, TextLink } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import type { AttachedEvent } from '@/lib/backtests';
import type { AttachedEventText } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

// The lot whose detections attach events to requests (IHM-16, BKT-18).
const DETECTION_LOT = 2;

/**
 * One attached event: the link to its page, its status when the owner dismissed it, its
 * measured game with its timing, or why none is known, the time remaining before an upcoming
 * one and, once played, that the backtest comes after it. The label of the measured game
 * opens its definition on the first event only (CL-IHM-26).
 */
function AttachedEventItem({
  event,
  text,
  first,
}: Readonly<{ event: AttachedEvent; text: AttachedEventText; first: boolean }>): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex flex-wrap items-center gap-2">
        <TextLink href={paths.event(event.id)} label={text.link} />
        {event.isDismissed && <StatusPill label={label('DetectedEventStatus', 'dismissed')} />}
      </p>
      <DefinitionList
        items={[
          {
            term: <GlossaryTerm term="measuredGame" plain={!first} />,
            key: 'game',
            details: (
              <div className="flex flex-col items-start gap-1">
                {text.timing !== null && <StatusPill label={text.timing} />}
                <span>{text.game}</span>
              </div>
            ),
          },
          ...(text.timeRemaining === null
            ? []
            : [{ term: sentence('backtests.requestTimeRemaining'), details: text.timeRemaining }]),
        ]}
      />
      {text.mention !== null && <p className="first-letter:uppercase">{text.mention}</p>}
    </div>
  );
}

/**
 * The detected events attached to a request, in Lot 2 only (IHM-16, BKT-18, CL-BKT-23),
 * in the order of their expected games, the ones without a known game last: each with a link
 * to its page and its measured game, upcoming with the time remaining or played, or why no
 * game is scheduled, under the mark "Urgent" while the request is urgent; nothing for a
 * request with no attached event. Read at each request, never refreshed by a timer; a
 * database that fails is told in words, never hidden (IHM-16).
 */
export async function AttachedEventsBlock({
  requestId,
}: Readonly<{ requestId: number }>): Promise<ReactNode> {
  if (!isLotActive(DETECTION_LOT)) {
    return null;
  }
  // The timing and the time remaining are those of the request, never of a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    logger.error('The attached events of a request could not be read.', {
      cause: database.error.kind,
    });
    return <Notice tone="danger" message={sentence('interface.eventsNotRead')} />;
  }
  const { db } = database;
  const at = now();
  const [attached, zone] = await Promise.all([
    attachedEvents(db, requestId, at),
    getParam(db, 'display.timeZone'),
  ]);
  if (attached.events.length === 0) {
    return null;
  }
  const heading = sentence('interface.detectedEvents');
  return (
    <section aria-label={heading}>
      <Card title={<GlossaryTerm term="detectedEvent" label={heading} />}>
        {attached.isUrgent && (
          <p>
            <StatusPill label={sentence('backtests.urgent')} tone="warning" />
          </p>
        )}
        <ul className="flex flex-col gap-4">
          {attached.events.map((event, index) => (
            <li key={event.id} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
              <AttachedEventItem
                event={event}
                text={attachedEventText(event, at, zone)}
                first={index === 0}
              />
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
