import { z } from 'zod';

import type { VerdictLevel } from '@/lib/stats-engine';

/** The names of the screen's address parameters: the verdict, the player and the type filtered. */
export const PARAMS = { verdict: 'verdict', player: 'player', type: 'type' } as const;

/** The verdict levels that the filter offers, in the order of their glossary table (SEN-23). */
export const VERDICT_LEVELS = [
  'inconclusive',
  'possible',
  'probable',
] as const satisfies readonly VerdictLevel[];

/** The profiles that the address asks for: a verdict level, a player and a type, each null for none. */
export type ProfilesQuery = Readonly<{
  verdict: VerdictLevel | null;
  playerId: string | null;
  eventTypeId: string | null;
}>;

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

// One value written once in the address; an empty, repeated or missing one names nothing.
const named = z.string().min(1).optional().catch(undefined);

const ADDRESS = z.object({
  [PARAMS.verdict]: z.enum(VERDICT_LEVELS).optional().catch(undefined),
  [PARAMS.player]: named,
  [PARAMS.type]: named,
});

/**
 * The filter that the address asks for (IHM-49, CA-IHM-12): a verdict level of its table,
 * and the player and the type that it names; a value that the address leaves empty,
 * repeats or writes outside the levels applies no filter.
 */
export function profilesQueryOf(params: AddressParams): ProfilesQuery {
  const address = ADDRESS.parse(params);
  return {
    verdict: address[PARAMS.verdict] ?? null,
    playerId: address[PARAMS.player] ?? null,
    eventTypeId: address[PARAMS.type] ?? null,
  };
}
