import assert from 'node:assert/strict';

import { asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  calendarDerivationRequests,
  cases,
  createTestDatabase,
  events,
  eventSources,
  eventTypes,
  followedPlayers,
  games,
  journalEntries,
  parameterOverrides,
  recalculationJobs,
  tallyExits,
  typeSheetVersions,
} from '@/lib/db';
import { createCalendarDerived, withdrawnEventCount } from '@/lib/events';
import { err, ok } from '@/lib/result';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertEventType,
  insertWithdrawalFingerprint,
  ledgerEntryCounts,
  readInStorageOrder,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { processDerivations } from './derive';
import { unblocked, writePlayer } from './derive-apply';

import type { Creation, Drop } from './derive-plan';
import type { CalendarDerivationRequestRow, DerivationReactions } from './types';
import type { Database } from '@/lib/db';
import type { BirthdayGame } from '@/lib/testing';

// 9 November 2026, noon UTC, after his birthday game of 26 October.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const BIRTHDAY_GAME_DAY = toIsoDate('2026-10-26');
const FORMER_TEAM = 'former-team';
const SECOND_VERSION = 2;
// A description cap that his birthday text fits under and his former-team text does not.
const SHORTEST_CAP = 80;
// The deadline of a run of the derivation, after its pinned instant.
const RUN_DEADLINE = toEpochMs(NOW + 60_000);

/** Reactions that do nothing. */
const none = () => vi.fn<DerivationReactions<string>>().mockResolvedValue(ok(undefined));

