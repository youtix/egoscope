import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { and, eq, or } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  backtestRequestEvents,
  caseReviewFlags,
  createTestDatabase,
  followedPlayers,
  games,
  incidents,
  mappingCandidates,
  playerIndicators,
  statsSourceMappings,
  teamSourceRefs,
} from '@/lib/db';
import { refreshPendingCandidates, storeDirectory } from '@/lib/games';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertUnmappedPlayer,
  profiledPlayer,
  requestToDo,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';
import { todoCount, todoList } from '@/lib/todo';
import { definition } from '@/lib/wording';

import { TodoListBlock } from './todo-list';

import type { Database, getDb } from '@/lib/db';
import type * as Todo from '@/lib/todo';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/todo'), async (importOriginal) => {
  const todo = await importOriginal();
  return { ...todo, todoList: vi.fn(todo.todoList) };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Home on Tuesday 24 November 2026 at 08:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 24, 7));
const HOUR = 3_600_000;
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const MEASURED_SEASON = '2024-25';
const DIRECTORY_SEASON = '2025-26';
const CALL_WINDOW_MS = 60_000;
// The team games missed that make a prolonged absence by default (JOU-22).
const GAMES_MISSED = 10;
// A team that no season of the directory holds, which a stored candidate may still list.
const UNKNOWN_TEAM_ID = 999;
const SECTIONS = [
  'Backtest requests to do',
  'Proposed supplementary requests',
  'Incidents',
  'Players',
  'Proposed types',
  'Events and cases to review',
];

/** A database of the test's own, which the block and its actions reach through `getDb()`, and an open session. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  return database.db;
}

/** The block as Home renders it now. */
async function shown() {
  return render(await TodoListBlock());
}

/**
 * The headings of the sections, in the order shown, each by its words: those of the button
 * of a glossary term, whose definition the heading holds too, or its text.
 */
const sectionHeadings = () =>
  screen
    .getAllByRole('heading', { level: 3 })
    .map((heading) => within(heading).queryByRole('button')?.textContent ?? heading.textContent);

/** The headings of the sections whose words open a definition. */
const headingsWithTerm = () =>
  screen
    .getAllByRole('heading', { level: 3 })
    .flatMap((heading) => within(heading).queryAllByRole('button'))
    .map((button) => button.textContent);

/** The section of the list whose heading is `heading`. */
const sectionOf = (heading: string) => screen.getByRole('region', { name: heading });

/** The items of the section under `heading`, each by its text, nested ones included. */
const itemsOf = (heading: string): readonly (string | null)[] =>
  within(sectionOf(heading))
    .queryAllByRole('listitem')
    .map((item) => item.textContent);

/** The links of the section under `heading`, each by its text and its address. */
const linksOf = (heading: string) =>
  within(sectionOf(heading))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);

/** Opens an incident `hoursAgo` hours before `AT`. */
async function openIncident(db: Database, hoursAgo: number): Promise<number> {
  const [row] = await db
    .insert(incidents)
    .values({
      kind: 'backup_failed',
      causeKey: 'storage',
      openedAt: new Date(AT - hoursAgo * HOUR),
    })
    .returning({ id: incidents.id });
  return row?.id ?? 0;
}

/** Stores that `playerId` missed ten team games in a row: the list suggests pausing him. */
async function absent(db: Database, playerId: string): Promise<void> {
  await db.insert(playerIndicators).values({
    playerId,
    indicatorSeason: MEASURED_SEASON,
    gamesPlayedThisSeason: 0,
    consecutiveTeamGamesMissed: GAMES_MISSED,
    lastGamePlayedId: null,
    computedAt: new Date(AT),
  });
}

/** A world in which every section holds an item, and the ids that the links lead to. */
async function everySection(db: Database) {
  const world = await profiledPlayer(db);
  const waiting = await requestToDo(db);
  // Validated after the profiled player's import: proposed to him as a supplement.
  await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
  await openIncident(db, 30);
  const unmapped = await insertUnmappedPlayer(db, { displayName: 'Zeno Quarry' });
  await absent(db, waiting.player.id);
  await insertEventType(db, {
    id: 'tattoo-reveal',
    name: 'Tattoo reveal',
    status: 'proposed',
    origin: 'exploration',
    createdAt: new Date(AT - 3 * HOUR),
  });
  await insertHistoricalEvent(db, {
    playerId: world.player.id,
    originImportId: world.imported.id,
    overrides: { typeLinkMark: 'to_requalify' },
  });
  const flagged = world.cases[0];
  await db.insert(caseReviewFlags).values({
    caseId: flagged?.id ?? 0,
    flag: 'ejection',
    measuredGameId: flagged?.measuredGameId ?? 0,
    raisedAt: new Date(AT - HOUR),
  });
  return { world, waiting, unmapped, caseId: flagged?.id ?? 0 };
}

