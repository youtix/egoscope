// The expected games that go from a sheet with an erased event (ALE-30, CL-ALE-16;
// alert-sheets.md, section 1.9, step 6), decided on the rows of the sheet alone: the entries
// that the changes of the event produced, those that later changes naming no event produced
// from them, and these changes.
import 'server-only';

import { z } from 'zod';

import type { AlertSheetExpectedGameRow, AlertSheetUpdateRow } from './types';

type GameChange = Pick<
  AlertSheetUpdateRow,
  'id' | 'kind' | 'playerEventId' | 'occurredAt' | 'detail'
>;

type GameChainRows = Readonly<{
  eventId: number;
  entries: readonly Pick<AlertSheetExpectedGameRow, 'id' | 'recordedAt' | 'supersededAt'>[];
  updates: readonly GameChange[];
  /** When each event that remains on the sheet joined it. */
  joinedAt: readonly Date[];
}>;

/**
 * An expected-game entry that goes with the erased event, whether it still has a row or not:
 * the entry that the first change of its chain replaced, which is none of those that go, and
 * that first change, a change of the event, as the caller gave it (ALE-30, CL-ALE-16).
 */
export type ChainEntry = Readonly<{
  entryId: number;
  replacedEntryId: number;
  firstChange: GameChange;
}>;

// The two shapes of the detail of an `expected_game_changed` entry, read for their entries
// alone: a game replaced by another, and a game whose start alone moved.
const REPLACEMENT = z.object({ fromEntryId: z.number().int(), toEntryId: z.number().int() });
const CHANGE_IN_PLACE = z.object({ entryId: z.number().int() });
const GAME_CHANGE_DETAIL = z.union([REPLACEMENT, CHANGE_IN_PLACE]);

type Replacement = Readonly<z.infer<typeof REPLACEMENT> & { change: GameChange }>;
type ChangeInPlace = Readonly<z.infer<typeof CHANGE_IN_PLACE> & { change: GameChange }>;

function readChange(change: GameChange): Replacement | ChangeInPlace {
  const detail = GAME_CHANGE_DETAIL.safeParse(change.detail);
  if (!detail.success) {
    // neither the detail nor the error of its parsing, which could tell of the event
    throw new Error(
      `The expected-game change ${String(change.id)} has a detail of an unknown shape`,
    );
  }
  return { ...detail.data, change };
}

/** Whether a remaining event joined the sheet while the entry that a change made was live. */
function isJoined(
  made: Replacement,
  rows: GameChainRows,
  replacements: readonly Replacement[],
): boolean {
  const row = rows.entries.find((entry) => entry.id === made.toEntryId);
  // an unknown entry has no row any more once a game is known: its changes date it
  const next = replacements.find((other) => other.fromEntryId === made.toEntryId);
  const start = row === undefined ? made.change.occurredAt : row.recordedAt;
  const end = row === undefined ? next?.change.occurredAt : row.supersededAt;
  return rows.joinedAt.some(
    (joined) =>
      joined.getTime() >= start.getTime() &&
      (end === undefined || end === null || joined.getTime() < end.getTime()),
  );
}

/** The entries that go, by id, from the replacements of the sheet in the order of their ids. */
function goneEntriesOf(
  rows: GameChainRows,
  replacements: readonly Replacement[],
): ReadonlyMap<number, ChainEntry> {
  const gone = new Map<number, ChainEntry>();
  for (const made of replacements) {
    const { change, fromEntryId, toEntryId } = made;
    const before = gone.get(fromEntryId);
    const isOfChain =
      change.playerEventId === rows.eventId ||
      (change.playerEventId === null && before !== undefined);
    if (!isOfChain || isJoined(made, rows, replacements)) {
      continue;
    }
    const start = before ?? { replacedEntryId: fromEntryId, firstChange: change };
    gone.set(toEntryId, { ...start, entryId: toEntryId });
  }
  return gone;
}

/**
 * The expected games of one sheet that go with an erased event, and the changes that go with
 * them (ALE-30, CL-ALE-16): every change that names the event; the entry each produced; and,
 * from an entry that goes, each change naming no event, with the entry it produced or the
 * start it moved in place. A change of another event stays with its entry, and so does an
 * entry that a remaining event joined while it was live, with the change that produced it when
 * that change names no event. `entries` holds the ids that have no row any more, and both lists
 * are ascending. Throws on a detail of an unknown shape, which would leave a trace behind.
 */
export function gameChainOf(
  rows: GameChainRows,
): Readonly<{ entries: readonly ChainEntry[]; updateIds: readonly number[] }> {
  const changes = rows.updates
    .filter((update) => update.kind === 'expected_game_changed')
    .toSorted((first, second) => first.id - second.id)
    .map((update) => readChange(update));
  const gone = goneEntriesOf(
    rows,
    changes.filter((made) => 'toEntryId' in made),
  );
  const goingChanges = changes.filter((made) =>
    'toEntryId' in made
      ? made.change.playerEventId === rows.eventId || gone.has(made.toEntryId)
      : gone.has(made.entryId),
  );
  return {
    entries: [...gone.values()].toSorted((first, second) => first.entryId - second.entryId),
    updateIds: goingChanges.map((made) => made.change.id),
  };
}
