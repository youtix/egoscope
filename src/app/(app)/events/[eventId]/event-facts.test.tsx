import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { and, eq, gt } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  eventCorrections,
  events,
  followedPlayers,
  games,
} from '@/lib/db';
import {
  BIRTHDAY,
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { DefinitionList } from '@/lib/ui';

import { EventBlock } from './event-block';
import { derivedGameFacts } from './event-facts';

import type { DerivedGame } from './queries';
import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const PLAYER = 'Ansel Varga';
const FIRST_CORRECTION = new Date(Date.UTC(2024, 10, 21, 9));
const FORMER_TEAM = 'former-team';
// The second invented player moves from team 2 to team 3 on 3 November 2025.
const TRADED_ON = '2025-11-03';
const LYNX = 2;
const COMETS = 3;
const OTTERS = 4;
// The Comets host his former team, the Lynx; the Otters, whom he never played for, host the Comets.
const AT_HOME_AGAINST_LYNX = { home: COMETS, away: LYNX };
const AWAY_AT_OTTERS = { home: OTTERS, away: COMETS };
// The facts of a calendar-derived event whose basis cannot be written, and where its game's are.
const CALENDAR_FACTS_WITHOUT_BASIS = [
  'Player',
  'Type',
  'Sheet version',
  'Origin',
  'Reference date',
  'Description',
  'Derived game',
  'Opponent',
  'Home or away',
  'Return from injury',
  'Game stakes',
  'Case',
  'Correction history',
];
const GAME_FACTS_START = CALENDAR_FACTS_WITHOUT_BASIS.indexOf('Derived game');
const GAME_FACTS_END = CALENDAR_FACTS_WITHOUT_BASIS.indexOf('Return from injury');

/** A database of the test's own, which the block reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The block of the event `eventId`, rendered. */
async function shown(eventId: number | string) {
  return render(await EventBlock({ eventId: String(eventId) }));
}

/** The block's terms or values, in their order, those of its sources left out. */
function outsideSources(role: 'term' | 'definition'): readonly HTMLElement[] {
  return screen.getAllByRole(role).filter((element) => element.closest('li') === null);
}

/** The block's facts, each its label and its value as read, in their order, those of its sources left out. */
function factsShown(): readonly (readonly [string, string])[] {
  const values = outsideSources('definition');
  return outsideSources('term').map((term, index) => [
    term.firstChild?.textContent ?? '',
    values[index]?.textContent ?? '',
  ]);
}

/** The labels of the block's facts, in their order. */
function factLabels(): readonly string[] {
  return factsShown().map(([label]) => label);
}

/** The value of the fact `label`, outside the sources. */
function fact(label: string): HTMLElement {
  const index = factLabels().indexOf(label);
  const value = outsideSources('definition')[index];
  if (value === undefined) {
    throw new Error(`The block shows no fact ${label}.`);
  }
  return value;
}

/** Every link of the block, its text and its target, in their order. */
function linksShown(): readonly (readonly [string | null, string | null])[] {
  return screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);
}

/** The corrections of an event's history that a test writes. */
const insertCorrections = (db: Database, values: (typeof eventCorrections.$inferInsert)[]) =>
  db.insert(eventCorrections).values(values);

/** The first invented player's birthday game, with his box scores, so that his team games place him in it. */
async function birthdayEvent(db: Database) {
  const birthday = await birthdayOnNextGameDay(db);
  await insertBoxScores(db, { playerId: birthday.player.id, source: 'p01', season: '2026-27' });
  return birthday;
}

/**
 * A former-team event of the second invented player: his first game for the Comets
 * after his trade in which `home` hosts `away`, his box scores of that season stored
 * (CL-TAX-18).
 */
async function formerTeamEvent(
  db: Database,
  { home, away }: Readonly<{ home: number; away: number }>,
) {
  await insertLeagueSeason(db, '2025-26');
  const player = await insertPlayer(db, { source: 'p02' });
  await insertBoxScores(db, { playerId: player.id, source: 'p02', season: '2025-26' });
  const type = await insertCalendarType(db, {
    id: FORMER_TEAM,
    name: 'First game against a former team',
    calendarDerivation: 'former_team',
  });
  const [game] = await db
    .select({ id: games.id, on: games.gameDayOn })
    .from(games)
    .where(
      and(eq(games.homeTeamId, home), eq(games.awayTeamId, away), gt(games.gameDayOn, TRADED_ON)),
    )
    .orderBy(games.gameDayOn)
    .limit(1);
  const [event] = await db
    .insert(events)
    .values({
      playerId: player.id,
      eventTypeId: FORMER_TEAM,
      sheetEventTypeId: FORMER_TEAM,
      sheetVersionNumber: type.currentVersionNumber ?? 1,
      origin: 'calendar',
      referenceDateOn: game?.on ?? '',
      description: 'The player faces his former team for the first time since leaving it.',
      derivedGameId: game?.id ?? 0,
    })
    .returning();
  if (event === undefined) {
    throw new Error('The former-team event was not stored.');
  }
  return event;
}

