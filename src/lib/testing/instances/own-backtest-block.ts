import { inArray } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** A paused player of the instance, by identifier and name. */
type OwnPlayer = Readonly<{ id: string; name: string; status: 'paused' }>;

/** What `ownBacktestBlock` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnBacktestBlock = Readonly<{
  withoutBacktest: OwnPlayer;
  profiled: OwnPlayer;
  request: Readonly<{ id: number; reference: string }>;
  eventType: Readonly<{ id: string; name: string }>;
  /** The first day that the import left uncovered, which the supplement starts on. */
  firstUncoveredOn: string;
}>;

// The period that the profiled player's request planned for the media storm, to its
// creation day, and the shorter one that his import covered, which stops at the end of a
// season, the shape of CA-BKT-08.
const PLANNED = { startOn: '2023-10-24', endOn: '2026-11-02' } as const;
const COVERED_END = '2025-06-30';
const FIRST_UNCOVERED = '2025-07-01';

/** The names of the two players of the instance `key`, invented ones. */
const names = (key: InstanceKey) =>
  ({ withoutBacktest: `Corwin Halloway ${key}`, profiled: `Ivo Brannick ${key}` }) as const;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const { withoutBacktest, profiled } = names(key);
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(inArray(followedPlayers.displayName, [withoutBacktest, profiled]));
  return players.length > 0;
}

/** A paused player of the instance, as the answer names him. */
async function pausedPlayer(db: Database, displayName: string): Promise<OwnPlayer> {
  const player = await insertUnmappedPlayer(db, { displayName, status: 'paused' });
  return { id: player.id, name: player.displayName, status: 'paused' };
}

/**
 * Writes the instance `key`: the shared validated media storm, which it never changes once
 * written; the paused player `Corwin Halloway <key>`, without a backtest; and the paused
 * player `Ivo Brannick <key>`, whose request planned the media storm up to its creation day
 * and whose import covered it only up to the end of a season, so that the supplement after
 * an incomplete import is proposed for him. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnBacktestBlock> {
  const eventType = await insertEventType(db);
  const { withoutBacktest, profiled } = names(key);
  const playerWithout = await pausedPlayer(db, withoutBacktest);
  const playerProfiled = await pausedPlayer(db, profiled);
  const request = await insertRequest(db, {
    playerId: playerProfiled.id,
    types: [{ eventTypeId: eventType.id, ...PLANNED }],
    overrides: { createdOn: PLANNED.endOn },
  });
  await insertImport(db, {
    request,
    covered: [{ eventTypeId: eventType.id, startOn: PLANNED.startOn, endOn: COVERED_END }],
  });
  return {
    withoutBacktest: playerWithout,
    profiled: playerProfiled,
    request: { id: request.id, reference: request.reference },
    eventType: { id: eventType.id, name: eventType.name },
    firstUncoveredOn: FIRST_UNCOVERED,
  };
}

/**
 * The players of the backtest block's journey (BKT-01, BKT-06, BKT-07, TRV-76): one without
 * a backtest, for whom a journey requests one, and one profiled whose import left part of
 * his request uncovered, whose supplement a journey accepts, each without touching any other
 * journey or device. Both are paused, so that an instance takes no place under
 * `players.maxActive`, while a backtest may still be requested and accepted for them. It
 * needs no world scenario first: it writes the media storm when no scenario has, and reads
 * it unchanged otherwise.
 */
export const ownBacktestBlock: InstanceScenario<OwnBacktestBlock> = {
  exists: isWritten,
  write,
};
