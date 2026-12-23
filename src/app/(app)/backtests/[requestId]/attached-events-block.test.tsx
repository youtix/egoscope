import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequestEvents,
  createTestDatabase,
  games,
  parameterOverrides,
  playerTeamChanges,
  seasons,
  teams,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';
import { eraseEventWithScope } from '@/lib/withdrawal';

import type { Database, DatabaseResult } from '@/lib/db';
import type { EventRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// The database that `getDb()` gives the block, and the logger that the block writes to.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  logError: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, logger: { ...original.logger, error: harness.logError } };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Tuesday 10 November 2026, 20:10 in Paris, five hours and twenty minutes before the next game.
const NOW = toEpochMs(Date.UTC(2026, 10, 10, 19, 10));
// One minute after the clock: the start of a game that has not started yet.
const MINUTE_AHEAD = toEpochMs(Date.UTC(2026, 10, 10, 19, 11));
// Two games of the player's team, at 19:30 in New York on the Tuesdays 3 and 10 November,
// and a third on Wednesday 11 November whose time is to be determined, at its deemed start.
const PLAYED_GAME = toEpochMs(Date.UTC(2026, 10, 4, 0, 30));
const NEXT_GAME = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const TBD_GAME = toEpochMs(Date.UTC(2026, 10, 11, 5));
// When the player joined the team, before every event.
const JOINED = toEpochMs(Date.UTC(2026, 9, 1));
// The instants at which the events became public: before the first game, and after it.
const BEFORE_PLAYED_GAME = toEpochMs(Date.UTC(2026, 10, 1, 12));
const BEFORE_NEXT_GAME = toEpochMs(Date.UTC(2026, 10, 5, 12));
const NOT_PLAYED_YET = 'Wed 11 Nov 2026, 01:30 — Tuesday evening in the US';
const PLAYED = 'Wed 4 Nov 2026, 01:30 — Tuesday evening in the US';
const MENTION = 'the backtest will come after the game';

/** What a line of the block shows: its link, whether dismissed, its facts and its mention. */
type Shown = Readonly<{
  link: string | null;
  text: string;
  isDismissed: boolean;
  facts: readonly (readonly [string, string])[];
  hasMention: boolean;
}>;

/** The block of a build that serves `lot`, which reads the lot when it loads. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { AttachedEventsBlock } = await import('./attached-events-block');
  return AttachedEventsBlock;
}

/** The block of the request `requestId` of the Lot 2 build, rendered as the page renders it. */
async function open(requestId: number): Promise<HTMLElement> {
  const AttachedEventsBlock = await blockOfLot('2');
  return render(await AttachedEventsBlock({ requestId })).container;
}

/** The facts of an element: each label, a glossary term's own button when it is one, and its value. */
function factsOf(element: HTMLElement): readonly (readonly [string, string])[] {
  const values = within(element).queryAllByRole('definition');
  return within(element)
    .queryAllByRole('term')
    .map((term, index): readonly [string, string] => [
      within(term).queryByRole('button')?.textContent ?? term.textContent,
      values[index]?.textContent ?? '',
    ]);
}

/** What the lines of the block show, in their order. */
function linesOf(view: HTMLElement): readonly Shown[] {
  return within(view)
    .queryAllByRole('listitem')
    .map((item) => {
      const link = within(item).getByRole('link');
      return {
        link: link.getAttribute('href'),
        text: link.textContent,
        isDismissed: within(item).queryByText('Dismissed') !== null,
        facts: factsOf(item),
        hasMention: within(item).queryByText(MENTION) !== null,
      };
    });
}

/** The line of the upcoming event `event`, `remaining` before its game. */
const upcomingLine = (
  event: EventRow,
  gameText = NOT_PLAYED_YET,
  remaining = 'in 5 h 20',
): Shown => ({
  link: `/events/${String(event.id)}`,
  text: `Media storm: ${event.description}`,
  isDismissed: false,
  facts: [
    ['Measured game', `Upcoming${gameText}`],
    ['Time remaining', remaining],
  ],
  hasMention: false,
});

/** The line of the event `event` whose game was played. */
const playedLine = (event: EventRow, gameText = PLAYED): Shown => ({
  link: `/events/${String(event.id)}`,
  text: `Media storm: ${event.description}`,
  isDismissed: false,
  facts: [['Measured game', `Played${gameText}`]],
  hasMention: true,
});

describe('the attached events block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let teamId: number;
  let opponentId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockResolvedValue({ ok: true, db });
    harness.logError.mockClear();
    await insertEventType(db);
    await db
      .insert(seasons)
      .values({ season: '2026-27', statsSource: 'sportsdataverse_espn' })
      .onConflictDoNothing();
    const [team, opponent] = await db
      .insert(teams)
      .values([
        { abbreviation: 'GHO', name: 'Gullhaven Otters' },
        { abbreviation: 'MBK', name: 'Marrow Bay Kestrels' },
      ])
      .returning({ id: teams.id });
    teamId = team?.id ?? 0;
    opponentId = opponent?.id ?? 0;
    const player = await insertUnmappedPlayer(db, { displayName: 'Elias Fenwick' });
    playerId = player.id;
    await db.insert(playerTeamChanges).values({
      playerId,
      changedAt: new Date(JOINED),
      previousTeamId: null,
      newTeamId: teamId,
      origin: 'entered',
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A game of the player's team: its start, and whether its time is to be determined. */
  type Game = Readonly<{ startsAt: EpochMs; isStartTimeTbd?: boolean }>;

  /** Stores the games of the player's team. */
  async function schedule(...ofTeam: readonly Game[]): Promise<void> {
    await db.insert(games).values(
      ofTeam.map(({ startsAt, isStartTimeTbd = false }, index) => ({
        statsSource: 'sportsdataverse_espn' as const,
        sourceGameRef: `block-${String(index + 1)}`,
        season: '2026-27',
        phase: 'regular_season' as const,
        status: 'scheduled' as const,
        scheduledStartAt: new Date(startsAt),
        isStartTimeTbd,
        gameDayOn: gameDay(startsAt),
        homeTeamId: teamId,
        awayTeamId: opponentId,
        lastFetchedAt: new Date(NOW),
        scheduleChangedAt: new Date(NOW),
      })),
    );
  }

  /** A request to do of the player born of a detection. */
  async function detectionRequest(): Promise<number> {
    const request = await insertRequest(db, { playerId, overrides: { trigger: 'detection' } });
    return request.id;
  }

  /** A detected media storm of the player, public at `referenceAt`, attached to `requestId`. */
  async function attach(
    requestId: number,
    referenceAt: EpochMs,
    overrides: Parameters<typeof insertDetectedEvent>[1]['overrides'] = {},
  ): Promise<EventRow> {
    const event = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        description: `A trade rumor, public at instant ${String(referenceAt)}.`,
        referenceAt: new Date(referenceAt),
        ...overrides,
      },
    });
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: requestId, playerEventId: event.id });
    return event;
  }

  it('[CA-BKT-11] [BKT-18] shows a request born of a detection whose measured game was played as "Played" with the mention that the backtest comes after it, and no longer as urgent', async () => {
    await schedule({ startsAt: PLAYED_GAME }, { startsAt: NEXT_GAME });
    const request = await detectionRequest();
    const event = await attach(request, BEFORE_PLAYED_GAME);

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([playedLine(event)]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
    expect(within(view).getByRole('region', { name: 'Detected events' })).toBeVisible();
  });

  it('[BKT-18] [CL-IHM-04] shows "Urgent" above the events, the upcoming one with the time remaining in the owner zone, in the order of their games', async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'Asia/Tokyo' });
    await schedule({ startsAt: PLAYED_GAME }, { startsAt: NEXT_GAME });
    const request = await detectionRequest();
    const upcoming = await attach(request, BEFORE_NEXT_GAME);
    const played = await attach(request, BEFORE_PLAYED_GAME);

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([
      playedLine(played, 'Wed 4 Nov 2026, 09:30 — Tuesday evening in the US'),
      upcomingLine(upcoming, 'Wed 11 Nov 2026, 09:30 — Tuesday evening in the US'),
    ]);
    expect(within(view).getByRole('region', { name: 'Detected events' })).toHaveTextContent(
      /^Detected events.*Urgent.*Media storm: /u,
    );
  });

  it('[BKT-18] [CL-BKT-24] shows a time to be determined as its date with "time TBD", never 00:00, and the time remaining in whole days', async () => {
    await schedule({ startsAt: TBD_GAME, isStartTimeTbd: true });
    const request = await detectionRequest();
    await attach(request, BEFORE_NEXT_GAME);

    const view = await open(request);

    expect(linesOf(view)[0]?.facts).toStrictEqual([
      ['Measured game', 'UpcomingWed 11 Nov 2026, time TBD'],
      ['Time remaining', 'tomorrow'],
    ]);
    expect(view).not.toHaveTextContent('00:00');
  });

  it('[CL-BKT-23] shows an event whose expected game is not known with "No game scheduled" and its reason, and gives the request no urgency', async () => {
    await schedule({ startsAt: PLAYED_GAME });
    const request = await detectionRequest();
    const event = await attach(request, BEFORE_NEXT_GAME);

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([
      {
        link: `/events/${String(event.id)}`,
        text: `Media storm: ${event.description}`,
        isDismissed: false,
        facts: [['Measured game', 'No game scheduled: Player without a team']],
        hasMention: false,
      },
    ]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
  });

  it('[BKT-18] shows a dismissed event as "Dismissed" with its game and its timing, and no urgency', async () => {
    await schedule({ startsAt: NEXT_GAME });
    const request = await detectionRequest();
    const event = await attach(request, BEFORE_NEXT_GAME, {
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: new Date(NOW),
    });

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([{ ...upcomingLine(event), isDismissed: true }]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
  });

  it('[BKT-18] leaves out a withdrawn event, which keeps no link to the request', async () => {
    await schedule({ startsAt: PLAYED_GAME }, { startsAt: NEXT_GAME });
    const request = await detectionRequest();
    const kept = await attach(request, BEFORE_PLAYED_GAME);
    const withdrawn = await attach(request, BEFORE_NEXT_GAME);

    // The erasure of a withdrawal, without the fingerprint, whose bytes jsdom cannot store.
    const erased = await db.transaction(async (tx) =>
      eraseEventWithScope(tx, withdrawn.id, { kind: 'restore_reapplication' }),
    );
    const view = await open(request);

    expect(erased.ok).toBe(true);
    expect(linesOf(view)).toStrictEqual([playedLine(kept)]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
  });

  it('[CA-BKT-11] [BKT-18] [CL-BKT-23] shows "Played" from the start of the expected game even while the case waits with statistics pending', async () => {
    await schedule({ startsAt: NOW });
    const request = await detectionRequest();
    const awaiting = await insertAwaitingCase(db, {
      playerId,
      overrides: {
        statusReason: 'statistics_pending',
        referenceInstantAt: new Date(BEFORE_PLAYED_GAME),
      },
    });
    const event = await attach(request, BEFORE_PLAYED_GAME, { caseId: awaiting.id });

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([playedLine(event, 'Tue 10 Nov 2026, 20:10')]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
  });

  it('[BKT-18] shows "Upcoming" and "Urgent" until the expected game starts, one minute before it', async () => {
    await schedule({ startsAt: MINUTE_AHEAD });
    const request = await detectionRequest();
    const event = await attach(request, BEFORE_NEXT_GAME);

    const view = await open(request);

    expect(linesOf(view)).toStrictEqual([
      upcomingLine(event, 'Tue 10 Nov 2026, 20:11', 'in 1 min'),
    ]);
    expect(within(view).getByText('Urgent')).toBeVisible();
  });

  it('[BKT-18] shows no "Urgent" for a canceled request, even while the game of its event is upcoming', async () => {
    await schedule({ startsAt: NEXT_GAME });
    const request = await insertRequest(db, {
      playerId,
      overrides: { trigger: 'detection', status: 'canceled', canceledAt: new Date(NOW) },
    });
    const event = await attach(request.id, BEFORE_NEXT_GAME);

    const view = await open(request.id);

    expect(linesOf(view)).toStrictEqual([upcomingLine(event)]);
    expect(within(view).queryByText('Urgent')).not.toBeInTheDocument();
  });

  it('[BKT-18] shows nothing for a request with no attached event, not even a heading', async () => {
    await schedule({ startsAt: NEXT_GAME });
    const request = await insertRequest(db, { playerId });
    await insertDetectedEvent(db, { playerId });

    const view = await open(request.id);

    expect(view).toBeEmptyDOMElement();
  });

  it('[IHM-16] shows nothing while the build serves Lot 1, and reads no database', async () => {
    const request = await detectionRequest();
    await attach(request, BEFORE_NEXT_GAME);
    const AttachedEventsBlock = await blockOfLot('1');

    await expect(AttachedEventsBlock({ requestId: request })).resolves.toBeNull();

    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-16] says in words that the events cannot be read when the database fails, and logs the cause', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await open(1);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The app cannot read his events right now: try again in a few minutes.',
    );
    expect(harness.logError).toHaveBeenCalledExactlyOnceWith(
      'The attached events of a request could not be read.',
      { cause: 'database-not-configured' },
    );
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of the detected event on the heading and of the measured game on its first line only', async () => {
    await schedule({ startsAt: PLAYED_GAME }, { startsAt: NEXT_GAME });
    const request = await detectionRequest();
    await attach(request, BEFORE_PLAYED_GAME);
    await attach(request, BEFORE_NEXT_GAME);

    const view = await open(request);

    // jsdom opens no popover: each label is a button that targets its definition.
    const [heading, measured, ...others] = within(view).getAllByRole('button');
    const headingDefinition = screen.getByText(
      'An event that the daily detection found in the press.',
    );
    const measuredDefinition = screen.getByText(
      'The first game the player played after the event became public.',
    );
    expect(others).toStrictEqual([]);
    expect(heading).toHaveAccessibleName('Detected events');
    expect(heading).toHaveAttribute('popovertarget', headingDefinition.id);
    expect(measured).toHaveAccessibleName('Measured game');
    expect(measured).toHaveAttribute('popovertarget', measuredDefinition.id);
  });

  it('[CL-IHM-08] has no accessibility violation that axe finds', async () => {
    await schedule({ startsAt: PLAYED_GAME }, { startsAt: NEXT_GAME });
    const request = await detectionRequest();
    await attach(request, BEFORE_PLAYED_GAME);
    await attach(request, BEFORE_NEXT_GAME, {
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: new Date(NOW),
    });

    const view = await open(request);

    const results = await axe.run(view, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });
});
