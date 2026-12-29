// The names and values of the fields of the refetch form of the status screen, which the
// form and the Server Action that reads it share: a plain module, so that a client component
// and the action import the same names (STA-44, IHM-70).

/** What the owner refetches: one game, one season or one player's whole history. */
export const SCOPE_FIELD = 'scope';

/** The game, by identifier, of a refetch of one game. */
export const GAME_FIELD = 'game';

/** The season of a refetch of one season. */
export const SEASON_FIELD = 'season';

/** The player, by identifier, of a refetch of a whole history. */
export const PLAYER_FIELD = 'player';

/** The values of the scope field, one per kind of refetch (STA-44). */
export const SCOPES = ['game', 'season', 'history'] as const;

/** A kind of refetch, as the scope field sends it. */
export type Scope = (typeof SCOPES)[number];
