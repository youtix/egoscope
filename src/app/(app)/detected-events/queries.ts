import 'server-only';

import { detectedEventChoices, detectedEvents } from '@/lib/detection';
import { getParam } from '@/lib/params';

import type { DetectedEventsQuery } from './schema';
import type { Database } from '@/lib/db';
import type { DetectedEventChoice, DetectedEventLine, DetectedEventsFilter } from '@/lib/detection';

/** What the detected-events list shows: the filter applied, the lines of the page, the options of the filters and the owner's zone. */
export type DetectedEventsScreen = Readonly<{
  /** The filter applied, the address's without a player or a type that no option lists, and the page asked for. */
  query: DetectedEventsQuery;
  /** The events of the page that the filter keeps, newest first; none past the last page. */
  lines: readonly DetectedEventLine[];
  /** Whether a later page holds an event. */
  hasNextPage: boolean;
  /** Every player that has a detected event, by name. */
  players: readonly DetectedEventChoice[];
  /** Every type that has a detected event, by name. */
  types: readonly DetectedEventChoice[];
  zone: string;
}>;

/** The identifier `id` when an option of `options` has it, null otherwise. */
const listed = (options: readonly DetectedEventChoice[], id: string | null): string | null =>
  options.find((option) => option.id === id)?.id ?? null;

/** The filter of the read that `query` asks for. */
function filterOf({
  status,
  playerId,
  eventTypeId,
  page,
}: DetectedEventsQuery): DetectedEventsFilter {
  return {
    ...(status !== null && { status }),
    ...(playerId !== null && { playerId }),
    ...(eventTypeId !== null && { eventTypeId }),
    page,
  };
}

/**
 * The detected events that `asked` filters (IHM-32, IHM-18): the options of the player and
 * type filters, read whatever the filter, so that it never hides a choice; the filter
 * applied, without a player or a type that no option lists, which applies no filter and
 * never reaches the database; and the lines of the page asked for, `display.listPageSize`
 * at a time, none for a page past the last.
 */
export async function readDetectedEventsScreen(
  db: Database,
  asked: DetectedEventsQuery,
): Promise<DetectedEventsScreen> {
  const [{ players, types }, zone] = await Promise.all([
    detectedEventChoices(db),
    getParam(db, 'display.timeZone'),
  ]);
  const query: DetectedEventsQuery = {
    ...asked,
    playerId: listed(players, asked.playerId),
    eventTypeId: listed(types, asked.eventTypeId),
  };
  const { items, hasNextPage } = await detectedEvents(db, filterOf(query));
  return { query, lines: items, hasNextPage, players, types, zone };
}
