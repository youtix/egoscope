import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { addDays, endOfLocalDay, now, startOfLocalDay, toEpochMs, userDay } from '@/lib/time';

import { insertUnmappedPlayer } from '../factories/players';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

/** One entry that `ownJournalEntries` wrote: its identifier and its message. */
type WrittenEntry = Readonly<{ id: number; messageKey: string }>;

/** What `ownJournalEntries` wrote under one key: the player, the two days and their entries. */
export type OwnJournalEntries = Readonly<{
  player: Readonly<{ id: string; name: string }>;
  /** The owner's day whose last instant holds the first entry, and the day after it. */
  firstDay: IsoDate;
  secondDay: IsoDate;
  /** The entry at the last instant of `firstDay`. */
  lateEntry: WrittenEntry;
  /** The entry at the first instant of `secondDay`, with technical details. */
  earlyEntry: WrittenEntry;
}>;

// How many owner's days before today the second day is: a few, inside the retention of
// the journal, so that no purge takes the entries.
const DAYS_BACK = 3;
// The last instant of a day, one millisecond before the next one starts.
const ONE_MILLISECOND = 1;
// The technical details of the second entry: an operation, and a duration with decimals,
// which the screen writes with a decimal point (TRV-24).
const MEASURED_DURATION_MS = 1250.5;
const EARLY_DETAILS = { operation: 'birthday-change', durationMs: MEASURED_DURATION_MS } as const;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Tobiah Wrenfield ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * Writes the instance `key`: the paused player `Tobiah Wrenfield <key>`, and two entries
 * about him in the owner's zone of `display.timeZone`, at the last instant of an owner's
 * day a few days back and at the first instant of the next one. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnJournalEntries> {
  const zone = await getParam(db, 'display.timeZone');
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const secondDay = addDays(userDay(now(), zone), -DAYS_BACK);
  const firstDay = addDays(secondDay, -1);
  const lateMessage = 'player_birthday_entered';
  const earlyMessage = 'player_birthday_changed';
  const [lateId, earlyId] = await db.transaction(async (tx) => [
    await record(tx, {
      messageKey: lateMessage,
      playerId: player.id,
      occurredAt: toEpochMs(endOfLocalDay(firstDay, zone) - ONE_MILLISECOND),
    }),
    await record(tx, {
      messageKey: earlyMessage,
      playerId: player.id,
      occurredAt: startOfLocalDay(secondDay, zone),
      technicalDetails: EARLY_DETAILS,
    }),
  ]);
  return {
    player: { id: player.id, name: player.displayName },
    firstDay,
    secondDay,
    lateEntry: { id: lateId, messageKey: lateMessage },
    earlyEntry: { id: earlyId, messageKey: earlyMessage },
  };
}

/**
 * The entries of the journal's own journey (IHM-38, TRV-24): a player of the key alone and
 * two entries about him on each side of the boundary between two owner's days, so that a
 * period filter of either day holds one of them, and the journey finds its own entries by
 * the player's name among those of every other journey.
 */
export const ownJournalEntries: InstanceScenario<OwnJournalEntries> = {
  exists: isWritten,
  write,
};
