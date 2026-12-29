import { Notice, TextLink } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { Route } from 'next';
import type { ReactNode } from 'react';

/** The address of a player page, as `paths.player` writes it. */
export type PlayerPage = Route<`/players/${string}`>;

/** A name of his that another followed player also has, and that player's name and page (JOU-09). */
export type SharedName = Readonly<{ text: string; displayName: string; page: PlayerPage }>;

export type SharedNamesProps = Readonly<{ sharedNames: readonly SharedName[] }>;

/**
 * The names that a player shares with other followed players: a warning, then each name with
 * a link to the player who also has it (JOU-09). With no shared name, only the empty region
 * of the warning stays, so that screen readers announce the warning when it comes (`Notice`).
 */
export function SharedNames({ sharedNames }: SharedNamesProps): ReactNode {
  const hasSharedNames = sharedNames.length > 0;
  return (
    <>
      <Notice
        tone="warning"
        message={hasSharedNames ? sentence('players.sharedNamesWarning') : undefined}
      />
      {hasSharedNames && (
        <ul className="flex flex-col gap-2">
          {sharedNames.map((shared) => (
            <li key={`${shared.text}-${shared.page}`} className="flex flex-wrap gap-x-2">
              <span>{shared.text}</span>
              <TextLink
                href={shared.page}
                label={sentence('players.sharedWith', { player: shared.displayName })}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
