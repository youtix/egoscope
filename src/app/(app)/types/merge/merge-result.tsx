'use client';

import { TextLink } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { SavedMerge, TypeToMerge } from './schema';
import type { Route } from 'next';
import type { ReactNode } from 'react';

export type MergeResultProps = Readonly<{
  saved: SavedMerge;
  /** The absorbed types, in the order chosen. */
  absorbed: readonly Pick<TypeToMerge, 'name' | 'typeId'>[];
  /** The address of the surviving type's sheet. */
  typeSheetPath: Route<`/types/${string}`>;
  /** The address of the surviving type's events to review. */
  eventsToReviewPath: Route<`/types/${string}/review-events`>;
}>;

/**
 * What a saved merge did, in place of its form (TAX-27, TAX-25, TAX-26): each absorbed type,
 * merged into the surviving one; the new version of its sheet, with the link to that sheet,
 * which shows the supplements proposed; and, when the merged sheet does not cover the union,
 * how many of its events are to review, with the link to them.
 */
export function MergeResult({
  saved: { survivorName, versionNumber, eventsToReview },
  absorbed,
  typeSheetPath,
  eventsToReviewPath,
}: MergeResultProps): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-1">
        {absorbed.map(({ typeId, name }) => (
          <li key={typeId}>
            {sentence('taxonomy.mergeTypeMerged', { type: name, survivor: survivorName })}
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1">
        <p>
          {sentence('taxonomy.mergeNewVersion', {
            type: survivorName,
            version: formatCount(versionNumber),
          })}
        </p>
        <TextLink href={typeSheetPath} label={sentence('interface.typeSheet')} />
      </div>
      {eventsToReview !== null && (
        <div className="flex flex-col gap-1">
          <p>
            {sentence('taxonomy.mergeEventsToReview', {
              type: survivorName,
              n: formatCount(eventsToReview),
            })}
          </p>
          <TextLink href={eventsToReviewPath} label={sentence('interface.eventsToReview')} />
        </div>
      )}
    </div>
  );
}
