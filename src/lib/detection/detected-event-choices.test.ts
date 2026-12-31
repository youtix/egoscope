import { eq } from 'drizzle-orm';
import { assert, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, eventTypes, followedPlayers } from '@/lib/db';
import { createCalendarDerived } from '@/lib/events';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';

import { detectedEventChoices } from './detected-event-choices';

import type { Database } from '@/lib/db';
import type { NewEventRow } from '@/lib/events';
import type { LeaguePlayer } from '@/lib/testing';

const DISMISSED = { detectedStatus: 'dismissed', dismissalReason: 'not_an_event' } as const;
// A type that the invented research added, withdrawn since.
const WITHDRAWN = {
  status: 'withdrawn',
  withdrawalReasonKind: 'entered',
  withdrawalReason: 'Covered by another type.',
} as const;

/** A database of the test's own, closed when the test ends. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** A detected media storm of the invented player `source`; `overrides` replaces any column. */
async function detected(
  db: Database,
  source: LeaguePlayer,
  overrides: Partial<NewEventRow> = {},
): Promise<void> {
  const eventTypeId = overrides.eventTypeId ?? MEDIA_STORM;
  await insertDetectedEvent(db, {
    playerId: leaguePlayerId(source),
    overrides: { sheetEventTypeId: eventTypeId, ...overrides },
  });
}

/** The invented player `source`, followed with the columns of `overrides`. */
async function follow(
  db: Database,
  source: LeaguePlayer,
  overrides: NonNullable<NonNullable<Parameters<typeof insertPlayer>[1]>['overrides']>,
): Promise<void> {
  await insertPlayer(db, { source, overrides });
}

/**
 * Six players and four types, written and identified in another order than their names'.
 * One event is dismissed, one player paused, one withdrawn and one type withdrawn, each
 * the only reason for a choice; two players share a name, the higher identifier written
 * first.
 */
async function seedChoices(db: Database): Promise<void> {
  await follow(db, 'p01', { displayName: 'Fenn Abery' });
  await follow(db, 'p03', { displayName: 'Corin Hale' });
  await follow(db, 'p02', { displayName: 'Corin Hale' });
  await follow(db, 'p04', { displayName: 'Émile Tavish' });
  await follow(db, 'p05', { displayName: 'Bram Ostler', status: 'paused' });
  await follow(db, 'p06', { displayName: 'amos Pell', status: 'withdrawn' });
  await insertEventType(db, { id: 'a-feud', name: 'Feud' });
  await insertEventType(db, { id: 'b-benching', name: 'Benching' });
  await insertEventType(db, { id: 'c-eviction', name: 'Éviction rumor', ...WITHDRAWN });
  await insertEventType(db, { id: 'd-snub', name: 'all-star snub' });
  await detected(db, 'p01', { eventTypeId: 'a-feud' });
  await detected(db, 'p01', { eventTypeId: 'a-feud' });
  await detected(db, 'p01', { eventTypeId: 'c-eviction' });
  await detected(db, 'p03', { eventTypeId: 'b-benching' });
  await detected(db, 'p02', { eventTypeId: 'b-benching' });
  await detected(db, 'p04', { eventTypeId: 'd-snub', ...DISMISSED, dismissedAt: new Date(0) });
  await detected(db, 'p05', { eventTypeId: 'b-benching' });
  await detected(db, 'p06', { eventTypeId: 'b-benching' });
}

const choiceOf = (source: LeaguePlayer, name: string) => ({ id: leaguePlayerId(source), name });

describe('detectedEventChoices', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-32] [IHM-18] gives each player and each type of a detected event once, whatever its status, by name as a person reads them', async () => {
    const db = await openDatabase();
    await seedChoices(db);

    expect(await detectedEventChoices(db)).toStrictEqual({
      players: [
        choiceOf('p06', 'amos Pell'),
        choiceOf('p05', 'Bram Ostler'),
        choiceOf('p02', 'Corin Hale'),
        choiceOf('p03', 'Corin Hale'),
        choiceOf('p04', 'Émile Tavish'),
        choiceOf('p01', 'Fenn Abery'),
      ],
      types: [
        { id: 'd-snub', name: 'all-star snub' },
        { id: 'b-benching', name: 'Benching' },
        { id: 'c-eviction', name: 'Éviction rumor' },
        { id: 'a-feud', name: 'Feud' },
      ],
    });
  });

  it('[IHM-32] gives a renamed player and a renamed type once, under their new names', async () => {
    const db = await openDatabase();
    await follow(db, 'p01', { displayName: 'Fenn Abery' });
    await insertEventType(db);
    await detected(db, 'p01');
    await detected(db, 'p01');

    await db
      .update(followedPlayers)
      .set({ displayName: 'Fenn Abery-Lowe' })
      .where(eq(followedPlayers.id, leaguePlayerId('p01')));
    await db.update(eventTypes).set({ name: 'Press frenzy' }).where(eq(eventTypes.id, MEDIA_STORM));

    expect(await detectedEventChoices(db)).toStrictEqual({
      players: [choiceOf('p01', 'Fenn Abery-Lowe')],
      types: [{ id: MEDIA_STORM, name: 'Press frenzy' }],
    });
  });

  it('[IHM-32] [CL-IHM-21] offers no player and no type that has only historical or calendar-derived events', async () => {
    const db = await openDatabase();
    await follow(db, 'p01', { displayName: 'Fenn Abery' });
    await follow(db, 'p02', { displayName: 'Gil Marsh' });
    await follow(db, 'p03', { displayName: 'Hollis Vane' });
    await insertEventType(db);
    await insertEventType(db, { id: 'a-feud', name: 'Feud' });
    await insertCalendarType(db);
    await detected(db, 'p01');
    const request = await insertRequest(db, { playerId: leaguePlayerId('p02') });
    const imported = await insertImport(db, { request });
    await insertHistoricalEvent(db, {
      playerId: leaguePlayerId('p02'),
      originImportId: imported.id,
      overrides: { eventTypeId: 'a-feud', sheetEventTypeId: 'a-feud' },
    });
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId] = games.values();
    assert(gameId !== undefined);
    const derived = await db.transaction(async (tx) =>
      createCalendarDerived(tx, {
        playerId: leaguePlayerId('p03'),
        eventTypeId: BIRTHDAY,
        sheetVersionNumber: 1,
        derivedGameId: gameId,
        description: { template: 'birthday', player: 'Hollis Vane' },
      }),
    );
    expect(derived.ok).toBe(true);

    expect(await detectedEventChoices(db)).toStrictEqual({
      players: [choiceOf('p01', 'Fenn Abery')],
      types: [{ id: MEDIA_STORM, name: 'Media storm' }],
    });
  });

  it('[IHM-32] gives two empty lists on an empty database', async () => {
    const db = await openDatabase();

    expect(await detectedEventChoices(db)).toStrictEqual({ players: [], types: [] });
  });
});
