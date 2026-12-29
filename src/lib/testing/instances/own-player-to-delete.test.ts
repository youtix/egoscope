import { and, asc, eq, ne, or } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  backtestCoveragePeriods,
  backtestRequests,
  backtestRequestTypes,
  boxScores,
  cases,
  createTestDatabase,
  drafts,
  events,
  eventTypes,
  followedPlayers,
  games,
  imports,
  playerTeamChanges,
  statsSourceMappings,
  teams,
  teamSourceRefs,
} from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { withdrawnEventCount } from '@/lib/events';
import { withdraw } from '@/lib/players';
import { err } from '@/lib/result';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { withdrawEvent } from '@/lib/withdrawal';

import { insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { firstRow } from '../rows';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownPlayerToDelete } from './own-player-to-delete';

import type { JsonValue } from '../instance-scenario';
import type { OwnPlayerToDelete } from './own-player-to-delete';
import type { Database } from '@/lib/db';

// The server's copy of a draft is written by the drafts module, whose refusal no value of
// the database can cause: the one test of that refusal gives it.
vi.mock(import('@/lib/drafts'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, saveDraft: vi.fn(original.saveDraft) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// The research type of the instance of key A: his own, never the media storm, whose trend
// every shared scenario computes from every player's cases.
const A_TYPE = 'own-type-188785e9f1';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
// How many of his games the first invented player's lines of 2024-25 hold; one more game of
// his team, whose box score the source never published, has a line marked unavailable.
const SEASON_GAMES = 10;

/** Every row of the instance that `written` answers, read as the database holds it. */
async function rowsOf(db: Database, written: OwnPlayerToDelete) {
  const playerId = written.player.id;
  return {
    player: await db.select().from(followedPlayers).where(eq(followedPlayers.id, playerId)),
    events: await db
      .select()
      .from(events)
      .where(eq(events.playerId, playerId))
      .orderBy(asc(events.id)),
    cases: await db.select().from(cases).where(eq(cases.playerId, playerId)).orderBy(asc(cases.id)),
    requests: await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.playerId, playerId))
      .orderBy(asc(backtestRequests.id)),
    imports: await db.select().from(imports).where(eq(imports.playerId, playerId)),
    boxScores: await db.select().from(boxScores).where(eq(boxScores.playerId, playerId)),
  };
}

/**
 * Writes the games of 2026-27 and gives another pair of teams the first game of 26 October
 * 2026, the day of his birthday, so that the game of his team (the source's team 1) is the
 * second one of that day. Gives the identifier of his team's game.
 */