describe('the writes of a calendar derivation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: BirthdayGame;
  let taskRunId: number;
  let birthdayCreation: Creation;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    world = await birthdayOnNextGameDay(db);
    await insertEventType(db, {
      id: FORMER_TEAM,
      name: 'Return to a former team',
      datingRule: 'The first game against a former team.',
      knownInAdvance: true,
      calendarDerivation: 'former_team',
    });
    const run = await insertCollectionRun(db, { overrides: { taskKey: 'calendar-derivation' } });
    taskRunId = run.id;
    birthdayCreation = {
      gameId: world.gameId,
      gameDayOn: BIRTHDAY_GAME_DAY,
      description: { template: 'birthday', player: world.player.displayName },
    };
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The drop of the world's event, which has a tracked case, its game started or not. */
  const worldDrop = (hasStarted: boolean): Drop => ({
    eventId: world.event.id,
    caseId: world.tracked.id,
    reason: 'birthday_corrected',
    hasStarted,
  });

  type Planned = Readonly<{
    creations?: readonly Creation[];
    drops?: readonly Drop[];
    restamps?: readonly number[];
  }>;

  /** His writes, for his request of `cause`, of the creations and drops of the birthday type. */
  function writesOf(cause: CalendarDerivationRequestRow['cause'], planned: Planned) {
    const type = {
      typeId: 'birthday',
      versionNumber: 1,
      creations: [],
      drops: [],
      restamps: [],
      ...planned,
    };
    return {
      playerId: world.player.id,
      cause,
      followsOwnerChange: true,
      taskRunId,
      types: [type],
    };
  }

  /** Writes, for his request of `cause`, the creations and drops of the birthday type. */
  async function write(
    cause: CalendarDerivationRequestRow['cause'],
    planned: Planned,
    reactions: DerivationReactions<string> = none(),
  ) {
    return db.transaction(async (tx) => writePlayer(tx, writesOf(cause, planned), reactions));
  }

  /** The calendar journal entries, in order. */
  async function journal() {
    return db
      .select({
        messageKey: journalEntries.messageKey,
        playerId: journalEntries.playerId,
        playerEventId: journalEntries.playerEventId,
        taskRunId: journalEntries.taskRunId,
      })
      .from(journalEntries)
      .where(
        inArray(journalEntries.messageKey, ['calendar_event_derived', 'calendar_event_dropped']),
      )
      .orderBy(asc(journalEntries.id));
  }

  /** The recalculation jobs, in the order recorded. */
  async function jobs() {
    return db
      .select({
        scope: recalculationJobs.scope,
        playerIds: recalculationJobs.playerIds,
        eventTypeIds: recalculationJobs.eventTypeIds,
        cause: recalculationJobs.cause,
      })
      .from(recalculationJobs)
      .orderBy(asc(recalculationJobs.id));
  }

  /** The calendar events of the player, in ascending id. */
  async function derived() {
    return db
      .select({ id: events.id, gameId: events.derivedGameId, version: events.sheetVersionNumber })
      .from(events)
      .where(eq(events.playerId, world.player.id))
      .orderBy(asc(events.id));
  }

  it('[CL-TAX-19] [CL-DSN-20] [CL-SEN-17] creates each event with the version in force, its context unknown and no source, journals it and requests the job of its cause', async () => {
    await db.delete(events).where(eq(events.id, world.event.id));

    await expect(
      write('statistics_update', { creations: [birthdayCreation] }),
    ).resolves.toStrictEqual(ok([]));

    const [created] = await derived();
    assert.ok(created);
    expect(created).toStrictEqual({ id: created.id, gameId: world.gameId, version: 1 });
    const stored = {
      rows: await db.select().from(events).where(eq(events.id, created.id)),
      sources: await db
        .select()
        .from(eventSources)
        .where(eq(eventSources.playerEventId, created.id)),
    };
    expect(stored).toMatchObject({
      rows: [
        {
          origin: 'calendar',
          referenceDateOn: BIRTHDAY_GAME_DAY,
          description: `${world.player.displayName} plays on his birthday.`,
          injuryReturn: 'unknown',
          gameStakes: 'unknown',
        },
      ],
      sources: [],
    });
    await expect(journal()).resolves.toStrictEqual([
      {
        messageKey: 'calendar_event_derived',
        playerId: null,
        playerEventId: created.id,
        taskRunId,
      },
    ]);
    await expect(jobs()).resolves.toStrictEqual([
      {
        scope: 'event_or_case_change',
        playerIds: [world.player.id],
        eventTypeIds: ['birthday'],
        cause: 'new_cases',
      },
    ]);
  });

  it('[CL-TAX-19] journals nothing and requests no job for an event already derived', async () => {
    await expect(
      write('statistics_update', { creations: [birthdayCreation] }),
    ).resolves.toStrictEqual(ok([]));

    await expect(derived()).resolves.toHaveLength(1);
    await expect(journal()).resolves.toStrictEqual([]);
    await expect(jobs()).resolves.toStrictEqual([]);
  });

  it.each([
    ['statistics_update', ['event_corrected_or_removed', 'new_cases']],
    ['collection_pass', ['event_corrected_or_removed', 'new_cases']],
    ['history_stored', ['event_corrected_or_removed', 'new_cases']],
    ['type_validated', ['taxonomy_changed']],
    ['type_reactivated', ['taxonomy_changed']],
    ['type_changed', ['taxonomy_changed']],
    ['birthday_changed', ['event_corrected_or_removed']],
    ['team_change_entered', ['event_corrected_or_removed']],
    ['team_history_changed', ['event_corrected_or_removed']],
    ['mapping_changed', ['stats_correction']],
  ] as const)(
    '[CL-SEN-17] requests for a %s request one job per cause, the drops’ first: %j',
    async (cause, expected) => {
      // The same game derived anew once dropped: a drop and a creation in one transaction.
      await write(cause, { creations: [birthdayCreation], drops: [worldDrop(true)] });

      const found = await jobs();
      expect(found.map((job) => job.cause)).toStrictEqual(expected);
      expect(found.map((job) => job.eventTypeIds)).toStrictEqual(expected.map(() => ['birthday']));
    },
  );

  it('[CL-SEN-25] [CL-TEL-21] drops an event after the reactions, with its case, a tally exit only when its game had started, and the journal entry', async () => {
    const reactions = none();

    await expect(
      write('birthday_changed', { drops: [worldDrop(true)] }, reactions),
    ).resolves.toStrictEqual(ok([]));

    expect(reactions.mock.calls.map(([, drop]) => drop)).toStrictEqual([
      {
        eventId: world.event.id,
        caseId: world.tracked.id,
        reason: 'birthday_corrected',
        followsOwnerChange: true,
      },
    ]);
    const left = {
      events: await derived(),
      cases: await db.select().from(cases).where(eq(cases.id, world.tracked.id)),
      exits: await db.select({ reason: tallyExits.exitReason }).from(tallyExits),
    };
    expect(left).toStrictEqual({ events: [], cases: [], exits: [{ reason: 'no_longer_derived' }] });
    await expect(journal()).resolves.toStrictEqual([
      {
        messageKey: 'calendar_event_dropped',
        playerId: world.player.id,
        playerEventId: null,
        taskRunId,
      },
    ]);
  });

  it('[CL-SEN-25] [DSN-29] drops the event of a game to come without a tally exit, a fingerprint or a withdrawal counted', async () => {
    const ledger = await ledgerEntryCounts(db);
    const counted = await withdrawnEventCount(db);

    await write('birthday_changed', { drops: [worldDrop(false)] });

    await expect(derived()).resolves.toStrictEqual([]);
    await expect(db.select().from(tallyExits)).resolves.toStrictEqual([]);
    await expect(ledgerEntryCounts(db)).resolves.toStrictEqual(ledger);
    await expect(withdrawnEventCount(db)).resolves.toBe(counted);
  });

  it('[CL-SEN-25] [CL-TEL-21] drops a player’s events in ascending id, whatever the order of the plan', async () => {
    const [other] = await db
      .select({ id: games.id })
      .from(games)
      .where(ne(games.id, world.gameId))
      .orderBy(asc(games.id))
      .limit(1);
    assert.ok(other);
    const created = await db.transaction(async (tx) =>
      createCalendarDerived(tx, {
        playerId: world.player.id,
        eventTypeId: 'birthday',
        sheetVersionNumber: 1,
        derivedGameId: other.id,
        description: birthdayCreation.description,
      }),
    );
    assert.ok(created.ok);
    const later = created.value.playerEvent.playerEventId;
    const laterDrop: Drop = { ...worldDrop(true), eventId: later, caseId: null };
    // A new version of the earlier row, which a read in storage order meets last.
    await db
      .update(events)
      .set({ caseId: sql`${events.caseId}` })
      .where(eq(events.id, world.event.id));
    const reactions = none();

    // Read without an index, the rows come in storage order, the earlier one last.
    const writes = writesOf('birthday_changed', { drops: [laterDrop, worldDrop(true)] });
    await readInStorageOrder(db, async (tx) => writePlayer(tx, writes, reactions));

    expect(reactions.mock.calls.map(([, drop]) => drop.eventId)).toStrictEqual([
      world.event.id,
      later,
    ]);
    await expect(derived()).resolves.toStrictEqual([]);
  });

  it('[CL-TEL-21] gives the reactions’ error and goes no further', async () => {
    const reactions = vi
      .fn<DerivationReactions<string>>()
      .mockResolvedValue(err('reaction_failed'));

    await expect(
      write('birthday_changed', { drops: [worldDrop(true)] }, reactions),
    ).resolves.toStrictEqual(err('reaction_failed'));
    await expect(derived()).resolves.toHaveLength(1);
    await expect(journal()).resolves.toStrictEqual([]);
  });

  // inTransaction, in derive.ts.
  it('[CL-TAX-19] throws the driver’s error, not the reactions’ failure, when the rollback of a failed player ends in another error', async () => {
    await db
      .update(followedPlayers)
      .set({ birthdayMonth: 1, birthdayDay: 1 })
      .where(eq(followedPlayers.id, world.player.id));
    await db.insert(calendarDerivationRequests).values({
      kind: 'full',
      cause: 'birthday_changed',
      playerId: world.player.id,
      followsOwnerChange: false,
      requestedAt: new Date(NOW),
    });
    const reactions = vi.fn<DerivationReactions<string>>().mockImplementation(async (tx) => {
      vi.spyOn(tx, 'rollback').mockImplementation(() => {
        throw new Error('Connection lost');
      });
      await Promise.resolve();
      return err('reaction_failed');
    });
    const ctx = { db, deadline: RUN_DEADLINE, taskRunId };

    await expect(processDerivations(ctx, reactions)).rejects.toThrow('Connection lost');

    expect(reactions).toHaveBeenCalledOnce();
    await expect(derived()).resolves.toMatchObject([{ id: world.event.id }]);
  });

  it('[CL-TAX-22] gives the kept events the version in force', async () => {
    await db.insert(typeSheetVersions).values({
      eventTypeId: 'birthday',
      versionNumber: SECOND_VERSION,
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      content: { name: "Player's birthday" },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: SECOND_VERSION })
      .where(eq(eventTypes.id, 'birthday'));

    await write('type_changed', { restamps: [world.event.id] });

    await expect(derived()).resolves.toMatchObject([
      { id: world.event.id, version: SECOND_VERSION },
    ]);
    await expect(jobs()).resolves.toStrictEqual([]);
  });

  it('[CL-DSN-06] [CL-DSN-09] lets only a fingerprint on the game’s own day block its event, one day off leaving it', async () => {
    const subject = { playerId: world.player.id, eventTypeId: 'birthday' };
    const sameDay = BIRTHDAY_GAME_DAY;
    const dayAfter = addDays(sameDay, 1);
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'imports.duplicateMaxDateGapDays', value: 3 })
      .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value: 3 } });
    await insertWithdrawalFingerprint(db, { ...subject, reference: sameDay });
    await insertWithdrawalFingerprint(db, { ...subject, reference: addDays(dayAfter, 1) });
    const of = { playerId: world.player.id, typeId: 'birthday' };
    const onDayAfter = { ...birthdayCreation, gameDayOn: dayAfter };

    await expect(unblocked(db, of, [birthdayCreation, onDayAfter])).resolves.toStrictEqual([
      onDayAfter,
    ]);
    await expect(unblocked(db, of, [])).resolves.toStrictEqual([]);
  });

  it.each([
    { window: 2, what: 'the default' },
    { window: 7, what: 'the widest' },
  ])(
    '[CL-DSN-06] [CL-DSN-09] blocks in a run only the creation whose game day holds a fingerprint, one within $what window of $window days still created',
    async ({ window }) => {
      await db.delete(events).where(eq(events.id, world.event.id));
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'imports.duplicateMaxDateGapDays', value: window })
        .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value: window } });
      const [other] = await db
        .select({ id: games.id, day: games.gameDayOn })
        .from(games)
        .where(ne(games.gameDayOn, BIRTHDAY_GAME_DAY))
        .orderBy(asc(games.id))
        .limit(1);
      assert.ok(other);
      const otherDay = toIsoDate(other.day);
      const subject = { playerId: world.player.id, eventTypeId: 'birthday' };
      await insertWithdrawalFingerprint(db, { ...subject, reference: BIRTHDAY_GAME_DAY });
      await insertWithdrawalFingerprint(db, { ...subject, reference: addDays(otherDay, -window) });
      const onOtherDay = { ...birthdayCreation, gameId: other.id, gameDayOn: otherDay };

      await write('statistics_update', { creations: [birthdayCreation, onOtherDay] });

      await expect(derived()).resolves.toMatchObject([{ gameId: other.id }]);
      await expect(journal()).resolves.toMatchObject([{ messageKey: 'calendar_event_derived' }]);
    },
  );

  it('[DSN-20] [CL-TAX-19] gives a refused template text and creates the other events', async () => {
    await db.delete(events).where(eq(events.id, world.event.id));
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'events.maxDescriptionLength', value: SHORTEST_CAP });
    const reunion: Creation = {
      ...birthdayCreation,
      description: {
        template: 'former_team',
        player: world.player.displayName,
        team: 'Pine Valley Lynx',
      },
    };
    const writes = {
      playerId: world.player.id,
      cause: 'statistics_update' as const,
      followsOwnerChange: false,
      taskRunId,
      types: [
        { typeId: FORMER_TEAM, versionNumber: 1, creations: [reunion], drops: [], restamps: [] },
        {
          typeId: 'birthday',
          versionNumber: 1,
          creations: [birthdayCreation],
          drops: [],
          restamps: [],
        },
      ],
    };

    const written = await db.transaction(async (tx) => writePlayer(tx, writes, none()));

    expect(written).toMatchObject({
      ok: true,
      value: [
        {
          typeId: FORMER_TEAM,
          refusal: { kind: 'text_refused', breaches: [{ kind: 'too_long' }] },
        },
      ],
    });
    await expect(derived()).resolves.toMatchObject([{ gameId: world.gameId }]);
    await expect(jobs()).resolves.toMatchObject([
      { eventTypeIds: ['birthday'], cause: 'new_cases' },
    ]);
  });
});