/** Makes the block read the to-do list that a build of Lot 2 gives, which reads its lot when it loads. */
async function serveLot2List(): Promise<void> {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', '2');
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_home');
  const lot2 = await vi.importActual<typeof Todo>('@/lib/todo');
  vi.mocked(todoList).mockImplementationOnce(async (db) => lot2.todoList(db));
}

/**
 * A request to do born of a detection for `source`, on the league's team `team`, whose game
 * of 10 November starts in `hours` instead, with two attached events; gives the addresses of
 * the request and of its events.
 */
async function detectionRequest(
  db: Database,
  { source, team, hours }: Readonly<{ source: 'p01' | 'p03'; team: string; hours: number }>,
): Promise<readonly string[]> {
  const [ref] = await db
    .select()
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, team));
  const teamId = ref?.teamId ?? 0;
  const startAt = toEpochMs(AT + hours * HOUR);
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  await db
    .update(games)
    .set({ scheduledStartAt: new Date(startAt), gameDayOn: gameDay(startAt) })
    .where(and(eq(games.gameDayOn, '2026-11-10'), ofTeam));
  const player = await insertPlayer(db, { source, overrides: { currentTeamId: teamId } });
  await insertBoxScores(db, { playerId: player.id, source, season: '2026-27' });
  const request = await insertRequest(db, {
    playerId: player.id,
    overrides: { trigger: 'detection', createdAt: new Date(AT - hours * HOUR) },
  });
  const addresses = [`/backtests/${String(request.id)}`];
  for (const age of [2, 1]) {
    const event = await insertDetectedEvent(db, {
      playerId: player.id,
      overrides: { referenceAt: new Date(AT - age * HOUR) },
    });
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: request.id, playerEventId: event.id });
    addresses.push(`/events/${String(event.id)}`);
  }
  return addresses;
}

/** The requests of CA-IHM-04, a manual one, the oldest, and two born of a detection: their addresses. */
async function threeRequests(db: Database) {
  await insertLeagueSeason(db, '2026-27');
  await insertEventType(db);
  const player = await insertPlayer(db, { source: 'p04' });
  const manual = await insertRequest(db, {
    playerId: player.id,
    overrides: { createdAt: new Date(AT - 90 * HOUR) },
  });
  return {
    manual: [`/backtests/${String(manual.id)}`],
    in30Hours: await detectionRequest(db, { source: 'p01', team: '1', hours: 30 }),
    in6Hours: await detectionRequest(db, { source: 'p03', team: '4', hours: 6 }),
  };
}

