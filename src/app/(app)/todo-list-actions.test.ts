import { asc, eq, inArray } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  createTestDatabase,
  followedPlayers,
  incidents,
  journalEntries,
  playerIndicators,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { todoList } from '@/lib/todo';

import { declinePause, hideIncident } from './todo-list-actions';

import type { Database, getDb } from '@/lib/db';
import type { PauseSuggestionTodoItem, TodoList } from '@/lib/todo';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

// Home on Tuesday 24 November 2026 at 08:00 Paris time; the incidents opened before.
const AT = toEpochMs(Date.UTC(2026, 10, 24, 7));
const HOUR = 3_600_000;
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const SEASON = '2025-26';
const FIRST_GAME = '2025-26:r01:h1';
// The team games missed that make a prolonged absence by default (JOU-22).
const GAMES_MISSED = 10;
const P01 = leaguePlayerId('p01');
const UNKNOWN_PLAYER = 'c0ffee00-0000-4000-8000-0000000000ff';
const NOT_HIDDEN = 'The app cannot hide this incident right now: try again in a few minutes.';
const NOT_RECORDED = 'The app cannot record your answer right now: try again in a few minutes.';
const NO_LONGER_APPLIES =
  'This player was paused or withdrawn meanwhile, so the suggestion no longer applies: reload Home to see what is left to do.';
const PLAYER_GONE = 'This player no longer exists: reload Home to see what is left to do.';
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
const IDLE = { status: 'idle' } as const;
// The message keys of what the two actions journal.
const ACTION_KEYS = ['incident_hidden', 'pause_suggestion_declined'];
const failed = (message: string) => ({ status: 'failed', message, fieldErrors: {} });

/** A database of the test's own, which the actions reach through `getDb()`, an open session and the clock at `AT`. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  vi.mocked(refresh).mockClear();
  // No indicative minimum: the players section holds only what a test writes.
  await setOwnerParam(database.db, 'players.indicativeMin', 0);
  return database.db;
}

/** Opens an incident `hoursAgo` hours before `AT`. */
async function openIncident(db: Database, causeKey: string, hoursAgo: number): Promise<number> {
  const [row] = await db
    .insert(incidents)
    .values({ kind: 'backup_failed', causeKey, openedAt: new Date(AT - hoursAgo * HOUR) })
    .returning({ id: incidents.id });
  return row?.id ?? 0;
}

/** The incidents section of the list: the ids of its items and its hidden count. */
function incidentsOf(list: TodoList) {
  const section = list.sections.find((shown) => shown.section === 'incidents');
  return {
    ids: section?.items.map((item) => ('id' in item.ref ? item.ref.id : null)) ?? [],
    hiddenCount: section?.hiddenCount ?? 0,
  };
}

/**
 * The entries that the actions of the to-do list journaled, by message key, oldest first; the
 * setup's own entries, such as the change of a parameter, left out.
 */
async function journalKeys(db: Database): Promise<readonly string[]> {
  const rows = await db
    .select({ key: journalEntries.messageKey })
    .from(journalEntries)
    .where(inArray(journalEntries.messageKey, ACTION_KEYS))
    .orderBy(asc(journalEntries.id));
  return rows.map((row) => row.key);
}

/** The first invented player, active, absent for ten team games: the list suggests pausing him. */
async function absentPlayer(db: Database): Promise<PauseSuggestionTodoItem> {
  const gameIds = await insertLeagueSeason(db, SEASON);
  await insertPlayer(db, { source: 'p01' });
  await db.insert(playerIndicators).values({
    playerId: P01,
    indicatorSeason: SEASON,
    gamesPlayedThisSeason: 0,
    consecutiveTeamGamesMissed: GAMES_MISSED,
    lastGamePlayedId: gameIds.get(FIRST_GAME),
    computedAt: new Date(AT),
  });
  const list = await todoList(db);
  const suggestion = list.sections
    .flatMap((section) => section.items)
    .find((item): item is PauseSuggestionTodoItem => 'rowVersion' in item);
  if (suggestion === undefined) {
    throw new Error('The list suggests no pause.');
  }
  return suggestion;
}

/** The items of the list that name `playerId` by a player reference: their kind, and the type a supplement proposes. */
async function playerItems(db: Database, playerId: string) {
  const list = await todoList(db);
  return list.sections
    .flatMap((section) => section.items)
    .filter((item) => item.ref.kind === 'player' && item.ref.id === playerId)
    .map((item) => ({
      kind: item.ref.kind,
      proposal: 'proposal' in item ? item.proposal : null,
      eventType: 'eventType' in item ? item.eventType.name : null,
    }));
}

/** What a press left behind: the message keys of the journal, oldest first, and the refreshes of the screen. */
async function effects(db: Database) {
  return { journal: await journalKeys(db), refreshes: vi.mocked(refresh).mock.calls.length };
}

/** The stored row of the first invented player. */
async function storedPlayer(db: Database) {
  const [row] = await db
    .select({
      status: followedPlayers.status,
      rowVersion: followedPlayers.rowVersion,
      declinedAt: followedPlayers.pauseSuggestionDeclinedAt,
    })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, P01));
  return row;
}

