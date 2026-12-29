import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { and, eq, or } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { get } from '@/lib/backtests';
import {
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  games,
  importEventOutcomes,
  teamSourceRefs,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { RequestBlock, requestZoneStatement } from './request-block';

import type { RequestDetail } from '@/lib/backtests';
import type { Database, DatabaseResult } from '@/lib/db';
import type { NoNextGameReason } from '@/lib/stats-engine';
import type { PlayerRow, RequestRow } from '@/lib/testing';

// The reads of the block as they are; one test reads the request at an earlier instant.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, get: vi.fn(original.get) };
});
const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// What `notFound()` throws, so that a test sees the block give up on an address.
const NOT_FOUND = new Error('not found');
// The mark of a screen the device keeps no copy of shows nothing: here it says it is there.
vi.mock(import('@/lib/offline'), async (importOriginal) => ({
  ...(await importOriginal()),
  NotKeptOffline: () => 'Not kept offline',
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  notFound: vi.fn(() => {
    throw NOT_FOUND;
  }),
}));

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th (the league's
// README), and the next game of team 1 is on 10 November, which the tests start at 01:30
// on 11 November in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
// The day before that game, and 00:00 US Eastern time on 10 November, the deemed start of
// a game whose time is to be determined.
const DAY_BEFORE = toEpochMs(Date.UTC(2026, 10, 9, 17));
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 5));
const AFTER_DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 12));
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The labels of the reasons why no game is scheduled, as the statistics screens write them.
const OFFSEASON = 'Offseason';
const TEAM_ELIMINATED = 'Team eliminated';
const NOT_PUBLISHED = 'Schedule not published';

/** `detail` as the schedule would read it with no game scheduled, for `reason`. */
function withoutGame(detail: RequestDetail | null, reason: NoNextGameReason): RequestDetail | null {
  return detail === null ? null : { ...detail, deadline: { kind: 'no_game_scheduled', reason } };
}

type Fact = readonly [string | null, string | null];

/**
 * The facts of the page, each as its label and the text of its value, in their order: the
 * label alone of a glossary term, without its definition.
 */
function facts(): readonly Fact[] {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index): Fact => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

/** A database of the test's own, which `getDb()` gives the block, read at `at`. */
async function served(at = NOW): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(installFakeClock(fixedClock(at)));
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  await insertEventType(database.db);
  return database.db;
}

/** The team of the league that the source names `ref`. */
async function teamOf(db: Database, ref: string): Promise<number> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  return team?.id ?? 0;
}

/**
 * The league's two seasons and a request to do for the player of team 1, whose next game,
 * on 10 November, starts at `start`, its time to be determined or not.
 */
async function leagueRequest(
  db: Database,
  start = TIP_OFF,
  isStartTimeTbd = false,
): Promise<Readonly<{ player: PlayerRow; request: RequestRow }>> {
  await insertLeagueSeason(db, '2025-26');
  await insertLeagueSeason(db, '2026-27');
  const teamId = await teamOf(db, '1');
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  await db
    .update(games)
    .set({ scheduledStartAt: new Date(start), isStartTimeTbd })
    .where(and(eq(games.gameDayOn, '2026-11-10'), ofTeam));
  const player = await insertPlayer(db, { overrides: { currentTeamId: teamId } });
  return { player, request: await insertRequest(db, { playerId: player.id }) };
}

/** Renders the block of `requestId`. */
async function shown(requestId: number) {
  return render(await RequestBlock({ requestId }));
}

