import { z } from 'zod';

import { variantsOf } from '@/lib/screen-parts';

import type { Addition } from './addition';
import type { CandidateSearch } from './candidate-list';
import type { PlayerPage, SharedName } from '@/lib/screen-parts';
import type { FieldErrors } from '@/lib/ui';

// The names of the fields that the form sends and that its Server Actions read: the display
// name, the current team and the identity chosen. `variantField` of `@/lib/screen-parts`
// names those of the name variants.
export const NAME_FIELD = 'displayName';
export const TEAM_FIELD = 'team';
export const IDENTITY_FIELD = 'identity';

/** The value of the first choice of the team, before the owner chooses one. */
export const NO_TEAM = '';
// The value of the choice that no candidate fits.
const NO_IDENTITY = '';

/** What an answer hands on to the next one, whatever it says. */
export type KeptState = Readonly<{
  /** The last search for the candidates. */
  search: CandidateSearch;
  /** The names that the last answer shows as shared with other followed players (JOU-09). */
  sharedNames: readonly SharedName[];
  /** Every shared name that this form has shown, one key per name and player: none blocks a save twice. */
  flagged: readonly string[];
}>;

/** The state of the add-a-player form, which `useActionState` hands back to the actions. */
export type AddPlayerState = KeptState &
  Readonly<{
    errors?: FieldErrors;
    message?: string;
    /** The page of the player who already has the identity chosen (CA-JOU-08). */
    followedPage?: PlayerPage;
  }>;

/** The state of a form that has searched and shown nothing yet. */
export const NOTHING_SHOWN: KeptState = {
  search: { status: 'not_searched' },
  sharedNames: [],
  flagged: [],
};

const PLAYER_PAGES = '/players/';
const playerPage = z.custom<PlayerPage>(
  (value) => typeof value === 'string' && value.startsWith(PLAYER_PAGES),
);

const choice = z.object({ value: z.string(), label: z.string() });
const followedIdentity = z.object({ line: z.string(), page: playerPage });
const sharedName = z.object({ text: z.string(), displayName: z.string(), page: playerPage });
const notSearched = z.object({ status: z.literal('not_searched') });
const loading = z.object({ status: z.literal('loading') });
const searched = z.object({
  status: z.literal('searched'),
  choices: z.array(choice),
  followed: z.array(followedIdentity),
});
const keptState = z.object({
  search: z.discriminatedUnion('status', [notSearched, loading, searched]),
  sharedNames: z.array(sharedName),
  flagged: z.array(z.string()),
});

// The largest identifier that a Postgres `integer` holds.
const MAX_INTEGER = 2_147_483_647;
const teamId = z.number().max(MAX_INTEGER);
const noTeam = z.literal(NO_TEAM).transform(() => null);
// An identifier written in decimal without a leading zero.
const chosenTeam = z
  .string()
  .regex(/^[1-9]\d{0,9}$/u)
  .transform(Number)
  .pipe(teamId);

const addition = z.object({
  displayName: z.string(),
  teamId: z.union([noTeam, chosenTeam]),
  // Null for a form without the group of the candidates.
  sourcePlayerRef: z
    .string()
    .nullable()
    .transform((value) => (value === NO_IDENTITY ? null : value)),
});

/**
 * What the actions read of the state that the form handed back, which comes from the browser:
 * the last search and the shared names shown (JOU-09, JOU-10). A state that no form holds
 * counts as nothing shown.
 */
export function keptStateOf(state: unknown): KeptState {
  return keptState.safeParse(state).data ?? NOTHING_SHOWN;
}

/**
 * The addition that the form sent (JOU-08, JOU-10): the name and the variants as typed, which
 * the save judges, a team or none, and the identity chosen or none; undefined for a form that
 * no screen sends, with a field missing, a file, an unknown kind of variant or a team that is
 * no identifier.
 */
export function additionOf(formData: FormData): Addition | undefined {
  const fields = addition.safeParse({
    displayName: formData.get(NAME_FIELD),
    teamId: formData.get(TEAM_FIELD),
    sourcePlayerRef: formData.get(IDENTITY_FIELD),
  });
  const variants = variantsOf(formData);
  return variants !== undefined && fields.success ? { ...fields.data, variants } : undefined;
}