describe('the actions of the to-do list', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  describe('"Hide" on an incident', () => {
    it('[IHM-20] [CL-IHM-20] [CL-TRV-11] hides the incident: it leaves the list and the count, stays open, is journaled, and counts among the hidden ones', async () => {
      const db = await servedDatabase();
      const older = await openIncident(db, 'storage', 5);
      const newer = await openIncident(db, 'network', 2);
      const before = await todoList(db);

      await expect(hideIncident(older)).resolves.toStrictEqual(IDLE);

      const after = await todoList(db);
      const [row] = await db
        .select({ status: incidents.status, hiddenAt: incidents.hiddenAt })
        .from(incidents)
        .where(eq(incidents.id, older));
      expect({
        before: incidentsOf(before),
        after: incidentsOf(after),
        countLost: before.count - after.count,
        row,
      }).toStrictEqual({
        before: { ids: [older, newer], hiddenCount: 0 },
        after: { ids: [newer], hiddenCount: 1 },
        countLost: 1,
        row: { status: 'open', hiddenAt: new Date(AT) },
      });
      expect(await effects(db)).toStrictEqual({ journal: ['incident_hidden'], refreshes: 1 });
      expect(requireSession).toHaveBeenCalledExactlyOnceWith('/');
    });

    it('[IHM-20] [CL-IHM-20] journals the hiding once, however many times the owner presses', async () => {
      const db = await servedDatabase();
      const incident = await openIncident(db, 'storage', 5);

      await hideIncident(incident);
      await hideIncident(incident);

      expect(await effects(db)).toStrictEqual({ journal: ['incident_hidden'], refreshes: 2 });
    });

    it('[IHM-20] [CL-IHM-20] shows an incident opened again after the hidden one closed', async () => {
      const db = await servedDatabase();
      const hidden = await openIncident(db, 'storage', 5);
      await hideIncident(hidden);
      await db
        .update(incidents)
        .set({ status: 'closed', closedAt: new Date(AT) })
        .where(eq(incidents.id, hidden));

      const reopened = await openIncident(db, 'storage', 0);

      expect(incidentsOf(await todoList(db))).toStrictEqual({ ids: [reopened], hiddenCount: 0 });
    });

    it('[IHM-20] [CL-IHM-20] refreshes the list without an error when the incident closed meanwhile', async () => {
      const db = await servedDatabase();
      const closed = await openIncident(db, 'storage', 5);
      await db
        .update(incidents)
        .set({ status: 'closed', closedAt: new Date(AT) })
        .where(eq(incidents.id, closed));

      await expect(hideIncident(closed)).resolves.toStrictEqual(IDLE);

      const [row] = await db
        .select({ hiddenAt: incidents.hiddenAt })
        .from(incidents)
        .where(eq(incidents.id, closed));
      expect({ ...(await effects(db)), hiddenAt: row?.hiddenAt }).toStrictEqual({
        journal: [],
        refreshes: 1,
        hiddenAt: null,
      });
    });

    it.each([
      ['zero', 0],
      ['a fraction', 1.5],
      ['an identifier just beyond the column', 2_147_483_648],
    ])(
      '[IHM-20] [CL-IHM-20] refreshes the list without an error for an incident of %s, which no incident has',
      async (_name, incidentId) => {
        const db = await servedDatabase();
        await openIncident(db, 'storage', 5);

        await expect(hideIncident(incidentId)).resolves.toStrictEqual(IDLE);

        expect(await effects(db)).toStrictEqual({ journal: [], refreshes: 1 });
      },
    );

    it('[IHM-20] says the incident was not hidden when the session cannot be checked or the database fails', async () => {
      const db = await servedDatabase();
      const incident = await openIncident(db, 'storage', 5);
      vi.mocked(requireSession).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      await expect(hideIncident(incident)).resolves.toStrictEqual(failed(NOT_HIDDEN));

      harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      await expect(hideIncident(incident)).resolves.toStrictEqual(failed(NOT_HIDDEN));
      expect(await effects(db)).toStrictEqual({ journal: [], refreshes: 0 });
    });

    it('[IHM-20] sends a device without an open session to the login page, and hides nothing', async () => {
      const db = await servedDatabase();
      const incident = await openIncident(db, 'storage', 5);
      const logIn = '/log-in?next=%2F';
      const redirected: unknown = expect.stringContaining(`;${logIn};`);
      vi.mocked(requireSession).mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: logIn, ended: null },
      });

      await expect(hideIncident(incident)).rejects.toMatchObject({ digest: redirected });

      expect(incidentsOf(await todoList(db))).toStrictEqual({ ids: [incident], hiddenCount: 0 });
      expect(refresh).not.toHaveBeenCalled();
    });
  });

  describe('"Not now" on a pause suggestion', () => {
    it('[JOU-22] [IHM-20] records the decline now under the version Home showed: the item leaves the list and the count, and the journal says so', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);
      const before = await todoList(db);

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual(
        IDLE,
      );

      const after = await todoList(db);
      expect(await storedPlayer(db)).toStrictEqual({
        status: 'active',
        rowVersion: suggestion.rowVersion + 1,
        declinedAt: new Date(AT),
      });
      expect(after.sections.flatMap((section) => section.items)).not.toContainEqual(suggestion);
      expect(after.count).toBe(before.count - 1);
      expect(await effects(db)).toStrictEqual({
        journal: ['pause_suggestion_declined'],
        refreshes: 1,
      });
    });

    it('[JOU-22] [CL-IHM-18] refuses a stale version and shows the player as he now stands, changing nothing', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);
      await db
        .update(followedPlayers)
        .set({ displayName: 'Ansel Vargas', rowVersion: suggestion.rowVersion + 1 })
        .where(eq(followedPlayers.id, P01));

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual({
        status: 'changed_elsewhere',
        message: CHANGED_ELSEWHERE,
        current: {
          version: suggestion.rowVersion + 1,
          suggestion: 'Suggest pausing Ansel Vargas',
          status: 'Active',
          isSuggested: true,
        },
      });

      expect(await storedPlayer(db)).toMatchObject({ declinedAt: null });
      expect(await effects(db)).toStrictEqual({ journal: [], refreshes: 0 });
    });

    it('[JOU-22] [CL-IHM-18] after the same answer given on another device, says the pause is no longer suggested, and records no second decline', async () => {
      const db = await servedDatabase();
      // The same player also has a proposed supplement, whose item names him by the same kind
      // of reference: a type validated after his import.
      await profiledPlayer(db);
      await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
      const suggestion = await absentPlayer(db);
      // A second player whose pause is still suggested, which says nothing of the first.
      const other = await insertPlayer(db, { source: 'p02' });
      await db.insert(playerIndicators).values({
        playerId: other.id,
        indicatorSeason: SEASON,
        gamesPlayedThisSeason: 0,
        consecutiveTeamGamesMissed: GAMES_MISSED,
        lastGamePlayedId: null,
        computedAt: new Date(AT),
      });
      await declinePause(suggestion.ref.id, suggestion.rowVersion);

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual({
        status: 'changed_elsewhere',
        message: CHANGED_ELSEWHERE,
        current: {
          version: suggestion.rowVersion + 1,
          suggestion: 'Pausing Ansel Varga is no longer suggested',
          status: 'Active',
          isSuggested: false,
        },
      });

      expect(await storedPlayer(db)).toStrictEqual({
        status: 'active',
        rowVersion: suggestion.rowVersion + 1,
        declinedAt: new Date(AT),
      });
      expect(await effects(db)).toStrictEqual({
        journal: ['pause_suggestion_declined'],
        refreshes: 1,
      });
      expect(await playerItems(db, P01)).toStrictEqual([
        { kind: 'player', proposal: 'type', eventType: 'Public feud' },
      ]);
    });

    it('[JOU-22] [CL-IHM-18] refuses a player paused meanwhile before his version, saying the suggestion no longer applies', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);
      await db
        .update(followedPlayers)
        .set({ status: 'paused', rowVersion: suggestion.rowVersion + 1 })
        .where(eq(followedPlayers.id, P01));

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual(
        failed(NO_LONGER_APPLIES),
      );

      expect(await storedPlayer(db)).toMatchObject({ status: 'paused', declinedAt: null });
    });

    it('[JOU-22] [CL-IHM-18] refuses a player gone, and an identifier or a version that no player can have, and records nothing', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);

      await expect(declinePause(UNKNOWN_PLAYER, suggestion.rowVersion)).resolves.toStrictEqual(
        failed(PLAYER_GONE),
      );
      await expect(declinePause('p01', suggestion.rowVersion)).resolves.toStrictEqual(
        failed(PLAYER_GONE),
      );
      await expect(declinePause(suggestion.ref.id, -1)).resolves.toStrictEqual(failed(PLAYER_GONE));
      await expect(declinePause(suggestion.ref.id, 1.5)).resolves.toStrictEqual(
        failed(PLAYER_GONE),
      );

      expect(await storedPlayer(db)).toMatchObject({ declinedAt: null });
    });

    it('[JOU-22] says the answer was not recorded when the session cannot be checked or the database fails', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);
      vi.mocked(requireSession).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual(
        failed(NOT_RECORDED),
      );

      harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).resolves.toStrictEqual(
        failed(NOT_RECORDED),
      );
      expect(await storedPlayer(db)).toMatchObject({ declinedAt: null });
    });

    it('[JOU-22] sends a device without an open session to the login page, and records nothing', async () => {
      const db = await servedDatabase();
      const suggestion = await absentPlayer(db);
      const logIn = '/log-in?next=%2F';
      const redirected: unknown = expect.stringContaining(`;${logIn};`);
      vi.mocked(requireSession).mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: logIn, ended: null },
      });

      await expect(declinePause(suggestion.ref.id, suggestion.rowVersion)).rejects.toMatchObject({
        digest: redirected,
      });

      expect(await storedPlayer(db)).toMatchObject({ declinedAt: null });
    });
  });
});
