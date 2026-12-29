// The world of the interface area, Lot 1 (module map, testing): one installation that holds at
// once the states that the sweeps of the interface open, lists of more than one page, every
// status of a player, a request and a type, and incidents. Its names are invented.
import { eq, sql } from 'drizzle-orm';

import { cancelRequestToDo } from '@/lib/backtests';
import { followedPlayers, playerStatusChanges } from '@/lib/db';
import { hide, listOpen, open } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { now } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { setOwnerParam } from '../factories/params';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow } from '../rows';

import type { World } from '../scenarios';
import type { Database, Transaction } from '@/lib/db';

// The least page size that the parameter takes, so that eleven rows make two pages.
const PAGE_SIZE = 10;

// One more than a page. The first also tells that the scenario ran: only it writes him.
const ACTIVE_PLAYERS = [
  'Aldous Wickfen',
  'Benno Farrowdale',
  'Caspar Thornmere',
  'Dunstan Pellwick',
  'Edric Larkmoor',
  'Fenwick Stonebeck',
  'Garrick Oldwater',
  'Hollis Crowmere',
  'Isidor Windholt',
  'Jorvik Marshgrove',
  'Kester Eldenbrook',
] as const;
const PAUSED_PLAYER = 'Leopold Harrowgate';
const WITHDRAWN_PLAYER = 'Magnus Wexcombe';

const REJECTED_TYPE = {
  id: 'pregame-outfit',
  name: 'Pregame outfit',
  status: 'rejected',
  origin: 'exploration',
  rejectionReason: 'out_of_scope',
  definition:
    'The clothes that a player wears on the way to a game draw the attention of the press.',
  inclusionCriteria: 'An outlet writes about the outfit of the player on the day of a game.',
  exclusionCriteria: 'The uniform of the team.',
  datingRule: 'The day of the game.',
  genericExample: 'A player arrives at the arena in a coat that the press comments on.',
  documentationDifficulty: 'easy',
} as const;

const WITHDRAWN_TYPE = {
  id: 'travel-delay',
  name: 'Team travel delay',
  status: 'withdrawn',
  origin: 'exploration',
  withdrawalReasonKind: 'entered',
  withdrawalReason: 'A delayed trip touches the whole team and not one followed player.',
  definition: 'The team of the player reaches the city of a game later than planned.',
  inclusionCriteria: 'The press reports that the trip of the team was delayed.',
  exclusionCriteria: 'A delay that the press does not report.',
  datingRule: 'The day of the delayed trip.',
  genericExample: 'A storm keeps a team on the ground until the morning of a game.',
  documentationDifficulty: 'hard',
} as const;

/** Writes the active players, each with his request to do. */
async function writeActivePlayers(db: Database): Promise<void> {
  for (const displayName of ACTIVE_PLAYERS) {
    const player = await insertUnmappedPlayer(db, { displayName });
    await insertRequest(db, { playerId: player.id });
  }
}

/** Writes the paused player, whose request was imported. */
async function writePausedPlayer(db: Database): Promise<void> {
  const player = await insertUnmappedPlayer(db, { displayName: PAUSED_PLAYER, status: 'paused' });
  const request = await insertRequest(db, { playerId: player.id });
  await insertImport(db, { request });
}

/**
 * Writes the withdrawn player as the action of his page leaves an active player it withdraws
 * (JOU-15, BKT-14): his status withdrawn by a versioned update, one dated change from active with
 * no reason, the journal entry `player_withdrawn`, and his request to do canceled. It writes
 * these rows itself, as the factory does for a paused player, since no module of `src/lib` calls
 * `withdraw` (JOU-22).
 */
async function writeWithdrawnPlayer(db: Database): Promise<void> {
  const player = await insertUnmappedPlayer(db, { displayName: WITHDRAWN_PLAYER });
  await insertRequest(db, { playerId: player.id });
  await db.transaction(async (tx) => {
    await tx
      .update(followedPlayers)
      .set({ status: 'withdrawn', rowVersion: sql`${followedPlayers.rowVersion} + 1` })
      .where(eq(followedPlayers.id, player.id));
    await tx.insert(playerStatusChanges).values({
      playerId: player.id,
      changedAt: new Date(now()),
      fromStatus: 'active',
      toStatus: 'withdrawn',
    });
    await record(tx, { messageKey: 'player_withdrawn', playerId: player.id });
    await cancelRequestToDo(tx, player.id, 'player_withdrawn');
  });
}

/** The identifier of the export reminder that is open in `tx`. */
async function openReminderId(tx: Transaction): Promise<number> {
  const incidents = await listOpen(tx);
  const reminders = incidents.filter(({ kind }) => kind === 'export_reminder');
  return firstRow(reminders, 'the open export reminder').id;
}

/** Opens the export reminder, or finds the one already open, and hides it (IHM-20). */
async function hideExportReminder(tx: Transaction): Promise<void> {
  const opened = await open(tx, { kind: 'export_reminder' });
  const id = opened ?? (await openReminderId(tx));
  // `hide` refuses only an incident that is not open, which this one is.
  await hide(tx, id);
}

/** Opens one incident that stays shown and one that is hidden, which no task of a hermetic server closes. */
async function writeIncidents(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await open(tx, { kind: 'backup_failed', cause: 'missing_key' });
    await hideExportReminder(tx);
  });
}

/** Whether the scenario ran on `db` already. */
async function isWritten(db: Database): Promise<boolean> {
  const count = await db.$count(
    followedPlayers,
    eq(followedPlayers.displayName, ACTIVE_PLAYERS[0]),
  );
  return count > 0;
}

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own, since its page size alone would break the lists of the other journeys:
 *
 * - `display.listPageSize` at 10;
 * - eleven active players, each with a request to do, so that both lists take two pages;
 * - a paused player whose request was imported, and a withdrawn player whose request to do
 *   his withdrawal canceled;
 * - the media storm validated, a rejected type and a withdrawn type, the last two written
 *   without a dated change of status, as seeded rows;
 * - an open incident (a backup that failed for want of its key) and a hidden one (the export
 *   reminder).
 *
 * No player is mapped to the statistics source, and no event, case, profile or queued job is
 * written, so that no scheduled task has anything to change. No withdrawn event is here: a
 * withdrawal erases the event and leaves only a global counter with no player, type or date
 * (DSN-29), so no list shows one. Once applied, it is left as it is.
 */
async function interfaceLot1World(db: Database): Promise<void> {
  if (await isWritten(db)) {
    return;
  }
  await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
  await insertEventType(db);
  await insertEventType(db, REJECTED_TYPE);
  await insertEventType(db, WITHDRAWN_TYPE);
  await writeActivePlayers(db);
  await writePausedPlayer(db);
  await writeWithdrawnPlayer(db);
  await writeIncidents(db);
}

/** The scenarios of the interface area, Lot 1, by name. */
export const interfaceLot1: World = {
  'interface-lot1-world': interfaceLot1World,
};
