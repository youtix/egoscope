import { eq } from 'drizzle-orm';

import { cases, followedPlayers, importEventOutcomes, journalEntries } from '@/lib/db';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { endOfDayPacific, now, toIsoDate, userDay } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertEventSource, insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertProfile } from '../factories/profiles';
import { firstRow } from '../rows';
import { BEREAVEMENT, validatedBereavementType } from '../worlds/sensitive-crosscutting-lot1';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';
import type { EpochMs, IsoDate } from '@/lib/time';

/** One event of `ownBereavementEvent`, with the texts that only it holds. */
type OwnEvent = Readonly<{
  id: number;
  referenceDateOn: string;
  description: string;
  sourceTitle: string;
  entryId: number;
}>;

/** What `ownBereavementEvent` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnBereavementEvent = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  eventType: Readonly<{ id: string; name: string }>;
  request: Readonly<{ id: number; reference: string }>;
  imported: Readonly<{ id: number; sequenceNumber: number }>;
  /** The owner's day of the journal entries written, which a withdrawal's entry shares. */
  day: string;
  events: readonly [OwnEvent, OwnEvent];
}>;

// The views of a profile (SEN-21).
const VIEWS = ['all_cases', 'historical_only', 'tracked_only'] as const;
// The period that the request asks and its import covers, over both events.
const PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' } as const;

/** What an event of the instance says of itself: a date of its own, and texts that its key alone holds. */
type Content = Readonly<{
  referenceDateOn: IsoDate;
  description: (key: InstanceKey) => string;
  sourceTitle: (key: InstanceKey) => string;
}>;

// Neither description names anyone, a family relationship or a cause, as the sheet of the
// type asks; neither text is part of another.
const FIRST: Content = {
  referenceDateOn: toIsoDate('2024-11-20'),
  description: (key) => `A death close to the player was made public, instance ${key}.`,
  sourceTitle: (key) => `A day of mourning, instance ${key}`,
};
const SECOND: Content = {
  referenceDateOn: toIsoDate('2025-01-15'),
  description: (key) => `The player mourns someone close, as announced, instance ${key}.`,
  sourceTitle: (key) => `News of a bereavement, instance ${key}`,
};

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Merrick Oldroyd ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * The paused player of the instance `key`, without the journal entry of the pause that the
 * factory writes: it names that player, and only the entries about their events may, so that
 * a journey that reads the journal of the day after their withdrawal finds the name nowhere.
 */
async function insertQuietPlayer(db: Database, key: InstanceKey) {
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  await db.delete(journalEntries).where(eq(journalEntries.playerId, player.id));
  return player;
}

/** What every row of an event of the instance names. */
type Owner = Readonly<{ key: InstanceKey; playerId: string; importId: number; at: EpochMs }>;

/**
 * The case of an event whose player has no statistics mapping yet, which a calculation
 * leaves awaiting its game (CL-SEN-02): public at the end of its day in Pacific time.
 */
async function insertAwaitingCase(db: Database, { playerId, at }: Owner, day: IsoDate) {
  const recordedAt = new Date(at);
  const rows = await db
    .insert(cases)
    .values({
      playerId,
      eventTypeId: BEREAVEMENT,
      origin: 'historical',
      status: 'awaiting_game',
      statusReason: 'mapping_not_established',
      referenceInstantOrigin: 'date_only',
      referenceInstantAt: new Date(endOfDayPacific(day)),
      createdAt: recordedAt,
      computedAt: recordedAt,
    })
    .returning();
  return firstRow(rows, 'the case written');
}

/**
 * Writes an event of the instance with its source, its outcome in the import, its case
 * and the journal entry that names it, a correction with technical details.
 */
async function writeEvent(db: Database, owner: Owner, content: Content): Promise<OwnEvent> {
  const { key, playerId, importId, at } = owner;
  const { referenceDateOn } = content;
  const held = await insertAwaitingCase(db, owner, referenceDateOn);
  const event = await insertHistoricalEvent(db, {
    playerId,
    originImportId: importId,
    overrides: {
      eventTypeId: BEREAVEMENT,
      sheetEventTypeId: BEREAVEMENT,
      referenceDateOn,
      description: content.description(key),
      caseId: held.id,
    },
  });
  const url = `https://news.example.com/own-bereavement-event/${key}/${referenceDateOn}`;
  const sourceTitle = content.sourceTitle(key);
  await insertEventSource(db, {
    playerEventId: event.id,
    overrides: { url, cleanedUrl: url, title: sourceTitle, addedByImportId: importId },
  });
  await db
    .insert(importEventOutcomes)
    .values({ importId, outcome: 'added', playerEventId: event.id });
  const entryId = await db.transaction(async (tx) =>
    record(tx, {
      messageKey: 'historical_event_corrected',
      occurredAt: at,
      playerEventId: event.id,
      technicalDetails: { operation: 'historical-event-correction' },
    }),
  );
  return {
    id: event.id,
    referenceDateOn,
    description: event.description,
    sourceTitle,
    entryId,
  };
}

/**
 * Writes the instance `key`: the shared validated bereavement type, the paused player
 * `Merrick Oldroyd <key>`, the request of that player imported with two historical events of
 * that type, each with its source, its case awaiting their statistics mapping and the journal
 * entry that names it, the entry of the import and their profile of the type. It loads no
 * league season, which sets `games.minBaselineGames`, a parameter that a journey reads.
 * Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnBereavementEvent> {
  const eventType = await validatedBereavementType(db);
  const player = await insertQuietPlayer(db, key);
  const types = [{ eventTypeId: BEREAVEMENT, ...PERIOD }];
  const request = await insertRequest(db, { playerId: player.id, types });
  const imported = await insertImport(db, { request, covered: types });
  const at = now();
  const owner = { key, playerId: player.id, importId: imported.id, at };
  const events = [await writeEvent(db, owner, FIRST), await writeEvent(db, owner, SECOND)] as const;
  await db.transaction(async (tx) =>
    record(tx, { messageKey: 'import_saved', occurredAt: at, importId: imported.id }),
  );
  for (const view of VIEWS) {
    await insertProfile(db, { playerId: player.id, eventTypeId: BEREAVEMENT, view });
  }
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    eventType: { id: eventType.id, name: eventType.name },
    request: { id: request.id, reference: request.reference },
    imported: { id: imported.id, sequenceNumber: imported.sequenceNumber },
    day: userDay(at, await getParam(db, 'display.timeZone')),
    events,
  };
}

/**
 * A per-caller scenario (TRV-76, DSN-26): a paused player with two imported events of the
 * validated bereavement type, which a journey withdraws one after the other without
 * touching any other journey or device, and then looks for on every screen. The player is
 * paused, so that an instance takes no place under `players.maxActive`, and their mapping
 * is still to establish, so that no statistics are needed.
 */
export const ownBereavementEvent: InstanceScenario<OwnBereavementEvent> = {
  exists: isWritten,
  write,
};
