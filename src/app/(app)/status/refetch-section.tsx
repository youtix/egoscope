import { refetchChoices } from '@/lib/games';
import { formatGameTime } from '@/lib/time';
import { Card, EmptyState } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { statusContext } from './queries';
import { refetchFromStatus } from './refetch-actions';
import { RefetchForm } from './refetch-form';

import type { RefetchOptions } from './refetch-form';
import type { RefetchChoices } from '@/lib/games';
import type { ReactNode } from 'react';

/** A game in words: its two teams, then its start in the owner's zone. */
function gameText(game: RefetchChoices['games'][number], zone: string): string {
  const { awayTeam, homeTeam } = game;
  return sentence('crossCutting.statusRefetchGame', {
    awayLocation: awayTeam.location,
    awayName: awayTeam.name,
    homeLocation: homeTeam.location,
    homeName: homeTeam.name,
    start: formatGameTime(game, zone, 'short'),
  });
}

/** The choices as the lists of the form show them, in their order. */
function optionsOf({ games, seasons, players }: RefetchChoices, zone: string): RefetchOptions {
  return {
    games: games.map((game) => ({ value: String(game.id), label: gameText(game, zone) })),
    seasons: seasons.map(({ season }) => ({ value: season, label: season })),
    players: players.map(({ id, displayName }) => ({ value: id, label: displayName })),
  };
}

/**
 * The refetch of statistics on the status screen (STA-44, IHM-70): the form that forces the
 * read of a recent game, a season or a player's whole history among what the app can read
 * again now, or why there is nothing to refetch yet and what fills the lists (IHM-56).
 */
export async function RefetchSection(): Promise<ReactNode> {
  const { db, zone, at } = await statusContext();
  const options = optionsOf(await refetchChoices(db, at), zone);
  const hasChoice = Object.values(options).some((list) => list.length > 0);
  return (
    <Card title={sentence('crossCutting.statusRefetch')}>
      {hasChoice ? (
        <RefetchForm action={refetchFromStatus} {...options} />
      ) : (
        <EmptyState
          title={sentence('crossCutting.statusRefetchNothing')}
          reason={sentence('crossCutting.statusRefetchNothingReason')}
          headingLevel="h3"
        />
      )}
    </Card>
  );
}
