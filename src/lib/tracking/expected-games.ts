// The games of tracked cases, read for the read model of tracking (SUI-03, SUI-18, CL-SUI-12,
// CL-SUI-13, CL-SUI-14): the measured game that file 08 established, and the expected game,
// derived on read and never stored, from the case's earliest-recorded detected or
// calendar-derived event, as a regrouping exit is tied to it (tracking-and-validation.md §1.6):
// a calendar-derived event's own derived game, else the expected game that expectedGames of
// the games module gives after a detected event's reference instant. Each game comes with
// its scheduled start and its mark "time TBD" (STA-31, CL-STA-14).

import { and, asc, inArray } from 'drizzle-orm';

import { events, games } from '@/lib/db';
import { expectedGames } from '@/lib/games';
import { toEpochMs } from '@/lib/time';

import { instantOf, required } from './stored-values';

import type { Database, Transaction } from '@/lib/db';
import type { StoredGame } from '@/lib/games';
import type { ExpectedGame, GameId, PlayerId } from '@/lib/stats-engine';
import type { EpochMs, TipOff } from '@/lib/time';

type Reader = Database | Transaction;

/**
 * A game of a tracked case, by its identifier, with its last known scheduled start and
 * whether its time is to be determined, the start being then its deemed start (STA-31,
 * CL-STA-14, CL-SUI-13).
 */
export type TrackedGame = TipOff & Readonly<{ gameId: GameId }>;

/** A case whose games are read: its player and its measured game, if established. */
export type CaseOfPlayer = Readonly<{
  caseId: number;
  playerId: PlayerId;
  measuredGameId: number | null;
}>;

/** The expected and measured games of a case, each null while none is known. */
export type CaseGames = Readonly<{
  expectedGame: TrackedGame | null;
  measuredGame: TrackedGame | null;
}>;

// The events whose reference sets a tracked case's expected game (CL-SUI-12, CL-SUI-14).
const EXPECTING_ORIGINS = ['detected', 'calendar'] as const;

type ExpectingEvent = Readonly<{
  origin: string;
  referenceAt: Date | null;
  derivedGameId: number | null;
}>;

/**
 * The detected and calendar-derived events of each case, by case identifier, the
 * earliest-recorded first (the earliest `created_at`, then the lower id: events-and-cases.md
 * §2.5), whose reference sets its expected game (CL-SUI-12, CL-SUI-14).
 */
async function expectingEvents(
  db: Reader,
  caseIds: readonly number[],
): Promise<ReadonlyMap<number | null, readonly ExpectingEvent[]>> {
  const rows = await db
    .select({
      caseId: events.caseId,
      origin: events.origin,
      referenceAt: events.referenceAt,
      derivedGameId: events.derivedGameId,
    })
    .from(events)
    .where(
      and(inArray(events.caseId, [...caseIds]), inArray(events.origin, [...EXPECTING_ORIGINS])),
    )
    .orderBy(asc(events.createdAt), asc(events.id));
  return Map.groupBy(rows, ({ caseId }) => caseId);
}

/** The scheduled starts and marks "time TBD" of the games given by identifier (CL-SUI-13). */
async function gamesById(
  db: Reader,
  ids: readonly number[],
): Promise<ReadonlyMap<number, TrackedGame>> {
  const rows = await db
    .select({
      gameId: games.id,
      scheduledStartAt: games.scheduledStartAt,
      isStartTimeTbd: games.isStartTimeTbd,
    })
    .from(games)
    .where(inArray(games.id, [...ids]));
  return new Map(
    rows.map(({ gameId, scheduledStartAt, isStartTimeTbd }) => [
      gameId,
      { gameId, scheduledStartAt: instantOf(scheduledStartAt), isStartTimeTbd },
    ]),
  );
}

/** An expected game of the games module as a game of a tracked case (CL-SUI-13). */
function trackedOf(expected: ExpectedGame<StoredGame> | null): TrackedGame | null {
  if (expected === null) {
    return null;
  }
  const { id, scheduledStartAt, isStartTimeTbd } = expected.game;
  return { gameId: id, scheduledStartAt: toEpochMs(scheduledStartAt), isStartTimeTbd };
}

/** The reference instant of a detected event, which its expected game follows (CL-SUI-12). */
function referenceOf(event: ExpectingEvent): EpochMs {
  return instantOf(required(event.referenceAt));
}

type PlayerCases = Readonly<{
  playerId: PlayerId;
  caseIds: readonly number[];
  expecting: ReadonlyMap<number | null, readonly ExpectingEvent[]>;
  known: ReadonlyMap<number, TrackedGame>;
}>;

/**
 * The expected game of each case of one player, by case identifier (SUI-03, SUI-18,
 * CL-SUI-12, CL-SUI-14, CA-SUI-12): a calendar-derived event's derived game, which no
 * postponement moves, else his expected game after a detected event's reference instant,
 * from one expectedGames read for all his detected cases; none for a case left with neither.
 */
async function expectedGamesOfPlayer(
  db: Reader,
  { playerId, caseIds, expecting, known }: PlayerCases,
): Promise<readonly (readonly [number, TrackedGame | null])[]> {
  const ofCases = caseIds.map((caseId) => ({ caseId, event: expecting.get(caseId)?.[0] }));
  const instants = ofCases
    .filter(({ event }) => event?.origin === 'detected')
    .map(({ event }) => referenceOf(required(event)));
  const after = await expectedGames(db, playerId, instants);
  return ofCases.map(({ caseId, event }) => {
    if (event === undefined) {
      return [caseId, null];
    }
    return [
      caseId,
      event.origin === 'calendar'
        ? required(known.get(required(event.derivedGameId)))
        : trackedOf(after.get(referenceOf(event)) ?? null),
    ];
  });
}

/**
 * The expected and measured games of the cases, by case identifier (SUI-03, SUI-18,
 * CL-SUI-12 to CL-SUI-14, CA-SUI-12): the expected game derived on read, one expectedGames
 * read per player, so that a postponed expected game, or one he did not play, gives way to
 * the next once the schedule says so; the measured game with its last known scheduled start;
 * each with its mark "time TBD".
 */
export async function gamesOfCases(
  db: Reader,
  cases: readonly CaseOfPlayer[],
): Promise<ReadonlyMap<number, CaseGames>> {
  const expecting = await expectingEvents(
    db,
    cases.map(({ caseId }) => caseId),
  );
  const derivedIds = [...expecting.values()].flat().map(({ derivedGameId }) => derivedGameId);
  const measuredIds = cases.map(({ measuredGameId }) => measuredGameId);
  const known = await gamesById(
    db,
    [...derivedIds, ...measuredIds].filter((id) => id !== null),
  );
  const perPlayer = await Promise.all(
    [...Map.groupBy(cases, ({ playerId }) => playerId)].map(async ([playerId, ofPlayer]) =>
      expectedGamesOfPlayer(db, {
        playerId,
        caseIds: ofPlayer.map(({ caseId }) => caseId),
        expecting,
        known,
      }),
    ),
  );
  const expected = new Map(perPlayer.flat());
  return new Map(
    cases.map(({ caseId, measuredGameId }) => [
      caseId,
      {
        expectedGame: expected.get(caseId) ?? null,
        measuredGame: measuredGameId === null ? null : required(known.get(measuredGameId)),
      },
    ]),
  );
}
