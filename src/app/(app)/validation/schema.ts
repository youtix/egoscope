import { z } from 'zod';

import type { AddressParams } from '@/lib/screen-parts';

/** The names of the screen's address parameters: the player and the type filtered. */
export const PARAMS = { player: 'player', type: 'type' } as const;

/** The rows that the address asks for: those of a player and of a type, each null for none. */
export type ValidationQuery = Readonly<{ playerId: string | null; eventTypeId: string | null }>;

// One value written once in the address; an empty, repeated or missing one names nothing.
const named = z.string().min(1).optional().catch(undefined);

const ADDRESS = z.object({ [PARAMS.player]: named, [PARAMS.type]: named });

/**
 * The filter that the address asks for (IHM-35): the player and the type that it names, a
 * value that it leaves empty or repeats applying no filter. Whether the table has a row for
 * them is for the screen's read to say.
 */
export function validationQueryOf(params: AddressParams): ValidationQuery {
  const address = ADDRESS.parse(params);
  return {
    playerId: address[PARAMS.player] ?? null,
    eventTypeId: address[PARAMS.type] ?? null,
  };
}
