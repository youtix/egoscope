// The sources of a research result that join saved historical events (IMP-26, CL-IMP-14,
// CL-IMP-16): the one rule that the preview counts by and the save writes by. Pure, and
// internal to the module, out of its barrel.
import { oldestFirst } from '@/lib/ai-exchange';

import type { AcceptedEvent, CheckedSource } from '@/lib/ai-exchange';

/** What the rule reads of a source already recorded: its cleaned link (CL-IMP-14). */
type RecordedSource = Readonly<{ cleanedUrl: string }>;

/**
 * What the rule reads of an event of the player already recorded: its sources when it is
 * historical; nothing joins an event of another origin (IMP-27, CL-IMP-29).
 */
type SavedEvent =
  | Readonly<{ playerEventId: number; origin: 'historical'; sources: readonly RecordedSource[] }>
  | Readonly<{ playerEventId: number; origin: 'detected' | 'calendar' }>;

/**
 * An event of the result that is not added, at its 1-based position, as the duplicate of a
 * saved event or of the first event of its chain in the result, by that one's position.
 */
type Duplicate = Readonly<{
  position: number;
  of: Readonly<{ playerEventId: number }> | Readonly<{ position: number }>;
  event: Pick<AcceptedEvent, 'sources'>;
}>;

/** The sources of the result that join the saved event `playerEventId`, oldest first, at least one. */
type JoinedSources = Readonly<{ playerEventId: number; sources: readonly CheckedSource[] }>;

/**
 * The sources of `candidates` that join an event that cites the sources `saved` already
 * (IMP-26, CL-IMP-14, CL-IMP-16): those whose cleaned link the event does not cite, from
 * the oldest, each link once with its oldest date, as many as `maxSources` leaves room for
 * beside `saved`. No saved source ever leaves: an event at the maximum or above it takes
 * none, even an older one (IMP-28). The save cuts the sources of a new event with it too,
 * `saved` being empty.
 */
export function sourcesThatJoin(
  saved: readonly RecordedSource[],
  candidates: readonly CheckedSource[],
  maxSources: number,
): readonly CheckedSource[] {
  const cited = new Set(saved.map(({ cleanedUrl }) => cleanedUrl));
  const joining = oldestFirst(candidates).filter(({ cleanedUrl }) => {
    const isNew = !cited.has(cleanedUrl);
    cited.add(cleanedUrl);
    return isNew;
  });
  return joining.slice(0, Math.max(0, maxSources - saved.length));
}

/**
 * The sources that join each saved event of `savedEvents` that gains some (IMP-22, IMP-26,
 * CA-IMP-13, CL-IMP-13, CL-IMP-38), under the rule of `sourcesThatJoin`: the sources of
 * all its duplicates in the result, in one list, the duplicates of one of them included.
 * Only a historical event gains any (IMP-27, CL-IMP-29), and the duplicate of an event of
 * the result that is itself no duplicate of a saved one gives it none. It is the contract
 * of both sides: the preview counts what it gives and the save writes it, with no second
 * rule.
 */
export function joinedSources(
  savedEvents: readonly SavedEvent[],
  duplicates: readonly Duplicate[],
  maxSources: number,
): readonly JoinedSources[] {
  const savedByPosition = new Map(
    duplicates.flatMap(({ position, of }): [number, number][] =>
      'playerEventId' in of ? [[position, of.playerEventId]] : [],
    ),
  );
  const joining = Map.groupBy(duplicates, ({ of }) =>
    'playerEventId' in of ? of.playerEventId : savedByPosition.get(of.position),
  );
  return savedEvents.flatMap((saved): JoinedSources[] => {
    if (saved.origin !== 'historical') {
      return [];
    }
    const { playerEventId } = saved;
    const candidates = (joining.get(playerEventId) ?? []).flatMap(({ event }) => event.sources);
    const sources = sourcesThatJoin(saved.sources, candidates, maxSources);
    return sources.length === 0 ? [] : [{ playerEventId, sources }];
  });
}
