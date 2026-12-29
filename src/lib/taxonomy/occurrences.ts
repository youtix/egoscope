// The occurrences of a type, one by one, as detection attached them (TAX-18, H-TAX-12).
import 'server-only';

import { asc, desc, eq } from 'drizzle-orm';

import { followedPlayers, typeOccurrences } from '@/lib/db';

import { instant } from './queries';

import type { ArticleReference } from './detection-proposals';
import type { Reader } from './queries';
import type { EpochMs } from '@/lib/time';

/**
 * A fact that detection attached to a type, about one followed player, with the reference
 * of its article as it was copied, never its text (TAX-18, H-TAX-12, DSN-08, DSN-09,
 * COL-20). `isOriginatingFact` marks the fact that created a detection proposal.
 */
export type TypeOccurrence = Readonly<{
  id: number;
  isOriginatingFact: boolean;
  recordedAt: EpochMs;
  player: Readonly<{ id: string; displayName: string }>;
  justification: string | null;
  article: ArticleReference;
}>;

/**
 * Every occurrence of the type `typeId`, the originating one included (TAX-18, H-TAX-12,
 * DSN-08, DSN-09, COL-20): the originating fact first, then by recording instant, then by
 * identifier. The read judges no status, so the list is empty only when the type has no
 * occurrence: a type that nothing was attached to, an identifier that no type has, and a
 * calendar-derived type, which never takes one (CL-TAX-21).
 */
export async function occurrencesOf(
  db: Reader,
  typeId: string,
): Promise<readonly TypeOccurrence[]> {
  const rows = await db
    .select({
      occurrence: typeOccurrences,
      player: { id: followedPlayers.id, displayName: followedPlayers.displayName },
    })
    .from(typeOccurrences)
    .innerJoin(followedPlayers, eq(followedPlayers.id, typeOccurrences.playerId))
    .where(eq(typeOccurrences.eventTypeId, typeId))
    .orderBy(
      desc(typeOccurrences.isOriginatingFact),
      asc(typeOccurrences.recordedAt),
      asc(typeOccurrences.id),
    );
  return rows.map(({ occurrence, player }) => ({
    id: occurrence.id,
    isOriginatingFact: occurrence.isOriginatingFact,
    recordedAt: instant(occurrence.recordedAt),
    player,
    justification: occurrence.justification,
    article: {
      url: occurrence.articleUrl,
      outlet: occurrence.articleOutlet,
      title: occurrence.articleTitle,
      publishedAt: instant(occurrence.articlePublishedAt),
      publicationPrecision: occurrence.articlePublicationPrecision,
    },
  }));
}
