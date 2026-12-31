import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetUpdates,
  createTestDatabase,
  eventTypes,
  games,
} from '@/lib/db';
import { getEvent } from '@/lib/events';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { rewriteCaveats, writeCaveats } from './caveat-rows';
import { sheetCaveatSet } from './produce-caveats';
import { joinSheet } from './produce-sheet';

import type { CaveatScope } from './caveat-rows';
import type { AlertSheetRow } from './types';
import type { Database } from '@/lib/db';
import type { Caveat } from '@/lib/stats-engine';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
// Under the default threshold of 70 plus the vigilance margin of 10.
const NEAR_THRESHOLD = 75;
const SMALL_SAMPLE: Caveat = { kind: 'small_sample', eventTypeId: MEDIA_STORM };
const HIGH_STAKES: Caveat = { kind: 'known_context', knownContextReasons: ['high_stakes'] };
const SEVERAL_EVENTS: Caveat = { kind: 'several_events' };
const LATE_SHEET: Caveat = { kind: 'late_sheet' };
/** The direction caveat, either way, of the type `eventTypeId`. */
const eitherWay = (eventTypeId: string): Caveat => ({
  kind: 'effect_direction',
  eventTypeId,
  form: 'either_way',
});
/** The caveat of the event `playerEventId`, its confidence near the threshold. */
const near = (playerEventId: number): Caveat => ({
  kind: 'confidence_near_threshold',
  playerEventId,
});

