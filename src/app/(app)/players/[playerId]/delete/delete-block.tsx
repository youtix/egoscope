import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { formatDuration } from '@/lib/time';
import { Notice } from '@/lib/ui';
import { previewPlayerDeletion } from '@/lib/withdrawal';
import { sentence } from '@/lib/wording';

import { PlayerDeletion, PlayerNotWithdrawn } from './delete-view';

import type { ReactNode } from 'react';

const DAY_MS = 86_400_000;

/**
 * Reads what the deletion of the data of the player `playerId` will erase, for the owner to
 * confirm twice, with the fingerprint horizon that its limits name (JOU-24, CL-JOU-06). An
 * active or paused player is refused, with the invitation to withdraw them first (CA-JOU-15).
 * An identifier that matches no player shows the one generic page (CL-IHM-19).
 */
export async function DeleteBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  // The player is read at the request, never from a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    logger.error("The deletion of a player's data could not be previewed.", {
      cause: database.error.kind,
    });
    return <Notice tone="danger" message={sentence('players.playerNotRead')} />;
  }
  const preview = await previewPlayerDeletion(database.db, playerId);
  if (preview.ok) {
    const { displayName, rowVersion, eventCount, caseCount, requestCount, horizonDays, lines } =
      preview.value;
    return (
      <PlayerDeletion
        name={displayName}
        version={rowVersion}
        counts={{ events: eventCount, cases: caseCount, requests: requestCount }}
        horizon={formatDuration(horizonDays * DAY_MS)}
        lines={lines}
      />
    );
  }
  if (preview.error.kind === 'no_longer_exists') {
    notFound();
  }
  return (
    <PlayerNotWithdrawn playerStatus={preview.error.status} playerPath={paths.player(playerId)} />
  );
}