describe('EventBlock of a calendar-derived event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-67] [CA-VUE-04] [CL-IHM-21] [CL-VUE-15] shows the derived game and the basis of the derivation in place of sources, with only the context to correct', async () => {
    const db = await servedDatabase();
    const { player, event, tracked } = await birthdayEvent(db);
    await db
      .update(events)
      .set({ injuryReturn: 'yes', injuryReturnOrigin: 'user' })
      .where(eq(events.id, event.id));
    await insertCorrections(db, [
      {
        playerEventId: event.id,
        correctedAt: FIRST_CORRECTION,
        field: 'injury_return',
        beforeValue: 'unknown',
        afterValue: 'yes',
      },
    ]);

    await shown(event.id);

    const id = String(event.id);
    expect(factsShown()).toStrictEqual([
      ['Player', PLAYER],
      ['Type', "Player's birthday"],
      ['Sheet version', '1'],
      ['Origin', 'Derived from the calendar'],
      ['Reference date', 'Monday 26 October 2026, before tip-off'],
      ['Description', 'The player plays on his birthday.'],
      ['Derived game', 'Tuesday 27 October 2026, 00:30 Paris time — Monday evening in the US'],
      ['Opponent', 'Redstone Comets'],
      ['Home or away', 'Home'],
      ['Basis of the derivation', 'His recorded birthday, 26 October'],
      ['Return from injury', 'Yes (origin: You)'],
      ['Game stakes', 'Unknown'],
      ['Case', 'Awaiting game'],
      ['Correction history', 'Thu 21 Nov 2024, 10:00 — Return from injury, from Unknown to Yes'],
    ]);
    expect(linksShown()).toStrictEqual([
      [PLAYER, `/players/${player.id}`],
      ["Player's birthday", `/types/${BIRTHDAY}`],
      ['Awaiting game', `/cases/${String(tracked.id)}`],
      ['Correct the context', `/events/${id}/edit`],
      ['Withdraw and erase this event', `/events/${id}/withdraw`],
    ]);
  });

  it('[CL-VUE-15] names both teams of the game, without a side, once his team games no longer place him in it', async () => {
    const db = await servedDatabase();
    const { event } = await birthdayOnNextGameDay(db);

    await shown(event.id);

    expect(factsShown().slice(GAME_FACTS_START)).toStrictEqual([
      [
        'Derived game',
        'Tuesday 27 October 2026, 00:30 Paris time — Monday evening in the US Redstone Comets at Harbor City Herons',
      ],
      ['Basis of the derivation', 'His recorded birthday, 26 October'],
      ['Return from injury', 'Unknown'],
      ['Game stakes', 'Unknown'],
      ['Case', 'Awaiting game'],
      ['Correction history', 'Never corrected'],
    ]);
  });

  it('[CL-VUE-15] [CL-TAX-19] shows no basis for a birthday event whose birthday was removed before the derivation dropped it', async () => {
    const db = await servedDatabase();
    const { player, event } = await birthdayEvent(db);
    await db
      .update(followedPlayers)
      .set({ birthdayMonth: null, birthdayDay: null, birthdayOrigin: null })
      .where(eq(followedPlayers.id, player.id));

    await shown(event.id);

    expect(factLabels()).toStrictEqual(CALENDAR_FACTS_WITHOUT_BASIS);
    expect(factsShown().slice(GAME_FACTS_START, GAME_FACTS_END)).toStrictEqual([
      ['Derived game', 'Tuesday 27 October 2026, 00:30 Paris time — Monday evening in the US'],
      ['Opponent', 'Redstone Comets'],
      ['Home or away', 'Home'],
    ]);
  });

  it('[CL-VUE-15] [CL-TAX-18] bases a former-team event on his last game for that team', async () => {
    const event = await formerTeamEvent(await servedDatabase(), AT_HOME_AGAINST_LYNX);

    await shown(event.id);

    expect(fact('Opponent')).toHaveTextContent(/^Pine Valley Lynx$/u);
    expect(fact('Home or away')).toHaveTextContent(/^Home$/u);
    expect(fact('Basis of the derivation')).toHaveTextContent(
      /^His last game for Pine Valley Lynx, Sunday 2 November 2025$/u,
    );
  });

  it('[CL-VUE-15] [CL-TAX-18] shows no basis for a former-team event when no game of his for that team is stored', async () => {
    const db = await servedDatabase();
    const event = await formerTeamEvent(db, AT_HOME_AGAINST_LYNX);
    await db
      .delete(boxScores)
      .where(and(eq(boxScores.playerId, event.playerId), eq(boxScores.teamId, LYNX)));

    await shown(event.id);

    expect(factLabels()).toStrictEqual(CALENDAR_FACTS_WITHOUT_BASIS);
    expect(fact('Opponent')).toHaveTextContent(/^Pine Valley Lynx$/u);
    expect(fact('Home or away')).toHaveTextContent(/^Home$/u);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules for a game that no longer places him, with both teams and no side', async () => {
    const db = await servedDatabase();
    const { event } = await birthdayOnNextGameDay(db);

    const { container } = await shown(event.id);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-VUE-15] [CL-TAX-18] names both teams, without a side nor a basis, for a former-team event once none of his team games is stored', async () => {
    const db = await servedDatabase();
    const event = await formerTeamEvent(db, AT_HOME_AGAINST_LYNX);
    await db.delete(boxScores).where(eq(boxScores.playerId, event.playerId));

    await shown(event.id);

    expect(factsShown().slice(GAME_FACTS_START)).toStrictEqual([
      [
        'Derived game',
        'Tuesday 18 November 2025, 01:30 Paris time — Monday evening in the US Pine Valley Lynx at Redstone Comets',
      ],
      ['Return from injury', 'Unknown'],
      ['Game stakes', 'Unknown'],
      ['Case', 'Not in a case yet'],
      ['Correction history', 'Never corrected'],
    ]);
  });

  it('[CL-IHM-21] [CL-VUE-15] names the home team as the opponent of an away game, and the side as away', async () => {
    const event = await formerTeamEvent(await servedDatabase(), AWAY_AT_OTTERS);

    await shown(event.id);

    expect(fact('Opponent')).toHaveTextContent(/^Lakeport Otters$/u);
    expect(fact('Home or away')).toHaveTextContent(/^Away$/u);
  });
});

