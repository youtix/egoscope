// The names and values of the fields of the refetch form of the games block, which the form
// and the Server Action that reads it share: a plain module, so that the client component and
// the action import the same names (STA-44, CL-STA-33).

/** What the owner refetches: his whole history, one season or one game. */
export const SCOPE_FIELD = 'scope';

/** The season of a refetch of one season. */
export const SEASON_FIELD = 'season';

/** The game, by identifier, of a refetch of one game. */
export const GAME_FIELD = 'game';

/** The values of the scope field, one per kind of refetch (STA-44). */
export const SCOPES = ['history', 'season', 'game'] as const;

/** A kind of refetch, as the scope field sends it. */
export type Scope = (typeof SCOPES)[number];