async function putAnotherGameFirst(db: Database): Promise<number> {
  await insertLeagueSeason(db, '2026-27');
  const ref = firstRow(
    await db
      .select({ teamId: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1')),
    'his team',
  );
  const playsIn = or(eq(games.homeTeamId, ref.teamId), eq(games.awayTeamId, ref.teamId));
  const onHisBirthday = and(eq(games.gameDayOn, '2026-10-26'), playsIn);
  const { id: firstId, ...hisGame } = firstRow(
    await db.select().from(games).where(onHisBirthday),
    'his game of his birthday',
  );
  const [home, away] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(ne(teams.id, ref.teamId))
    .orderBy(asc(teams.id));
  await db
    .update(games)
    .set({ homeTeamId: home?.id ?? null, awayTeamId: away?.id ?? null })
    .where(eq(games.id, firstId));
  const second = firstRow(
    await db
      .insert(games)
      .values({ ...hisGame, sourceGameRef: 'his-game-after-the-first' })
      .returning({ id: games.id }),
    'his game written after',
  );
  return second.id;
}

describe('ownPlayerToDelete', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnPlayerToDelete>().toExtend<JsonValue>();
    expectTypeOf(ownPlayerToDelete.write).returns.resolves.toEqualTypeOf<OwnPlayerToDelete>();
  });

  it('writes a paused player named with the key and rows of every kind: a request imported with its valid case and its historical event, a birthday event derived from the calendar with its tracked case, and a request to do with its import draft', async () => {
    const written = await ownPlayerToDelete.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Corwin Tallis 188785e9f1', status: 'paused' },
      request: { id: AN_ID, reference: 'REQ-2026-0001' },
      imported: { id: AN_ID, sequenceNumber: 1 },
      requestToDo: { id: AN_ID, reference: 'REQ-2026-0002' },
      historicalEvent: {
        id: AN_ID,
        description: 'Every outlet covered the player on the same day, instance 188785e9f1.',
      },
      calendarEvent: { id: AN_ID, description: 'The player plays on his birthday.' },
      validCase: { id: AN_ID },
      trackedCase: { id: AN_ID },
    });
    const rows = await rowsOf(db, written);
    expect(rows).toMatchObject({
      player: [{ displayName: 'Corwin Tallis 188785e9f1', status: 'paused' }],
      events: [
        {
          id: written.historicalEvent.id,
          origin: 'historical',
          eventTypeId: A_TYPE,
          sheetEventTypeId: A_TYPE,
          originImportId: written.imported.id,
          caseId: written.validCase.id,
        },
        {
          id: written.calendarEvent.id,
          origin: 'calendar',
          eventTypeId: 'birthday',
          caseId: written.trackedCase.id,
        },
      ],
      cases: [
        {
          id: written.validCase.id,
          origin: 'historical',
          status: 'measured',
          eventTypeId: A_TYPE,
        },
        {
          id: written.trackedCase.id,
          origin: 'tracked',
          status: 'not_measurable',
          statusReason: 'derived_game_missed',
          eventTypeId: 'birthday',
        },
      ],
      requests: [
        { id: written.request.id, kind: 'initial', status: 'imported' },
        { id: written.requestToDo.id, kind: 'supplement', status: 'to_do' },
      ],
      imports: [{ id: written.imported.id, backtestRequestId: written.request.id }],
    });
    const unavailable = rows.boxScores.filter(({ status }) => status === 'unavailable');
    expect([rows.boxScores.length, unavailable.length]).toStrictEqual([SEASON_GAMES + 1, 1]);
    expect(rows.events[1]?.derivedGameId).toBe(rows.cases[1]?.measuredGameId);
    await expect(db.select().from(drafts)).resolves.toMatchObject([
      {
        kind: 'research_result',
        backtestRequestId: written.requestToDo.id,
        text: 'A research result pasted but not imported yet.',
        originDevice: 'device-of-the-instance',
      },
    ]);
  });

  it("keeps every row of his research off the media storm, whose trend counts every player's cases: his type is a validated one of his own, and his requests, his import and his valid case name it", async () => {
    const written = await ownPlayerToDelete.write(db, A);

    await expect(
      db.select({ id: eventTypes.id, status: eventTypes.status }).from(eventTypes),
    ).resolves.toStrictEqual(
      expect.arrayContaining([
        { id: A_TYPE, status: 'validated' },
        { id: 'birthday', status: 'validated' },
      ]),
    );
    await expect(
      db.select({ id: eventTypes.id }).from(eventTypes).where(eq(eventTypes.id, 'media-storm')),
    ).resolves.toStrictEqual([]);
    const requested = await db
      .select({
        requestId: backtestRequestTypes.backtestRequestId,
        type: backtestRequestTypes.eventTypeId,
      })
      .from(backtestRequestTypes)
      .orderBy(asc(backtestRequestTypes.backtestRequestId));
    expect(requested).toStrictEqual([
      { requestId: written.request.id, type: A_TYPE },
      { requestId: written.requestToDo.id, type: A_TYPE },
    ]);
    await expect(
      db
        .select({ type: backtestCoveragePeriods.eventTypeId })
        .from(backtestCoveragePeriods)
        .where(eq(backtestCoveragePeriods.playerId, written.player.id)),
    ).resolves.toStrictEqual([{ type: A_TYPE }]);
    const typed = await db
      .select({ type: cases.eventTypeId })
      .from(cases)
      .where(and(eq(cases.playerId, written.player.id), eq(cases.origin, 'historical')));
    expect(typed).toStrictEqual([{ type: A_TYPE }]);
  });

  it('gives each key a type of its own, so that two instances share no type', async () => {
    await ownPlayerToDelete.write(db, A);
    await ownPlayerToDelete.write(db, B);

    const rows = await db.select({ id: eventTypes.id }).from(eventTypes);
    expect(rows.map(({ id }) => id)).toStrictEqual(
      expect.arrayContaining([A_TYPE, 'own-type-d97933a0b4']),
    );
  });

  it('[JOU-10] [SEN-02] gives him the mapping, the birthday and the team that his statistics and his birthday event presuppose: every line of his and his birthday game agree with them', async () => {
    const written = await ownPlayerToDelete.write(db, A);

    const [player] = await db
      .select()
      .from(followedPlayers)
      .where(eq(followedPlayers.id, written.player.id));
    const [mapping] = await db
      .select()
      .from(statsSourceMappings)
      .where(eq(statsSourceMappings.playerId, written.player.id));
    const team: unknown = mapping?.playerFileTeamId;
    expect(team).toStrictEqual(expect.any(Number));
    expect({ player, mapping }).toMatchObject({
      player: { birthdayMonth: 10, birthdayDay: 26, birthdayOrigin: 'stats_source' },
      mapping: {
        status: 'established',
        sourcePlayerRef: 'own-player-188785e9f1',
        establishedAt: new Date(AT),
        playerFileReadAt: new Date(AT),
      },
    });
    const history = await db
      .select()
      .from(playerTeamChanges)
      .where(eq(playerTeamChanges.playerId, written.player.id));
    expect({ currentTeamId: player?.currentTeamId, history }).toStrictEqual({
      currentTeamId: team,
      history: [
        {
          id: AN_ID,
          playerId: written.player.id,
          changedAt: player?.addedAt,
          previousTeamId: null,
          newTeamId: team,
          origin: 'entered',
          gameId: null,
        },
      ],
    });
    const lines = await db
      .select()
      .from(boxScores)
      .where(and(eq(boxScores.playerId, written.player.id), eq(boxScores.status, 'complete')));
    const [birthdayGame] = await db
      .select()
      .from(games)
      .innerJoin(events, eq(events.derivedGameId, games.id))
      .where(eq(events.id, written.calendarEvent.id));
    expect({
      lines: lines.length,
      lineRefs: [...new Set(lines.map(({ sourcePlayerRef }) => sourcePlayerRef))],
      lineTeams: [...new Set(lines.map(({ teamId }) => teamId))],
      gameDay: birthdayGame?.games.gameDayOn,
      eventDay: birthdayGame?.events.referenceDateOn,
      playsHisBirthdayGame: [
        birthdayGame?.games.homeTeamId,
        birthdayGame?.games.awayTeamId,
      ].includes(mapping?.playerFileTeamId ?? undefined),
    }).toStrictEqual({
      lines: SEASON_GAMES,
      lineRefs: ['own-player-188785e9f1'],
      lineTeams: [team],
      gameDay: '2026-10-26',
      eventDay: '2026-10-26',
      playsHisBirthdayGame: true,
    });
  });

  it('[SEN-02] measures the game that his team plays on his birthday, not the first game of that day', async () => {
    const hisGameId = await putAnotherGameFirst(db);

    const written = await ownPlayerToDelete.write(db, A);

    const rows = await rowsOf(db, written);
    expect({
      eventGame: rows.events[1]?.derivedGameId,
      caseGame: rows.cases[1]?.measuredGameId,
    }).toStrictEqual({ eventGame: hisGameId, caseGame: hisGameId });
  });

  it('[JOU-10] gives each key its own source reference, so that two instances never map to one source player', async () => {
    await ownPlayerToDelete.write(db, A);
    await ownPlayerToDelete.write(db, B);

    await expect(
      db
        .select({ ref: statsSourceMappings.sourcePlayerRef })
        .from(statsSourceMappings)
        .orderBy(asc(statsSourceMappings.id)),
    ).resolves.toStrictEqual([{ ref: 'own-player-188785e9f1' }, { ref: 'own-player-d97933a0b4' }]);
  });

  it('throws, naming the refusal, when the server refuses the draft of his request, and writes nothing that lasts', async () => {
    vi.mocked(saveDraft).mockResolvedValueOnce(err({ kind: 'target_gone' }));

    await expect(db.transaction(async (tx) => ownPlayerToDelete.write(tx, A))).rejects.toThrow(
      'The draft of his request was refused: {"kind":"target_gone"}',
    );

    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
    await expect(db.select().from(drafts)).resolves.toStrictEqual([]);
  });

  it('[CL-DSN-22] still writes the import draft of an instance on a server that has withdrawn an event', async () => {
    const mine = await ownPlayerToDelete.write(db, A);
    await expect(withdrawEvent(db, mine.historicalEvent.id)).resolves.toMatchObject({ ok: true });
    await expect(withdrawnEventCount(db)).resolves.toBe(1);

    const theirs = await ownPlayerToDelete.write(db, B);

    await expect(
      db.select({ requestId: drafts.backtestRequestId }).from(drafts),
    ).resolves.toStrictEqual([{ requestId: theirs.requestToDo.id }]);
  });

  it('[JOU-15] gives a player whom the withdrawal accepts, and who is no active one', async () => {
    const written = await ownPlayerToDelete.write(db, A);
    const [before] = await db
      .select({ version: followedPlayers.rowVersion })
      .from(followedPlayers)
      .where(eq(followedPlayers.id, written.player.id));

    await expect(
      db.transaction(async (tx) =>
        withdraw(tx, written.player.id, { expectedVersion: before?.version ?? 0 }),
      ),
    ).resolves.toStrictEqual({ ok: true, value: undefined });

    await expect(
      db.select({ status: followedPlayers.status }).from(followedPlayers),
    ).resolves.toStrictEqual([{ status: 'withdrawn' }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownPlayerToDelete.exists(db, A)).resolves.toBe(false);

    await ownPlayerToDelete.write(db, A);

    await expect(ownPlayerToDelete.exists(db, A)).resolves.toBe(true);
    await expect(ownPlayerToDelete.exists(db, B)).resolves.toBe(false);
  });

  it('gives each key its own player and rows, and leaves the rows of the first as they were', async () => {
    const mine = await ownPlayerToDelete.write(db, A);
    const before = await rowsOf(db, mine);

    const theirs = await ownPlayerToDelete.write(db, B);

    expect(theirs.player.id).not.toBe(mine.player.id);
    expect(theirs.historicalEvent.description).toBe(
      'Every outlet covered the player on the same day, instance d97933a0b4.',
    );
    await expect(rowsOf(db, mine)).resolves.toStrictEqual(before);
    await expect(db.$count(drafts)).resolves.toBe(2);
    await expect(db.$count(cases)).resolves.toBe(4);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));
    await expect(active()).resolves.toHaveLength(1);

    await ownPlayerToDelete.write(db, A);
    await ownPlayerToDelete.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
