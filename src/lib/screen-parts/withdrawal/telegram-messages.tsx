import { formatInstant } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import type { DeletionOutcome, MessageLeft } from '@/lib/withdrawal';
import type { ReactNode } from 'react';

export type TelegramOutcomeProps = Readonly<{
  /** What the deletion requests gave, which the screen holds in memory only (CL-TEL-09). */
  outcome: DeletionOutcome;
  /** The owner's time zone (`display.timeZone`), in which the send instants are written. */
  zone: string;
}>;

/** A message that stays in the chat, with its place in the list, since two can read alike. */
type LeftLine = Readonly<{ position: number; message: MessageLeft }>;

/**
 * The messages that stay in the chat, in the order in which they were sent: those that
 * Telegram refused to delete and those it could not be reached for, which the owner deletes
 * by hand alike (CL-TEL-09).
 */
function leftLines({ refused, unreachable }: DeletionOutcome): readonly LeftLine[] {
  return [...refused, ...unreachable]
    .toSorted((first, second) => first.sentAt - second.sentAt)
    .map((message, index) => ({ position: index + 1, message }));
}

/** The send date and time of a message with the zone, and whether it was a digest. */
function lineText({ sentAt, isDigest }: MessageLeft, zone: string): string {
  const written = formatInstant(sentAt, zone, 'full');
  return isDigest ? sentence('sensitiveData.messageLeftDigest', { sentAt: written }) : written;
}

/**
 * What became of the Telegram messages after an erasure (TEL-38, CL-TEL-09, CL-DSN-13): how
 * many were deleted, then how many stay in the chat for the owner to delete, each with its
 * send date and time. The list is whole, however long: it is shown once. Renders nothing
 * when no message was deleted and none is left, as for an event about which none was sent.
 */
export function TelegramOutcome({ outcome, zone }: TelegramOutcomeProps): ReactNode {
  const left = leftLines(outcome);
  if (outcome.deletedCount === 0 && left.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <p>{sentence('sensitiveData.messagesDeleted', { k: formatCount(outcome.deletedCount) })}</p>
      {left.length > 0 && (
        <>
          <p>{sentence('sensitiveData.messagesLeft', { k: formatCount(left.length) })}</p>
          <ul className="flex list-disc flex-col gap-2 pl-5">
            {left.map(({ position, message }) => (
              <li key={position}>{lineText(message, zone)}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