describe('the caveat rows of a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let playerId: string;
  let sheet: AlertSheetRow;

  beforeEach(async () => {
    clock = fixedClock(AT);
    const restoreClock = installFakeClock(clock);
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    sheet = await insertAlertSheet(db, { playerId });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const eventId = async (detectionConfidence?: number) => {
    const event = await insertDetectedEvent(db, { playerId, overrides: { detectionConfidence } });
    return event.id;
  };
  const write = async (caveats: readonly Caveat[], scope: CaveatScope) =>
    db.transaction(async (tx) =>
      writeCaveats(tx, { sheetId: sheet.id, caveats, at: new Date(AT + 1) }, scope),
    );

  /** The caveats of a sheet as stored, in the order they were written. */
  async function storedOf(sheetId: number) {
    const rows = await db
      .select()
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.alertSheetId, sheetId))
      .orderBy(asc(alertSheetCaveats.id));
    return rows.map(({ kind, eventTypeId, playerEventId, knownContextReasons, computedAt }) => ({
      kind,
      eventTypeId,
      playerEventId,
      knownContextReasons,
      computedAt: computedAt.getTime(),
    }));
  }
  /** What each stored caveat of the sheet names: its kind, then its type or its event. */
  async function namesOf(sheetId: number) {
    const rows = await storedOf(sheetId);
    return rows.map((row) => [row.kind, row.eventTypeId ?? row.playerEventId]);
  }

  describe('writing them', () => {
    it('[ALE-16] [CL-ALE-07] replaces the whole set before the freeze: the rows that no longer apply go, the new ones come, the others stay', async () => {
      const overrides = { eventTypeId: MEDIA_STORM };
      await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides });
      await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind: 'late_sheet' } });
      const caveats = [SMALL_SAMPLE, eitherWay(MEDIA_STORM), HIGH_STAKES];
      expect(await write(caveats, { kind: 'whole' })).toBe(3);
      const row = { eventTypeId: null, playerEventId: null, knownContextReasons: null };
      expect(await storedOf(sheet.id)).toStrictEqual([
        { ...row, kind: 'small_sample', eventTypeId: MEDIA_STORM, computedAt: AT },
        { ...row, kind: 'effect_direction', eventTypeId: MEDIA_STORM, computedAt: AT + 1 },
        {
          ...row,
          kind: 'known_context',
          knownContextReasons: ['high_stakes'],
          computedAt: AT + 1,
        },
      ]);
      expect(await write(caveats, { kind: 'whole' })).toBe(0);
    });

    it('[ALE-16] [CL-ALE-07] replaces a known context whose reasons changed', async () => {
      await write([HIGH_STAKES], { kind: 'whole' });
      const injury: Caveat = {
        kind: 'known_context',
        knownContextReasons: ['injury_return_flagged'],
      };
      expect(await write([injury], { kind: 'whole' })).toBe(2);
      const stored = await storedOf(sheet.id);
      expect(stored.map((row) => row.knownContextReasons)).toStrictEqual([
        ['injury_return_flagged'],
      ]);
    });

    it('[ALE-16] [H-ALE-06] keeps one caveat per type and per event of the same kind', async () => {
      const [first, second] = [await eventId(), await eventId()];
      await write([eitherWay(MEDIA_STORM), near(first)], { kind: 'whole' });
      const both = [
        eitherWay(MEDIA_STORM),
        eitherWay(TRADE_REQUEST),
        near(first),
        near(second),
      ] as const;
      expect(await write(both, { kind: 'whole' })).toBe(2);
      expect(await namesOf(sheet.id)).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['confidence_near_threshold', first],
        ['effect_direction', TRADE_REQUEST],
        ['confidence_near_threshold', second],
      ]);
    });

    it('[ALE-16] compares with the rows of its own sheet alone, and leaves another sheet’s as they are', async () => {
      const other = await insertAlertSheet(db, { playerId });
      const overrides = { eventTypeId: MEDIA_STORM };
      await insertSheetCaveat(db, { alertSheetId: other.id, overrides });
      await insertSheetCaveat(db, { alertSheetId: other.id, overrides: { kind: 'late_sheet' } });
      expect(await write([SMALL_SAMPLE], { kind: 'whole' })).toBe(1);
      expect([await namesOf(sheet.id), await namesOf(other.id)]).toStrictEqual([
        [['small_sample', MEDIA_STORM]],
        [
          ['small_sample', MEDIA_STORM],
          ['late_sheet', null],
        ],
      ]);
    });

    it('[ALE-19] [ALE-20] [CL-ALE-07] adds after the freeze only what a section added then brings, the frozen caveats unchanged', async () => {
      const playerEventId = await eventId();
      await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind: 'late_sheet' } });
      const scope: CaveatScope = { kind: 'added', addedTypeId: TRADE_REQUEST, playerEventId };
      const caveats: readonly Caveat[] = [
        SMALL_SAMPLE,
        eitherWay(TRADE_REQUEST),
        HIGH_STAKES,
        SEVERAL_EVENTS,
        { kind: 'dating_to_verify', playerEventId },
      ];
      expect(await write(caveats, scope)).toBe(3);
      expect(await namesOf(sheet.id)).toStrictEqual([
        ['late_sheet', null],
        ['effect_direction', TRADE_REQUEST],
        ['several_events', null],
        ['dating_to_verify', playerEventId],
      ]);
      expect(await write(caveats, scope)).toBe(0);
    });

    it('[ALE-19] [CL-ALE-07] adds after the freeze nothing about the type of an event that went in a section already there', async () => {
      const playerEventId = await eventId();
      const scope: CaveatScope = { kind: 'added', addedTypeId: null, playerEventId };
      const caveats: readonly Caveat[] = [
        SMALL_SAMPLE,
        HIGH_STAKES,
        SEVERAL_EVENTS,
        { kind: 'dating_to_verify', playerEventId },
        LATE_SHEET,
      ];
      expect(await write(caveats, scope)).toBe(2);
      expect(await namesOf(sheet.id)).toStrictEqual([
        ['several_events', null],
        ['dating_to_verify', playerEventId],
      ]);
    });
  });

  /** Stores the whole caveat set of the sheet as it stands, as its production does. */
  const storeCaveats = async () =>
    db.transaction(async (tx) => {
      const caveats = await sheetCaveatSet(tx, sheet);
      await writeCaveats(tx, { sheetId: sheet.id, caveats, at: new Date(AT) }, { kind: 'whole' });
    });
  /** Places the event `playerEventId` on the sheet, as a placement that joins it does. */
  const join = async (playerEventId: number) =>
    db.transaction(async (tx) => {
      const event = await getEvent(tx, playerEventId);
      if (event?.origin !== 'detected') {
        throw new Error(`event ${String(playerEventId)} is not a detected one`);
      }
      await joinSheet(tx, { sheetId: sheet.id, event }, { kind: 'owner_action' });
    });

  describe('recomputing them when an event joins', () => {
    let gameId: number;
    let tipOff: number;
    let sectionId: number;
    let firstEventId: number;

    beforeEach(async () => {
      await insertLeagueSeason(db, '2026-27');
      const nov10 = await teamOneGameOn(db, '2026-11-10');
      ({ gameId, scheduledStartAt: tipOff } = nov10);
      await db.update(games).set({ phase: 'playoffs' }).where(eq(games.id, gameId));
      ({ id: sectionId } = await insertSheetSection(db, { alertSheetId: sheet.id }));
      await insertSheetSnapshot(db, { owner: { sectionId } });
      firstEventId = await eventId();
      await insertSheetEvent(db, { sectionId, playerEventId: firstEventId });
      await insertExpectedGame(db, { alertSheetId: sheet.id, gameId });
    }, DATABASE_TEST_TIMEOUT_MS);

    const setElimination = async (isEliminationGame: boolean) =>
      db.update(games).set({ isEliminationGame }).where(eq(games.id, gameId));

    /**
     * What the sheet's caveats name once an event near the threshold joined its section at
     * `at`, the elimination flag of its game having gone from `before`, when its caveats were
     * computed, to the opposite; with the `caveats_changed` entries, and the event.
     */
    async function afterJoining(at: number, isElimination: Readonly<{ before: boolean }>) {
      await setElimination(isElimination.before);
      await storeCaveats();
      await setElimination(!isElimination.before);
      const playerEventId = await eventId(NEAR_THRESHOLD);
      const overrides = { detectionConfidenceAtIssue: NEAR_THRESHOLD };
      await insertSheetEvent(db, { sectionId, playerEventId, overrides });
      const joined = { playerEventId, addedTypeId: null };
      await db.transaction(async (tx) => rewriteCaveats(tx, sheet, { joined, at: new Date(at) }));
      const updates = await db.select().from(alertSheetUpdates);
      return {
        names: await namesOf(sheet.id),
        entries: updates.map((row) => [row.alertSheetId, row.kind, row.occurredAt.getTime()]),
        playerEventId,
      };
    }

    it('[ALE-16] [CL-ALE-07] adds before the tip-off the known context that the sheet’s game gained, with the event’s caveats and one entry', async () => {
      const { names, entries, playerEventId } = await afterJoining(tipOff - 1, { before: false });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['known_context', null],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
      expect(entries).toStrictEqual([[sheet.id, 'caveats_changed', tipOff - 1]]);
    });

    it('[ALE-16] [CL-ALE-07] removes before the tip-off the known context that the sheet’s game lost', async () => {
      const { names, playerEventId } = await afterJoining(tipOff - 1, { before: true });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
    });

    it('[ALE-16] [ALE-19] [CL-ALE-07] adds from the tip-off on only the event’s caveats, though no task has recorded the freeze: a flag set after it brings no known context', async () => {
      const { names, entries, playerEventId } = await afterJoining(tipOff, { before: false });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
      expect(entries).toStrictEqual([[sheet.id, 'caveats_changed', tipOff]]);
    });

    it('[ALE-16] [ALE-19] [CL-ALE-07] keeps from the tip-off on the known context shown before the game, a flag removed after it changing nothing', async () => {
      const { names, playerEventId } = await afterJoining(tipOff + HOUR_MS, { before: true });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['known_context', null],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
    });

    it('[ALE-19] [CL-ALE-07] adds only the event’s caveats once the freeze is recorded, even when the game has since moved later', async () => {
      sheet = { ...sheet, caveatsFrozenAt: new Date(AT) };
      const { names, playerEventId } = await afterJoining(tipOff - 1, { before: true });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['known_context', null],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
    });

    it('[ALE-16] [ALE-24] keeps the late caveat of a late sheet that an event joins before the tip-off of its current game', async () => {
      sheet = { ...sheet, isLate: true };
      const { names, playerEventId } = await afterJoining(tipOff - 1, { before: true });
      expect(names).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['late_sheet', null],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
    });

    it('[ALE-19] [ALE-20] [CL-ALE-07] adds, for an event placed after the tip-off in the section of its type, neither what the type nor what another event gained since', async () => {
      await setElimination(false);
      await storeCaveats();
      clock.advance(tipOff + HOUR_MS - AT);
      await db
        .update(eventTypes)
        .set({ switchedOffCriterion: 'unusual_stakes' })
        .where(eq(eventTypes.id, MEDIA_STORM));
      await insertEventMark(db, { playerEventId: firstEventId });
      const playerEventId = await eventId(NEAR_THRESHOLD);
      await join(playerEventId);
      expect(await namesOf(sheet.id)).toStrictEqual([
        ['effect_direction', MEDIA_STORM],
        ['several_events', null],
        ['confidence_near_threshold', playerEventId],
      ]);
    });
  });
});
