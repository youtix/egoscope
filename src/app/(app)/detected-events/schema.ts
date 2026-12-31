import { z } from 'zod';

import type { DetectedState } from '@/lib/events';

/** The names of the screen's address parameters: the status, the player and the type filtered, and the page. */
export const PARAMS = { status: 'status', player: 'player', type: 'type', page: 'page' } as const;

/** The first page of the list, which an address without a readable page shows. */
export const FIRST_PAGE = 1;

/** The statuses that the filter offers, in the order of their glossary table (IHM-32). */
export const STATUSES = [
  'detected',
  'dismissed',
] as const satisfies readonly DetectedState['detectedStatus'][];

/** The events that the address asks for: a status, a player and a type, each null for none, and the page of the list. */
export type DetectedEventsQuery = Readonly<{
  status: DetectedState['detectedStatus'] | null;
  playerId: string | null;
  eventTypeId: string | null;
  page: number;
}>;

/** The screen's address parameters, as Next.js gives them. */
type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

// One value written once in the address; an empty, repeated or missing one names nothing.
const named = z.string().min(1).optional().catch(undefined);

// The page written once, a safe whole number of at least 1; anything else is the first.
const paged = z.string().transform(Number).pipe(z.int().min(FIRST_PAGE)).catch(FIRST_PAGE);

const ADDRESS = z.object({
  [PARAMS.status]: z.enum(STATUSES).optional().catch(undefined),
  [PARAMS.player]: named,
  [PARAMS.type]: named,
  [PARAMS.page]: paged,
});

/**
 * The filter and the page that the address asks for (IHM-32, IHM-18): one of the two
 * statuses, and the player and the type that it names; a value that the address leaves
 * empty, repeats or writes outside the statuses applies no filter. The page is the first
 * one unless the address writes, once, a whole number of at least 1.
 */
export function detectedEventsQueryOf(params: AddressParams): DetectedEventsQuery {
  const address = ADDRESS.parse(params);
  return {
    status: address[PARAMS.status] ?? null,
    playerId: address[PARAMS.player] ?? null,
    eventTypeId: address[PARAMS.type] ?? null,
    page: address[PARAMS.page],
  };
}
