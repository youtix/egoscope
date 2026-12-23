import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, cases, createTestDatabase, games } from '@/lib/db';
import { logger } from '@/lib/log';
import { getProfile } from '@/lib/sensitivity';
import { modify } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertValidCase,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { ReviewList } from './review-list';

import type { Database, getDb } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// The rows' choices are proven by the rows' own test and the action's: here they never act.
vi.mock(import('./actions'), () => ({ reviewEvent: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
// The address of any event's page, and any reference date.
const AN_EVENT_PAGE: unknown = expect.stringMatching(/^\/events\/\d+$/u);
const A_DATE: unknown = expect.any(String);
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const DAY_MS = 86_400_000;
const MEASURED_SEASON = '2024-25';
// The ten events of CA-TAX-12, each in a valid case of its own.
const TEN = 10;
const FEUD = 'locker-room-feud';
const TATTOO = 'tattoo-reveal';
const SPLIT = 'trade-saga';
// Wednesday 18 November 2026, 00:30 UTC: 01:30 in Paris.
const INSTANT = new Date(Date.UTC(2026, 10, 18, 0, 30));
// What the list says of the events of each mark.
const REQUALIFY_INTRODUCTION =
  'The sheet of this type changed: judge each of these events against its version in force, and keep it, give it another validated type or erase it.';
const DISTRIBUTE_INTRODUCTION =
  'This type was split: give each of its events one of the new types, or erase it if it fits none.';
// The sheet of the media storm as `modify` receives it from its edit screen.
const NARROWER_SHEET = {
  name: 'Media storm',
  definition: 'Wide coverage of one player by the national press within one day.',
  inclusionCriteria: 'Three national outlets or more write about the player within one day.',
  exclusionCriteria: 'Coverage of a game alone.',
  datingRule: 'The day of the first article.',
  genericExample: 'Every national outlet writes about a player on the same day.',
  documentationDifficulty: 'medium',
  cautionNotes: 'Count each outlet once.',
  coverageThreshold: { outlets: 3, days: 1 },
} as const;

/** The violations of the WCAG 2.2 A and AA rules that axe finds in the rendered page (CL-IHM-08). */
async function violationsOfPage(): Promise<axe.Result[]> {
  const { violations } = await axe.run(document.body, WCAG_22_AA);
  return violations;
}

/** The rows of the list, one per event, each a list item of the list of events. */
function rows(): HTMLElement[] {
  return within(screen.getByRole('list')).getAllByRole('listitem');
}

/** What a row shows: its player, its mark, its facts, its description and the address of its event. */
function shownRow(row: HTMLElement) {
  return {
    player: within(row).getByRole('heading', { level: 2 }).textContent,
    mark: ['To requalify', 'To distribute'].filter(
      (mark) => within(row).queryByText(mark) !== null,
    ),
    facts: within(row)
      .getAllByRole('definition')
      .map((fact) => fact.textContent),
    link: within(row).getByRole('link', { name: 'Read the event' }).getAttribute('href'),
  };
}

/** What the list says of its events: the introduction of each mark, and the zone of its instants. */
function introduction(): string[] {
  const texts = [REQUALIFY_INTRODUCTION, DISTRIBUTE_INTRODUCTION, 'Times in Paris time'];
  return texts.filter((text) => screen.queryByText(text) !== null);
}

/** The texts of the options of the field `name`. */
function optionsOf(name: string): string[] {
  return within(screen.getByRole('combobox', { name }))
    .getAllByRole('option')
    .map((option) => option.textContent);
}

describe('the list of the events to review', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let originImportId: number;
  let playerId: string;
  let playerName: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertLeagueSeason(db, MEASURED_SEASON);
    const player = await insertPlayer(db, { source: 'p01' });
    playerId = player.id;
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    originImportId = imported.id;
    playerName = player.displayName;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A historical media storm of the player, marked `mark`, with `overrides`. */
  const marked = async (
    mark: 'to_requalify' | 'to_distribute' | null,
    overrides: Parameters<typeof insertHistoricalEvent>[1]['overrides'] = {},
  ) =>
    insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: { typeLinkMark: mark, ...overrides },
    });

  /** The trade saga, withdrawn as split into the types that name it. */
  const insertSplitType = async () =>
    insertEventType(db, {
      id: SPLIT,
      name: 'Trade saga',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });

  /** Ten valid cases of the media storm, each holding a historical event, and his profile (CA-TAX-12). */
  async function tenValidCases(): Promise<void> {
    await insertBoxScores(db, { playerId, source: 'p01', season: MEASURED_SEASON });
    const measured = await db
      .select({ id: games.id, tipOff: games.scheduledStartAt })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, playerId), eq(games.season, MEASURED_SEASON)))
      .orderBy(asc(games.scheduledStartAt))
      .limit(TEN);
    for (const game of measured) {
      const eventOn = gameDay(toEpochMs(game.tipOff.getTime() - DAY_MS));
      const validCase = await insertValidCase(db, { playerId, measuredGameId: game.id, eventOn });
      await marked(null, { referenceDateOn: eventOn, caseId: validCase.id });
    }
    await insertProfile(db, { playerId });
  }

  it('[CA-TAX-12] [TAX-25] [SEN-46] after a substantive narrowing of a type with ten events, lists the ten to requalify, which still count and which its profile reports on an earlier version', async () => {
    await tenValidCases();
    const narrowed = await db.transaction(async (tx) =>
      modify(tx, MEDIA_STORM, {
        sheet: NARROWER_SHEET,
        qualification: { kind: 'substantive', scope: 'narrows' },
        reason: 'Only the national press counts.',
        expectedVersion: 1,
      }),
    );
    expect(narrowed.ok).toBe(true);

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(rows().map((row) => shownRow(row))).toStrictEqual(
      Array.from({ length: TEN }, () => ({
        player: playerName,
        mark: ['To requalify'],
        facts: [A_DATE, '1'],
        link: AN_EVENT_PAGE,
      })),
    );
    const statuses = await db.select({ status: cases.status }).from(cases);
    const profile = await getProfile(db, { playerId, eventTypeId: MEDIA_STORM });
    expect({
      statuses,
      earlierVersionCaseCount: profile?.earlierVersionCaseCount,
      validCount: profile?.values.tally.validCount,
    }).toStrictEqual({
      statuses: Array.from({ length: TEN }, () => ({ status: 'measured' })),
      earlierVersionCaseCount: TEN,
      validCount: TEN,
    });
  });

  it('[TAX-25] [CL-IHM-04] shows each event with its player, reference date, version and description, its instant in the zone of the display', async () => {
    await marked('to_requalify', { description: 'Every outlet writes about his trade request.' });
    await marked('to_requalify', {
      referenceAt: INSTANT,
      referenceOffsetMinutes: 60,
      referenceDatePrecision: 'exact',
    });
    await marked(null);

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(rows().map((row) => shownRow(row))).toStrictEqual([
      {
        player: playerName,
        mark: ['To requalify'],
        facts: ['Wed 20 Nov 2024', '1'],
        link: AN_EVENT_PAGE,
      },
      {
        player: playerName,
        mark: ['To requalify'],
        facts: ['Wed 18 Nov 2026, 01:30', '1'],
        link: AN_EVENT_PAGE,
      },
    ]);
    expect(screen.getByText('Every outlet writes about his trade request.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Media storm' })).toHaveAttribute(
      'href',
      '/types/media-storm',
    );
    expect(introduction()).toStrictEqual([REQUALIFY_INTRODUCTION, 'Times in Paris time']);
    await expect(violationsOfPage()).resolves.toStrictEqual([]);
  });

  it('[IHM-15] opens the definition of the sheet version on the first row alone', async () => {
    await marked('to_requalify');
    await marked('to_requalify');

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(
      rows().map((row) => within(row).queryAllByRole('button', { name: 'Sheet version' }).length),
    ).toStrictEqual([1, 0]);
  });

  it('[CL-IHM-04] writes an instant in the zone that the owner displays, and names that zone', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await marked('to_requalify', {
      referenceAt: INSTANT,
      referenceOffsetMinutes: 60,
      referenceDatePrecision: 'exact',
    });

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(rows().map((row) => shownRow(row).facts)).toStrictEqual([
      ['Tue 17 Nov 2026, 19:30', '1'],
    ]);
    expect(screen.getByText('Times in New York time')).toBeInTheDocument();
  });

  it('[TAX-25] leaves out the events of another type', async () => {
    await insertEventType(db, { id: FEUD, name: 'Locker room feud' });
    await marked('to_requalify', { eventTypeId: FEUD, sheetEventTypeId: FEUD });
    const own = await marked('to_requalify');

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(rows().map((row) => shownRow(row).link)).toStrictEqual([`/events/${String(own.id)}`]);
  });

  it('[TAX-25] [CL-TAX-20] offers as reassignment targets the other validated research types alone', async () => {
    await insertEventType(db, { id: FEUD, name: 'Locker room feud' });
    await insertEventType(db, { id: TATTOO, name: 'Tattoo reveal', status: 'proposed' });
    await insertCalendarType(db);
    await marked('to_requalify');

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(optionsOf('Validated type')).toStrictEqual(['Choose a type', 'Locker room feud']);
  });

  it('[TAX-25] offers no reassignment when no other validated research type exists, and says why', async () => {
    await marked('to_requalify');

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'conforms',
    ]);
  });

  it('[TAX-29] [CL-TAX-22] [CL-TAX-08] offers an event of a split type the types of the split, and names the sheet of another type', async () => {
    await insertSplitType();
    await insertEventType(db, { id: FEUD, name: 'Locker room feud', splitFromTypeId: SPLIT });
    await insertEventType(db, { id: TATTOO, name: 'Tattoo reveal', splitFromTypeId: SPLIT });
    await marked('to_distribute', {
      eventTypeId: SPLIT,
      sheetEventTypeId: MEDIA_STORM,
      description: 'Every outlet writes about his trade.',
    });

    render(await ReviewList({ typeId: SPLIT }));

    expect(rows().map((row) => shownRow(row))).toStrictEqual([
      {
        player: playerName,
        mark: ['To distribute'],
        facts: ['Wed 20 Nov 2024', '1, sheet of Media storm'],
        link: AN_EVENT_PAGE,
      },
    ]);
    expect(optionsOf('New type')).toStrictEqual([
      'Choose a type',
      'Locker room feud',
      'Tattoo reveal',
    ]);
    expect(introduction()).toStrictEqual([DISTRIBUTE_INTRODUCTION]);
    await expect(violationsOfPage()).resolves.toStrictEqual([]);
  });

  it('[TAX-29] [CL-TAX-22] offers the survivor of a type of the split that a later merge absorbed', async () => {
    await insertSplitType();
    await insertEventType(db, { id: FEUD, name: 'Locker room feud', splitFromTypeId: SPLIT });
    await insertEventType(db, {
      id: TATTOO,
      name: 'Tattoo reveal',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: MEDIA_STORM,
      splitFromTypeId: SPLIT,
    });
    await marked('to_distribute', { eventTypeId: SPLIT, sheetEventTypeId: SPLIT });

    render(await ReviewList({ typeId: SPLIT }));

    expect(new Set(optionsOf('New type'))).toStrictEqual(
      new Set(['Choose a type', 'Locker room feud', 'Media storm']),
    );
  });

  it('[TAX-29] says how to get a type back when no type of the split is validated any more', async () => {
    await insertSplitType();
    for (const [id, name] of [
      [FEUD, 'Locker room feud'],
      [TATTOO, 'Tattoo reveal'],
    ] as const) {
      await insertEventType(db, {
        id,
        name,
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too few cases.',
        splitFromTypeId: SPLIT,
      });
    }
    await marked('to_distribute', { eventTypeId: SPLIT, sheetEventTypeId: SPLIT });

    render(await ReviewList({ typeId: SPLIT }));

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    const give = screen.getByRole('button', { name: 'Give the event this type' });
    expect(give).toBeDisabled();
    expect(give).toHaveAccessibleDescription(
      'None of the types that this type was split into is validated any more: reactivate one of them from its type sheet to give it the event.',
    );
    expect(screen.getByRole('button', { name: 'Erase the event' })).toBeEnabled();
    await expect(violationsOfPage()).resolves.toStrictEqual([]);
  });

  it('[IHM-56] says why the list is empty and leads to the type sheet', async () => {
    await marked(null);

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(screen.getByRole('heading', { name: 'No events to review' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the type sheet' })).toHaveAttribute(
      'href',
      '/types/media-storm',
    );
    await expect(violationsOfPage()).resolves.toStrictEqual([]);
  });

  it('answers a type that does not exist with the missing page', async () => {
    await expect(ReviewList({ typeId: 'no-such-type' })).rejects.toHaveProperty(
      'digest',
      NOT_FOUND,
    );
  });

  it('says in words that the list cannot be read when the database fails, and logs it', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    render(await ReviewList({ typeId: MEDIA_STORM }));

    expect(
      screen.getByText(
        'The events to review cannot be read right now: try again in a few minutes.',
      ),
    ).toBeInTheDocument();
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'The events to review could not be read.',
      {
        cause: 'database-not-configured',
      },
    );
  });
});
