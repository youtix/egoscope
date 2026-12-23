import { z } from 'zod';

import type { VerdictLevel } from '@/lib/stats-engine';

/** The names of the screen's address parameters: the verdict, the player and the type filtered, and the page. */
export const PARAMS = { verdict: 'verdict', player: 'player', type: 'type', page: 'page' } as const;

/** The first page of the list, which an address without a readable page shows. */
export const FIRST_PAGE = 1;

/** The verdict levels that the filter offers, in the order of their glossary table (SEN-23). */
export const VERDICT_LEVELS = [
  'inconclusive',
  'possible',
  'probable',
] as const satisfies readonly VerdictLevel[];

/** The profiles that the address asks for: a verdict level, a player and a type, each null for none, and the page of the list. */
export type ProfilesQuery = Readonly<{
  verdict: VerdictLevel | null;
  playerId: string | null;
  eventTypeId: string | null;
  page: number;
}>;

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

// One value written once in the address; an empty, repeated or missing one names nothing.
const named = z.string().min(1).optional().catch(undefined);

// The page written once, a safe whole number of at least 1; anything else is the first.
const paged = z.string().transform(Number).pipe(z.int().min(FIRST_PAGE)).catch(FIRST_PAGE);

const ADDRESS = z.object({
  [PARAMS.verdict]: z.enum(VERDICT_LEVELS).optional().catch(undefined),
  [PARAMS.player]: named,
  [PARAMS.type]: named,
  [PARAMS.page]: paged,
});

/**
 * The filter and the page that the address asks for (IHM-49, IHM-18, CA-IHM-12): a verdict
 * level of its table, and the player and the type that it names; a value that the address
 * leaves empty, repeats or writes outside the levels applies no filter. The page is the
 * first one unless the address writes, once, a whole number of at least 1.
 */
export function profilesQueryOf(params: AddressParams): ProfilesQuery {
  const address = ADDRESS.parse(params);
  return {
    verdict: address[PARAMS.verdict] ?? null,
    playerId: address[PARAMS.player] ?? null,
    eventTypeId: address[PARAMS.type] ?? null,
    page: address[PARAMS.page],
  };
}