describe('the request block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-27] shows the player, the trigger, the kind, the status and the deadline in full with its time remaining', async () => {
    const db = await served();
    const { player, request } = await leagueRequest(db);

    const { container } = await shown(request.id);

    expect(facts()).toStrictEqual([
      ['Player', player.displayName],
      ['Reference', request.reference],
      ['Trigger', 'Requested by you'],
      ['Kind', 'Initial request'],
      ['Status', 'To do'],
      ['Deadline', 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US'],
      ['Time remaining', 'in 2 days'],
    ]);
    expect(screen.getByRole('link', { name: player.displayName })).toHaveAttribute(
      'href',
      `/players/${player.id}`,
    );
    await expect(requestZoneStatement()).resolves.toBe('Times in Paris time');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[IHM-27] [CL-BKT-24] shows a game whose time is to be determined with its date, never 00:00, and the whole days left', async () => {
    const db = await served(DAY_BEFORE);
    const { request } = await leagueRequest(db, DEEMED_START, true);

    await shown(request.id);

    expect(facts().slice(-2)).toStrictEqual([
      ['Deadline', 'Tuesday 10 November 2026, time TBD'],
      ['Time remaining', 'tomorrow'],
    ]);
  });

  it('[IHM-27] [CL-BKT-24] shows no time remaining for a game that started after the schedule was read', async () => {
    const db = await served(AFTER_DEEMED_START);
    const { request } = await leagueRequest(db, DEEMED_START, true);
    // The schedule read the day before, when the game was still the next one: the call
    // inside runs the read itself, once this answer is spent.
    vi.mocked(get).mockImplementationOnce(async (database, id) => get(database, id, DAY_BEFORE));

    await shown(request.id);

    expect(facts().at(-1)).toStrictEqual(['Deadline', 'Tuesday 10 November 2026, time TBD']);
  });

  it('[IHM-27] [STA-26] moves the deadline to the next game once the game has started', async () => {
    const db = await served(AFTER_DEEMED_START);
    const { request } = await leagueRequest(db, DEEMED_START, true);

    await shown(request.id);

    expect(facts().at(-1)).toStrictEqual(['Time remaining', 'in 3 days']);
  });

  it('[IHM-27] [STA-26] shows no game scheduled with its reason', async () => {
    const db = await served();
    await insertLeagueSeason(db, '2026-27');
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });

    await shown(request.id);

    expect(facts().at(-1)).toStrictEqual(['Deadline', 'No game scheduled: Player without a team']);
  });

  it.each([
    ['offseason', OFFSEASON],
    ['team_eliminated', TEAM_ELIMINATED],
    ['schedule_not_published', NOT_PUBLISHED],
  ] as const)(
    '[IHM-27] [STA-26] names the reason %s why no game is scheduled',
    async (reason, text) => {
      const db = await served();
      const player = await insertPlayer(db);
      const request = await insertRequest(db, { playerId: player.id });
      // The reading of the schedule gives the reason; the block only names it.
      vi.mocked(get).mockImplementationOnce(async (database, id, at) => {
        return withoutGame(await get(database, id, at), reason);
      });

      await shown(request.id);

      expect(facts().at(-1)).toStrictEqual(['Deadline', `No game scheduled: ${text}`]);
    },
  );

  it('[IHM-27] [CL-STA-28] says that the deadline is not known yet while the schedule of the season is not read, never that no game is scheduled', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });

    await shown(request.id);

    expect(facts().at(-1)).toStrictEqual([
      'Deadline',
      'Not known yet: the schedule of the season is not read. It shows after the next statistics update.',
    ]);
  });

  it('[IHM-27] says that the deadline is not known when the schedule finds no player, never that no game is scheduled', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });
    // The player went between the read of the request and the read of the schedule.
    vi.mocked(get).mockImplementationOnce(async (database, id, at) => {
      const detail = await get(database, id, at);
      return detail === null ? null : { ...detail, deadline: { kind: 'player_not_found' } };
    });

    await shown(request.id);

    expect(facts().at(-1)).toStrictEqual([
      'Deadline',
      'Not known: the player of this request could not be found. Reload the screen to see the request as it stands.',
    ]);
  });

  it('[IHM-15] renders the label of the player as the glossary term that opens its definition', async () => {
    const db = await served();
    const { request } = await leagueRequest(db);

    await shown(request.id);

    const button = screen.getByRole('button', { name: 'Player' });
    const opened = screen.getByText('An NBA player you put on the follow list.', { exact: true });
    expect(button).toHaveAttribute('popovertarget', opened.id);
  });

  it('[IHM-27] [CL-BKT-05] [TAX-23] lists the requested types with their periods, flags an earlier sheet version, and calls for Update', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
    await insertEventType(db, { id: 'trade-rumor', name: 'Trade rumor' });
    const request = await insertRequest(db, {
      playerId: player.id,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-11-08' },
        { eventTypeId: 'public-feud', startOn: '2023-10-24', endOn: '2026-11-08' },
        { eventTypeId: 'trade-rumor', startOn: '2023-10-24', endOn: '2026-11-08' },
      ],
    });
    await db
      .update(backtestRequestTypes)
      .set({ periodStartOn: null })
      .where(eq(backtestRequestTypes.eventTypeId, 'public-feud'));
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.eventTypeId, 'trade-rumor'));
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: 'narrows',
      isBroadening: false,
      content: { name: 'Media storm' },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, MEDIA_STORM));

    await shown(request.id);

    expect(
      screen
        .getAllByRole('listitem')
        .slice(0, 2)
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Media stormPrompt uses an earlier sheet versionFrom Tue 24 Oct 2023 to Sun 8 Nov 2026',
      'Public feudFrom his first NBA game to Sun 8 Nov 2026',
    ]);
    expect(screen.queryByText('Trade rumor')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'This prompt uses an earlier version of a type sheet. Update the request before copying it.',
      ),
    ).toBeVisible();
  });

  it('[IHM-17] leads from the name of each requested type to its sheet', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
    const period = { startOn: '2023-10-24', endOn: '2026-11-08' };
    const request = await insertRequest(db, {
      playerId: player.id,
      types: [
        { eventTypeId: MEDIA_STORM, ...period },
        { eventTypeId: 'public-feud', ...period },
      ],
    });

    await shown(request.id);

    expect(screen.getByRole('link', { name: 'Media storm' })).toHaveAttribute(
      'href',
      '/types/media-storm',
    );
    expect(screen.getByRole('link', { name: 'Public feud' })).toHaveAttribute(
      'href',
      '/types/public-feud',
    );
  });

  it('[IHM-27] gives the four steps of the research, and Paste result', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });

    await shown(request.id);

    expect(screen.getByRole('heading', { name: 'How to run the research' })).toBeVisible();
    expect(
      screen
        .getAllByRole('listitem')
        .slice(1)
        .map((step) => step.textContent),
    ).toStrictEqual([
      'Copy the prompt.',
      'Paste it into the research AI and start a deep research.',
      'Copy the whole answer.',
      'Come back to this request and paste it with Paste result.',
    ]);
    expect(screen.getByRole('link', { name: 'Paste result' })).toHaveAttribute(
      'href',
      `/backtests/${String(request.id)}/import`,
    );
    expect(
      ['Update', 'Reduce', 'Cancel request'].map(
        (name) => screen.queryAllByRole('button', { name }).length,
      ),
    ).toStrictEqual([1, 1, 1]);
    expect(screen.queryByText('Not kept offline')).not.toBeInTheDocument();
  });

  it('[IHM-27] [BKT-14] [CL-IHM-15] shows when and why a request was canceled, Paste result still, and no action nor copy kept offline', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, {
      playerId: player.id,
      overrides: {
        status: 'canceled',
        canceledAt: new Date(NOW),
        cancellationReasonText: 'Research done by hand.',
      },
    });

    await shown(request.id);

    expect(facts().slice(4)).toStrictEqual([
      ['Status', 'Canceled'],
      ['Canceled on', 'Sunday 8 November 2026, 18:00 Paris time'],
      ['Reason', 'Research done by hand.'],
    ]);
    expect(screen.getByRole('link', { name: 'Paste result' })).toBeInTheDocument();
    // No action: the one button is the glossary term of the player's label.
    expect(screen.queryAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Player',
    ]);
    expect(screen.getByText('Not kept offline')).toBeInTheDocument();
  });

  it.each([
    ['player_withdrawn', 'Player withdrawn'],
    [null, 'No reason given'],
  ] as const)(
    '[BKT-14] names the reason %s of a cancellation without words of the owner',
    async (code, text) => {
      const db = await served();
      const player = await insertPlayer(db);
      const request = await insertRequest(db, {
        playerId: player.id,
        overrides: { status: 'canceled', canceledAt: new Date(NOW), cancellationReasonCode: code },
      });

      await shown(request.id);

      expect(facts().at(-1)).toStrictEqual(['Reason', text]);
    },
  );

  it('[IHM-27] [IMP-24] shows the remaining refusals of the last import, and no action for an imported request', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });
    const saved = await insertImport(db, { request });
    await db.insert(importEventOutcomes).values([
      { importId: saved.id, outcome: 'refused', position: 3, reason: 'type_missing' },
      {
        importId: saved.id,
        outcome: 'refused',
        position: 5,
        eventTypeAsRead: 'media-storm',
        dateAsRead: '2024-13-01',
        reason: 'public_date_malformed',
      },
    ]);

    await shown(request.id);

    expect(facts().slice(4)).toStrictEqual([
      ['Status', 'Imported'],
      ['Event 3 (not provided, not provided)', 'Type missing'],
      ['Event 5 (media-storm, 2024-13-01)', 'Public date not in an accepted form'],
    ]);
    expect(screen.getByRole('button', { name: 'Remaining refusals' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument();
    expect(screen.getByText('Not kept offline')).toBeInTheDocument();
  });

  it('[IHM-27] links the trigger to the type whose validation created the request', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, {
      playerId: player.id,
      overrides: { trigger: 'type_validated', triggerEventTypeId: MEDIA_STORM },
    });

    await shown(request.id);

    expect(facts()[2]).toStrictEqual(['Trigger', 'Type validatedMedia storm']);
    // The trigger's link first, then that of the requested type of the same name.
    expect(
      screen.getAllByRole('link', { name: 'Media storm' }).map((link) => link.getAttribute('href')),
    ).toStrictEqual(['/types/media-storm', '/types/media-storm']);
  });

  it('[IHM-27] links the trigger to the request whose incomplete import created the request', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const first = await insertRequest(db, { playerId: player.id });
    const saved = await insertImport(db, { request: first });
    const request = await insertRequest(db, {
      playerId: player.id,
      overrides: { kind: 'supplement', trigger: 'incomplete_import', triggerImportId: saved.id },
    });

    await shown(request.id);

    expect(facts().slice(2, 4)).toStrictEqual([
      ['Trigger', `Incomplete import${first.reference}`],
      ['Kind', 'Supplementary request'],
    ]);
    expect(screen.getByRole('link', { name: first.reference })).toHaveAttribute(
      'href',
      `/backtests/${String(first.id)}`,
    );
  });

  it('[IHM-27] names the trigger alone when the import is not one of the player', async () => {
    const db = await served();
    const other = await insertPlayer(db, { source: 'p02' });
    const saved = await insertImport(db, {
      request: await insertRequest(db, { playerId: other.id }),
    });
    const player = await insertPlayer(db);
    const request = await insertRequest(db, {
      playerId: player.id,
      overrides: { trigger: 'incomplete_import', triggerImportId: saved.id },
    });

    await shown(request.id);

    expect(facts()[2]).toStrictEqual(['Trigger', 'Incomplete import']);
  });

  it('fails, for the error screen, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(RequestBlock({ requestId: 1 })).rejects.toThrow(
      'The request page cannot reach the database: database-not-configured.',
    );
  });

  it('[CL-IHM-19] gives up on a request that does not exist', async () => {
    const db = await served();
    const player = await insertPlayer(db);
    const request = await insertRequest(db, { playerId: player.id });

    await expect(RequestBlock({ requestId: request.id + 1 })).rejects.toBe(NOT_FOUND);
    expect(notFound).toHaveBeenCalledOnce();
  });
});