const ZONE = 'Europe/Paris';
// 17:00 UTC on Tuesday 27 October 2026: 18:00 in Paris, and still the same day in the US.
const TIP_OFF = { scheduledStartAt: toEpochMs(Date.UTC(2026, 9, 27, 17)), isStartTimeTbd: false };
const TIP_OFF_TEXT = 'Tuesday 27 October 2026, 18:00 Paris time';
const OTTERS_TEAM = { location: 'Lakeport', name: 'Otters' };
const COMETS_TEAM = { location: 'Redstone', name: 'Comets' };
const BASIS = 'His recorded birthday, 26 October';

/** A game that his team games place him in: the Comets, his opponent, whom he hosts. */
const PLACED: DerivedGame = {
  tipOff: TIP_OFF,
  opponent: { venue: 'home', team: COMETS_TEAM },
  teams: null,
  lastGameForOpponentOn: null,
};
/** A game that they no longer place him in: the Otters visit the Comets. */
const UNPLACED: DerivedGame = {
  tipOff: TIP_OFF,
  opponent: null,
  teams: { home: COMETS_TEAM, away: OTTERS_TEAM },
  lastGameForOpponentOn: null,
};

/** The facts that `derivedGameFacts` writes, each its label and its value as read, in their order. */
function factsOf(game: DerivedGame, basis: string | null): readonly (readonly [string, string])[] {
  render(<DefinitionList items={derivedGameFacts(game, basis, ZONE)} />);
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? '']);
}

describe('derivedGameFacts', () => {
  it('[CL-IHM-21] [CL-VUE-15] writes the game, his opponent, his side and the basis of a game that places him', () => {
    expect(factsOf(PLACED, BASIS)).toStrictEqual([
      ['Derived game', TIP_OFF_TEXT],
      ['Opponent', 'Redstone Comets'],
      ['Home or away', 'Home'],
      ['Basis of the derivation', BASIS],
    ]);
  });

  it('[CL-IHM-21] [CL-VUE-15] writes the side of an away game as away', () => {
    const away: DerivedGame = { ...PLACED, opponent: { venue: 'away', team: OTTERS_TEAM } };

    expect(factsOf(away, null)).toStrictEqual([
      ['Derived game', TIP_OFF_TEXT],
      ['Opponent', 'Lakeport Otters'],
      ['Home or away', 'Away'],
    ]);
  });

  it('[CL-VUE-15] writes both teams, the away team first and no side, in the one fact of a game that no longer places him', () => {
    expect(factsOf(UNPLACED, null)).toStrictEqual([
      ['Derived game', `${TIP_OFF_TEXT} Lakeport Otters at Redstone Comets`],
    ]);
  });

  it('[CL-VUE-15] writes the basis after the fact of a game that no longer places him', () => {
    expect(factsOf(UNPLACED, BASIS)).toStrictEqual([
      ['Derived game', `${TIP_OFF_TEXT} Lakeport Otters at Redstone Comets`],
      ['Basis of the derivation', BASIS],
    ]);
  });

  it('[CL-VUE-15] writes the tip-off alone when the schedule names neither his opponent nor both teams', () => {
    const unnamed: DerivedGame = { ...UNPLACED, teams: null };

    expect(factsOf(unnamed, null)).toStrictEqual([['Derived game', TIP_OFF_TEXT]]);
  });
});