/** Stores the directory of 2025-26 as the fake statistics source serves it. */
async function storeSourceDirectory(db: Database): Promise<void> {
  const outcome = await createFakeStatsSource().getSeasonPlayers(
    { deadline: toEpochMs(AT + CALL_WINDOW_MS), signal: new AbortController().signal },
    { season: DIRECTORY_SEASON, knownVersion: null },
  );
  if (!outcome.ok || outcome.value.kind !== 'read') {
    throw new Error('The fake source did not answer.');
  }
  const { data } = outcome.value;
  await db.transaction(async (tx) =>
    storeDirectory(tx, { season: DIRECTORY_SEASON, entries: data }),
  );
}

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('the to-do list of Home', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-20] shows the six sections in their fixed order, each item a link to its screen, as many items as the list counts', async () => {
    const db = await servedDatabase();
    const { world, waiting, unmapped, caseId } = await everySection(db);

    const { container } = await shown();

    // Only the heading of the players section opens a definition (CL-IHM-26).
    expect({ headings: sectionHeadings(), withTerm: headingsWithTerm() }).toStrictEqual({
      headings: SECTIONS,
      withTerm: ['Players'],
    });
    expect(SECTIONS.map((heading) => linksOf(heading))).toStrictEqual([
      [['Soren Vail', `/backtests/${String(waiting.request.id)}`]],
      [['Ansel Varga', `/players/${world.player.id}`]],
      [['Backup failed', '/status']],
      [
        ['Add a player', '/players/new'],
        ['Zeno Quarry', `/players/${unmapped.id}/edit`],
        ['Suggest pausing Soren Vail', `/players/${waiting.player.id}`],
      ],
      [['Tattoo reveal', '/types/tattoo-reveal']],
      [
        ['To requalify: an event of Ansel Varga (Media storm)', '/types/media-storm/review-events'],
        [
          'Ejected during the game: a case of Ansel Varga (Media storm)',
          `/cases/${String(caseId)}`,
        ],
      ],
    ]);
    // The count of the navigation entry: as many as the items shown.
    expect({
      shown: screen.getAllByRole('listitem').length,
      counted: await todoCount(db),
    }).toStrictEqual({ shown: 9, counted: 9 });
    expect(screen.queryByText('Nothing to do right now')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] [CL-IHM-04] writes each item with its facts, its dates in the short form in the zone of the owner', async () => {
    const db = await servedDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await everySection(db);

    await shown();

    // One item and no hidden incident: no count of hidden incidents.
    expect(sectionOf('Incidents')).toHaveTextContent(
      /^IncidentsBackup failedSince Sun 22 Nov 2026, 20:00Your data has no recent backup\.Hide$/u,
    );
    expect(itemsOf('Players')).toStrictEqual([
      'You follow 3 active players, fewer than the indicative minimum of 20. Up to 30 can be active.Add a player',
      'Zeno QuarryMapping to establishNo candidate found yet',
      'Suggest pausing Soren VailNot now',
    ]);
    expect(itemsOf('Proposed types')).toStrictEqual([
      'Tattoo revealExplorationProposed on Mon 23 Nov 2026, 23:00',
    ]);
    expect(itemsOf('Events and cases to review')).toStrictEqual([
      'To requalify: an event of Ansel Varga (Media storm)Reference dateWed 20 Nov 2024',
      'Ejected during the game: a case of Ansel Varga (Media storm)Game of Tue 22 Oct 2024',
    ]);
    expect(itemsOf('Backtest requests to do')[0]).toContain('Prompt copied');
  });

  it('[CA-IHM-04] [IHM-20] [CL-IHM-26] shows the requests in the order of the Lot 2 list, 6 h, 30 h, then the manual one, only the first with its deadline soon, and defines the measured game once', async () => {
    const db = await servedDatabase();
    const { manual, in30Hours, in6Hours } = await threeRequests(db);
    await serveLot2List();

    const { container } = await shown();

    expect(linksOf('Backtest requests to do').map(([, address]) => address)).toStrictEqual([
      ...in6Hours,
      ...in30Hours,
      ...manual,
    ]);
    const requests = within(sectionOf('Backtest requests to do'));
    expect(
      requests
        .getAllByRole('listitem')
        .filter((item) => within(item).queryByText('Deadline soon') !== null)
        .map((item) => within(item).getAllByRole('link')[0]?.getAttribute('href')),
    ).toStrictEqual([in6Hours[0]]);
    // Four attached events, and the first alone opens the definition of its label.
    expect(requests.getAllByText('Upcoming')).toHaveLength(4);
    const [first] = requests.getAllByRole('list', { name: 'Detected events' });
    expect(screen.getAllByRole('button', { name: 'Measured game' })).toStrictEqual([
      within(first ?? container).getByRole('button', { name: 'Measured game' }),
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-65] draws no attached event in Lot 1, where the requests stay oldest first', async () => {
    const db = await servedDatabase();
    const { manual, in30Hours, in6Hours } = await threeRequests(db);

    await shown();

    expect(linksOf('Backtest requests to do').map(([, address]) => address)).toStrictEqual([
      manual[0],
      in30Hours[0],
      in6Hours[0],
    ]);
    expect(screen.queryByText('Measured game')).not.toBeInTheDocument();
  });

  it('[IHM-20] says there is nothing to do when every section is empty, with no heading of an empty section', async () => {
    const db = await servedDatabase();
    // One active player and no indicative minimum: the players section stays empty.
    await insertPlayer(db);
    await setOwnerParam(db, 'players.indicativeMin', 0);

    const { container } = await shown();

    expect(screen.getByText('Nothing to do right now')).toBeVisible();
    expect(screen.queryAllByRole('heading', { level: 3 })).toStrictEqual([]);
    expect(screen.queryAllByRole('listitem')).toStrictEqual([]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] gives the list its definition at its title', async () => {
    const db = await servedDatabase();
    await insertPlayer(db);
    await setOwnerParam(db, 'players.indicativeMin', 0);

    await shown();

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: 'To do' })).toBeVisible();
    expect(screen.getByText(definition('toDoList').text)).toBeInTheDocument();
  });

  it('[IHM-15] [IHM-20] [CL-IHM-26] opens the definition of a followed player at the heading of the players section', async () => {
    await servedDatabase();

    await shown();

    const heading = screen.getByRole('heading', { level: 3, name: 'Players' });
    expect(within(heading).getByRole('button', { name: 'Players' })).toBeVisible();
    expect(screen.getByText(definition('followedPlayer').text)).toBeInTheDocument();
  });

  it('[IHM-20] [CL-IHM-20] [CL-TRV-11] hides an incident on "Hide": it leaves the list, the hidden incidents are counted, and nothing offers to close it', async () => {
    const user = userEvent.setup();
    const db = await servedDatabase();
    await insertPlayer(db);
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await openIncident(db, 2);
    const view = await shown();

    expect(screen.queryByRole('button', { name: /close/iu })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hide' }));
    view.unmount();
    const { container } = await shown();

    expect(screen.getByText('Nothing to do right now')).toBeVisible();
    // The section keeps its count of hidden incidents alone: no list, no item, and no "Hide".
    expect({
      headings: sectionHeadings(),
      lists: within(sectionOf('Incidents')).queryAllByRole('list'),
    }).toStrictEqual({ headings: ['Incidents'], lists: [] });
    expect(sectionOf('Incidents')).toHaveTextContent(/^IncidentsHidden incidents: 1$/u);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[JOU-22] declines a pause suggestion on "Not now": the item leaves the list', async () => {
    const user = userEvent.setup();
    const db = await servedDatabase();
    await insertLeagueSeason(db, MEASURED_SEASON);
    const player = await insertPlayer(db, { source: 'p01' });
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await absent(db, player.id);
    const view = await shown();

    expect(itemsOf('Players')).toStrictEqual(['Suggest pausing Ansel VargaNot now']);
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    view.unmount();
    await shown();

    expect(screen.getByText('Nothing to do right now')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('[JOU-22] [CL-IHM-18] shows the player as he now stands when he changed since Home showed him', async () => {
    const user = userEvent.setup();
    const db = await servedDatabase();
    await insertLeagueSeason(db, MEASURED_SEASON);
    const player = await insertPlayer(db, { source: 'p01' });
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await absent(db, player.id);
    const { container } = await shown();
    await db
      .update(followedPlayers)
      .set({ displayName: 'Ansel Vargas', rowVersion: player.rowVersion + 1 })
      .where(eq(followedPlayers.id, player.id));

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    expect(await screen.findByText('Changed elsewhere')).toBeVisible();
    expect(screen.getByText('Suggest pausing Ansel Vargas')).toBeVisible();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] [JOU-10] lists the candidates of a mapping to establish, by name, teams and seasons', async () => {
    const db = await servedDatabase();
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await insertLeagueSeason(db, DIRECTORY_SEASON);
    await storeSourceDirectory(db);
    await insertUnmappedPlayer(db, { displayName: 'Dario Castell' });
    await db.transaction(async (tx) => refreshPendingCandidates(tx));

    await shown();

    expect(itemsOf('Players').slice(1)).toStrictEqual([
      'Dario Castell, Redstone Comets, Pine Valley Lynx, season 2025-26',
      'Dario Castell, Lakeport Otters, season 2025-26',
    ]);
  });

  it('[IHM-20] [JOU-10] [IHM-66] lists a candidate without his seasons or a team the directory does not name, whom he is followed as already, and the span of several seasons', async () => {
    const db = await servedDatabase();
    await setOwnerParam(db, 'players.indicativeMin', 0);
    const followed = await insertPlayer(db, { source: 'p02' });
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Dario Castell' });
    const [mapping] = await db
      .select({ id: statsSourceMappings.id })
      .from(statsSourceMappings)
      .where(eq(statsSourceMappings.playerId, unmapped.id));
    await db.insert(mappingCandidates).values({
      mappingId: mapping?.id ?? 0,
      sourcePlayerRef: 'p02',
      displayName: 'Ilan Brookfield',
      teamIds: [UNKNOWN_TEAM_ID],
    });
    await db.insert(mappingCandidates).values({
      mappingId: mapping?.id ?? 0,
      sourcePlayerRef: 'p03',
      displayName: 'Orrin Talbec',
      teamIds: [],
      firstSeason: '2023-24',
      lastSeason: '2025-26',
    });

    await shown();

    expect(itemsOf('Players').slice(1)).toStrictEqual([
      `Ilan Brookfield, already followed as ${followed.displayName}`,
      'Orrin Talbec, seasons 2023-24 to 2025-26',
    ]);
  });

  it('[IHM-20] [JOU-06] invites the owner to add a player while none is followed', async () => {
    await servedDatabase();

    await shown();

    expect(itemsOf('Players')).toStrictEqual(['No player followed yetAdd a player']);
    expect(linksOf('Players')).toStrictEqual([['Add a player', '/players/new']]);
  });

  it('[IHM-20] [CL-IHM-04] names a quota incident with its service, and dates an event detected at an instant in the zone of the owner', async () => {
    const db = await servedDatabase();
    await setOwnerParam(db, 'players.indicativeMin', 0);
    const player = await insertPlayer(db);
    await insertEventType(db);
    await db.insert(incidents).values({
      kind: 'quota_warning',
      causeKey: 'database',
      serviceRole: 'database',
      openedAt: new Date(AT - HOUR),
    });
    await insertDetectedEvent(db, {
      playerId: player.id,
      overrides: { typeLinkMark: 'to_requalify', referenceAt: new Date(AT - 2 * HOUR) },
    });

    const view = await shown();

    expect(linksOf('Incidents')[0]).toStrictEqual(['Quota warning — Database', '/status']);
    expect(itemsOf('Events and cases to review')).toStrictEqual([
      `To requalify: an event of ${player.displayName} (Media storm)Reference dateTue 24 Nov 2026, 06:00`,
    ]);
    const review = within(sectionOf('Events and cases to review'));
    expect(review.getByRole('term')).toHaveTextContent(/^Reference date$/u);
    expect(review.getByRole('definition')).toHaveTextContent(/^Tue 24 Nov 2026, 06:00$/u);

    view.unmount();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await shown();

    expect(itemsOf('Events and cases to review')).toStrictEqual([
      `To requalify: an event of ${player.displayName} (Media storm)Reference dateTue 24 Nov 2026, 00:00`,
    ]);
  });

  it('[IHM-20] writes no reference date for an event to review that has none', async () => {
    await servedDatabase();
    // Both date columns are nullable, though the checks of `events` give every event one:
    // only the read of the list can hand the block an item with neither.
    const undated: Todo.EventReviewTodoItem = {
      ref: { kind: 'type_review', id: 'media-storm' },
      mark: 'to_requalify',
      eventId: 1,
      type: { id: 'media-storm', name: 'Media storm' },
      player: { id: '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f', displayName: 'Darnell Quayle' },
      referenceDateOn: null,
      referenceAt: null,
      version: { typeId: 'media-storm', versionNumber: 1 },
    };
    vi.mocked(todoList).mockResolvedValueOnce({
      sections: [{ section: 'events_and_cases_to_review', items: [undated], hiddenCount: 0 }],
      count: 1,
    });

    await shown();

    expect(itemsOf('Events and cases to review')).toStrictEqual([
      'To requalify: an event of Darnell Quayle (Media storm)',
    ]);
    expect(
      within(sectionOf('Events and cases to review')).queryByRole('term'),
    ).not.toBeInTheDocument();
  });

  it('[IHM-20] fails, for the error screen to show, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(TodoListBlock()).rejects.toThrow(
      'The server cannot read the to-do list: database-not-configured.',
    );
  });
});
