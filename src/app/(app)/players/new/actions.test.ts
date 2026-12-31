import { asc, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  backtestRequests,
  createTestDatabase,
  followedPlayers,
  getDb,
  journalEntries,
  playerNameVariants,
  serveTestDatabase,
  statsSourceMappings,
} from '@/lib/db';
import { storeDirectory, teams } from '@/lib/games';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { variantField } from '@/lib/screen-parts';
import { createFakeStatsSource, statsSource } from '@/lib/stats-source';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addPlayer, findCandidates } from './actions';
import { NOTHING_SHOWN } from './schema';

import type { AddPlayerAction } from './add-player-form';
import type { AddPlayerState } from './schema';
import type { Database, Transaction } from '@/lib/db';
import type { reprefilterForPlayer as ReprefilterForPlayer } from '@/lib/detection';
import type { PlayerStatus } from '@/lib/players';
import type { Result } from '@/lib/result';

/** What `redirect()` throws in these tests: its message is the address it sends to. */
class Redirected extends Error {}

// The session check is proven by @/lib/auth, the run after the commit by @/lib/scheduler. The
// statistics source is the shared fake, whose first covered season is 2024-25.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(),
}));
// Called once a real transaction of the action has committed: its call order, beside those of
// `refresh` and `requestRun`, tells which came first.
const committed = vi.hoisted(() => vi.fn());
// Made to refuse once by the test of the re-prefilter's refusal, the real one otherwise.
const reprefilterForPlayer = vi.hoisted(() => vi.fn<typeof ReprefilterForPlayer>());
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const actual = await importOriginal();
  reprefilterForPlayer.mockImplementation(actual.reprefilterForPlayer);
  return { ...actual, reprefilterForPlayer };
});
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    getDb: vi.fn(original.getDb),
    transaction: async <T, E>(work: (tx: Transaction) => Promise<Result<T, E>>) => {
      const ended = await original.transaction(work);
      if (ended.ok) {
        committed();
      }
      return ended;
    },
  };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// Wednesday 25 November 2026, 10:30 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const CALL_WINDOW_MS = 60_000;
const SEASON = '2025-26';
// An identity of the directory of 2025-26, whose confirmation queues that season.
const LEAGUE_IDENTITY = 'p04';
const MAXIMUM = 30;
// The keys of two identities of the scenario `own-directory-identity`.
const A = '188785e9f1';
const B = 'd97933a0b4';
const refOf = (key: string): string => `own-directory-identity-${key}`;
const lineOf = (key: string): string =>
  `Merrit Eskdale ${key}, Granite Falls Bison, season 2023-24`;
const NAME = 'Merrit Eskdale';
const SHARED = 'Zeno Quarry';
const NOT_STORED = 'The app cannot add this player right now: try again in a few minutes.';
const CHECK_NAMES =
  'Nothing is saved yet: check the names shared with other players, then add him again.';
const FULL_LIST =
  'The list already has 30 active players, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.';

type Variant = Readonly<{ kind: 'spelling' | 'nickname'; text: string }>;
type Sent = Readonly<{
  name?: string;
  team?: string;
  identity?: string;
  variants?: readonly Variant[];
}>;

/** The form with these fields, as the screen sends it. */
function formOf({ name = NAME, team = '', identity, variants = [] }: Sent): FormData {
  const formData = new FormData();
  formData.set('displayName', name);
  formData.set('team', team);
  if (identity !== undefined) {
    formData.set('identity', identity);
  }
  for (const [index, { kind, text }] of variants.entries()) {
    formData.set(variantField(index, 'kind'), kind);
    formData.set(variantField(index, 'text'), text);
  }
  return formData;
}

/** The form of another player, whose variant of `kind` is the name of the identities. */
const withVariant = (kind: Variant['kind']): FormData =>
  formOf({ name: SHARED, variants: [{ kind, text: NAME }] });

/** What `action` answers: the next state of the form, or the address it sends the device to. */
async function submit(
  action: AddPlayerAction,
  form: FormData,
  previous: AddPlayerState = NOTHING_SHOWN,
) {
  try {
    return { state: await action(previous, form), redirectedTo: undefined };
  } catch (error) {
    if (error instanceof Redirected) {
      return { state: undefined, redirectedTo: error.message };
    }
    throw error;
  }
}

/** Seeds one identity that nobody follows per key, and the installation's read as finished. */
async function seedIdentities(db: Database, ...keys: readonly string[]): Promise<void> {
  for (const instance of keys) {
    const seeded = await applySeed(db, { scenarios: ['own-directory-identity'], instance });
    expect(seeded.ok).toBe(true);
  }
}

/** Stores the directory of 2025-26 as the fake source serves it. */
async function storeSeason(db: Database): Promise<void> {
  await insertLeagueSeason(db, SEASON);
  const outcome = await createFakeStatsSource().getSeasonPlayers(
    { deadline: toEpochMs(NOW + CALL_WINDOW_MS), signal: new AbortController().signal },
    { season: SEASON, knownVersion: null },
  );
  if (!outcome.ok || outcome.value.kind !== 'read') {
    throw new Error('The fake source did not answer.');
  }
  const { data: entries } = outcome.value;
  await db.transaction(async (tx) => storeDirectory(tx, { season: SEASON, entries }));
}

/** The first current team, as the form sends it. */
async function teamSent(db: Database): Promise<string> {
  const [team] = await teams(db);
  return String(team?.teamId);
}

/** The players followed and the journal entries: what a refusal leaves as it was. */
const written = async (db: Database) => ({
  players: await db.select().from(followedPlayers).orderBy(asc(followedPlayers.id)),
  journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
});

/** The kinds of the journal entries about `playerId`, in alphabetical order. */
async function journalOf(db: Database, playerId: string): Promise<readonly string[]> {
  const entries = await db
    .select({ key: journalEntries.messageKey })
    .from(journalEntries)
    .where(eq(journalEntries.playerId, playerId))
    .orderBy(asc(journalEntries.messageKey));
  return entries.map(({ key }) => key);
}

/** The player followed under `name`, and the state of the mapping. */
async function followed(db: Database, name: string) {
  const [player] = await db
    .select({ id: followedPlayers.id, mapping: statsSourceMappings.status })
    .from(followedPlayers)
    .innerJoin(statsSourceMappings, eq(statsSourceMappings.playerId, followedPlayers.id))
    .where(eq(followedPlayers.displayName, name));
  if (player === undefined) {
    throw new Error(`${name} is not followed.`);
  }
  return player;
}

/** Follows `count` more players, active or paused. */
async function follow(db: Database, count: number, status: 'active' | 'paused') {
  for (let index = 1; index <= count; index += 1) {
    await insertUnmappedPlayer(db, { displayName: `Invented ${status} ${String(index)}`, status });
  }
}

/** The task key of each run asked for. */
const runsRequested = () => vi.mocked(requestRun).mock.calls.map((call) => call.at(-1));

/** Whether the action went on as after a commit: the kept screens read again, or a run asked for. */
const hasFollowedUp = () =>
  vi.mocked(refresh).mock.calls.length + vi.mocked(requestRun).mock.calls.length > 0;

describe('the actions of the add-a-player screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    vi.mocked(requireSession).mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    vi.mocked(statsSource).mockReturnValue({ ok: true, source: createFakeStatsSource() });
    vi.mocked(requestRun).mockReset().mockResolvedValue({ ok: true, deferred: false });
    vi.mocked(refresh).mockClear();
    vi.mocked(getDb).mockClear();
    committed.mockClear();
  }, DATABASE_TEST_TIMEOUT_MS);

  it.each([
    ['findCandidates', findCandidates],
    ['addPlayer', addPlayer],
  ])(
    '[TRV-58] %s sends a device without an open session back to the screen before it reads or writes anything',
    async (_name, action) => {
      await seedIdentities(db, A);
      const form = formOf({ team: await teamSent(db), identity: refOf(A) });
      const read = vi.spyOn(form, 'get');
      const before = await written(db);
      vi.mocked(requireSession).mockResolvedValue(
        err({ kind: 'log-in', redirect: '/log-in?next=%2Fplayers%2Fnew', ended: null }),
      );

      const answer = await submit(action, form);

      expect(answer.redirectedTo).toBe('/players/new');
      expect(requireSession).toHaveBeenLastCalledWith('/players/new');
      expect([read.mock.calls, vi.mocked(getDb).mock.calls]).toStrictEqual([[], []]);
      expect(await written(db)).toStrictEqual(before);
      expect(hasFollowedUp()).toBe(false);
    },
  );

  it.each([
    ['findCandidates', findCandidates],
    ['addPlayer', addPlayer],
  ])(
    '%s answers one message, keeps the last search and writes nothing for a form that no screen sends, and without a database',
    async (_name, action) => {
      await seedIdentities(db, A);
      const { state: previous } = await submit(findCandidates, formOf({}));
      const team = await teamSent(db);
      const before = await written(db);

      const unread = await submit(action, formOf({ team: `0${team}` }), previous);
      vi.mocked(getDb).mockResolvedValueOnce(err({ kind: 'database-not-configured' }));
      const withoutDatabase = await submit(action, formOf({ team }), previous);

      const expected = { state: { ...previous, message: NOT_STORED }, redirectedTo: undefined };
      expect(previous?.search).toMatchObject({ choices: [{ value: refOf(A) }] });
      expect([unread, withoutDatabase]).toStrictEqual([expected, expected]);
      expect(await written(db)).toStrictEqual(before);
      expect(hasFollowedUp()).toBe(false);
    },
  );

  it('[IHM-66] [CL-STA-29] [JOU-09] findCandidates says that the directory is loading until its read has finished, and still flags the shared names', async () => {
    await storeSeason(db);
    const { id } = await insertUnmappedPlayer(db, { displayName: SHARED });
    const form = formOf({
      name: 'Corwin Ashgrove',
      variants: [{ kind: 'nickname', text: SHARED }],
    });
    const loading = {
      search: { status: 'loading' },
      sharedNames: [{ text: SHARED, displayName: SHARED, page: `/players/${id}` }],
    };

    const unfinished = await submit(findCandidates, form);
    vi.mocked(statsSource).mockReturnValue({ ok: false, error: { kind: 'not_configured' } });
    const notConfigured = await submit(findCandidates, form);

    expect([unfinished.state, notConfigured.state]).toMatchObject([loading, loading]);
  });

  it('[IHM-66] [JOU-10] [CL-JOU-04] findCandidates gives each candidate with name, teams and seasons, one already followed apart with the page of that player, and writes nothing', async () => {
    await seedIdentities(db, A, B);
    await submit(
      addPlayer,
      formOf({ name: 'M. Eskdale', team: await teamSent(db), identity: refOf(B) }),
    );
    const { id } = await followed(db, 'M. Eskdale');
    const before = await written(db);

    const { state } = await submit(findCandidates, formOf({}));

    expect(state).toStrictEqual({
      search: {
        status: 'searched',
        choices: [{ value: refOf(A), label: lineOf(A) }],
        followed: [
          { line: `${lineOf(B)}, already followed as M. Eskdale`, page: `/players/${id}` },
        ],
      },
      sharedNames: [],
      flagged: [],
    });
    expect(await written(db)).toStrictEqual(before);
  });

  it('[CL-STA-32] findCandidates searches the spelling variants, and never the nicknames', async () => {
    await seedIdentities(db, A);
    const spelling = await submit(findCandidates, withVariant('spelling'));
    const nickname = await submit(findCandidates, withVariant('nickname'));

    expect(spelling.state?.search).toMatchObject({ choices: [{ value: refOf(A) }] });
    expect(nickname.state?.search).toStrictEqual({ status: 'searched', choices: [], followed: [] });
  });

  it('[IHM-66] [JOU-07] [JOU-10] addPlayer saves the player with the identity confirmed, asks for the runs after the commit, then opens the player page, with no backtest request', async () => {
    await storeSeason(db);

    const answer = await submit(
      addPlayer,
      formOf({ name: SHARED, team: await teamSent(db), identity: LEAGUE_IDENTITY }),
    );

    const { id, mapping } = await followed(db, SHARED);
    expect({ ...answer, mapping }).toStrictEqual({
      state: undefined,
      redirectedTo: `/players/${id}`,
      mapping: 'established',
    });
    expect(await journalOf(db, id)).toStrictEqual(['mapping_confirmed', 'player_added']);
    expect(await db.$count(backtestRequests)).toBe(0);
    expect(runsRequested()).toStrictEqual(['calendar-derivation', 'statistics-fetch']);
    const [commit = Infinity] = committed.mock.invocationCallOrder;
    expect(
      [vi.mocked(refresh), vi.mocked(requestRun)].map((called) =>
        called.mock.invocationCallOrder.map((order) => order > commit),
      ),
    ).toStrictEqual([[true], [true, true]]);
  });

  it('[JOU-07] addPlayer asks for the derivation alone when the identity queues no season, whatever the run answers', async () => {
    await seedIdentities(db, A);
    vi.mocked(requestRun).mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } });

    const answer = await submit(
      addPlayer,
      formOf({ team: await teamSent(db), identity: refOf(A) }),
    );

    const { id } = await followed(db, NAME);
    expect(answer.redirectedTo).toBe(`/players/${id}`);
    expect(runsRequested()).toStrictEqual(['calendar-derivation']);
  });

  it('[JOU-10] [IHM-66] addPlayer saves the player with "Mapping to establish" and asks for no run when no candidate fits', async () => {
    await seedIdentities(db, A);

    const answer = await submit(addPlayer, formOf({ team: await teamSent(db), identity: '' }));

    const { id, mapping } = await followed(db, NAME);
    expect(answer.redirectedTo).toBe(`/players/${id}`);
    expect(mapping).toBe('to_establish');
    expect(await journalOf(db, id)).toStrictEqual(['player_added']);
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[JOU-09] [CL-JOU-04] addPlayer flags a shared display name or variant before it writes anything, without a search, once per name and player', async () => {
    await insertLeagueSeason(db, SEASON);
    const zeno = await insertUnmappedPlayer(db, { displayName: SHARED });
    const orrin = await insertUnmappedPlayer(db, { displayName: 'Orrin Thistlewood' });
    await db
      .insert(playerNameVariants)
      .values({ playerId: zeno.id, kind: 'nickname', text: 'Zen', normalizedText: 'zen' });
    const team = await teamSent(db);
    const before = await written(db);
    const byVariant = formOf({ team, variants: [{ kind: 'nickname', text: 'orrin thistlewood' }] });

    const byName = await submit(addPlayer, formOf({ name: SHARED, team }));
    const other = await submit(addPlayer, byVariant, byName.state);
    // Another name of a player whom this form has already shown for the first one.
    const second = await submit(addPlayer, formOf({ name: 'Zen', team }), other.state);

    expect([byName.state, other.state, second.state]).toMatchObject([
      {
        message: CHECK_NAMES,
        sharedNames: [{ text: SHARED, displayName: SHARED, page: `/players/${zeno.id}` }],
      },
      {
        message: CHECK_NAMES,
        sharedNames: [
          {
            text: 'orrin thistlewood',
            displayName: 'Orrin Thistlewood',
            page: `/players/${orrin.id}`,
          },
        ],
      },
      {
        message: CHECK_NAMES,
        sharedNames: [{ text: 'Zen', displayName: SHARED, page: `/players/${zeno.id}` }],
      },
    ]);
    expect(await written(db)).toStrictEqual(before);
    expect(hasFollowedUp()).toBe(false);

    // The first name again, in another case: this form has shown it already.
    const saved = await submit(addPlayer, formOf({ name: 'ZENO QUARRY', team }), second.state);

    const { id } = await followed(db, 'ZENO QUARRY');
    expect(saved.redirectedTo).toBe(`/players/${id}`);
  });

  it('[JOU-09] addPlayer saves at once when the search has already flagged the shared name', async () => {
    await seedIdentities(db, A);
    await insertUnmappedPlayer(db, { displayName: SHARED });
    const form = formOf({ name: SHARED, team: await teamSent(db) });
    const { state } = await submit(findCandidates, form);

    const answer = await submit(addPlayer, form, state);

    expect(answer.redirectedTo).toMatch(/^\/players\//u);
    expect(await db.$count(followedPlayers, eq(followedPlayers.displayName, SHARED))).toBe(2);
  });

  it('[CA-JOU-02] [JOU-05] addPlayer refuses a 31st active player, writes nothing and gives the maximum with the three ways out', async () => {
    await insertLeagueSeason(db, SEASON);
    await follow(db, MAXIMUM, 'active');
    const before = await written(db);

    const answer = await submit(addPlayer, formOf({ team: await teamSent(db) }));

    expect(answer.state).toStrictEqual({ ...NOTHING_SHOWN, message: FULL_LIST });
    expect(await written(db)).toStrictEqual(before);
    expect(hasFollowedUp()).toBe(false);
  });

  it('[JOU-09] [DET-07] addPlayer says that it cannot add the player when the re-prefilter refuses, stores nothing and asks for no run', async () => {
    await seedIdentities(db, A);
    const form = formOf({ team: await teamSent(db), identity: refOf(A) });
    const before = await written(db);
    reprefilterForPlayer.mockResolvedValueOnce(err('article_not_found'));
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    const atLot2 = await import('./actions');

    const answer = await submit(atLot2.addPlayer, form);

    expect(answer.state).toStrictEqual({ ...NOTHING_SHOWN, message: NOT_STORED });
    expect(await written(db)).toStrictEqual(before);
    expect(hasFollowedUp()).toBe(false);
  });

  it('[JOU-04] addPlayer saves a 30th active player beside five paused ones', async () => {
    await insertLeagueSeason(db, SEASON);
    await follow(db, MAXIMUM - 1, 'active');
    await follow(db, 5, 'paused');

    await submit(addPlayer, formOf({ team: await teamSent(db) }));

    expect(await db.$count(followedPlayers, eq(followedPlayers.status, 'active'))).toBe(MAXIMUM);
  });

  it.each<PlayerStatus>(['active', 'paused', 'withdrawn'])(
    '[CA-JOU-08] [CL-JOU-04] addPlayer refuses the whole addition for an identity linked to another player, %s, with the name and the page of that player',
    async (status) => {
      await storeSeason(db);
      const overrides = { displayName: 'Corwin A. Ashgrove', status };
      await insertPlayer(db, { source: LEAGUE_IDENTITY, overrides });
      const before = await written(db);

      const answer = await submit(
        addPlayer,
        formOf({ team: await teamSent(db), identity: LEAGUE_IDENTITY }),
      );

      expect(answer.state).toStrictEqual({
        ...NOTHING_SHOWN,
        message: 'You already follow this player as Corwin A. Ashgrove, so nothing was added.',
        followedPage: `/players/${leaguePlayerId(LEAGUE_IDENTITY)}`,
      });
      expect(await written(db)).toStrictEqual(before);
      expect(hasFollowedUp()).toBe(false);
    },
  );

  it('[JOU-08] [CL-JOU-13] [CL-JOU-20] addPlayer gives each refused field its error, and writes nothing', async () => {
    await storeSeason(db);
    const before = await written(db);
    const variants: readonly Variant[] = [
      { kind: 'spelling', text: 'Zen' },
      { kind: 'nickname', text: 'zen' },
      { kind: 'nickname', text: ' ' },
    ];

    const blank = await submit(addPlayer, formOf({ name: ' ', variants }));
    const unknownTeam = await submit(addPlayer, formOf({ team: '2147483647' }));
    const unknownIdentity = await submit(
      addPlayer,
      formOf({ team: await teamSent(db), identity: 'p99' }),
    );

    expect([blank, unknownTeam, unknownIdentity].map(({ state }) => state?.errors)).toStrictEqual([
      {
        displayName: 'Enter his name as the press most often writes it.',
        [variantField(1, 'text')]: 'This is already one of his names: change it or remove it.',
        [variantField(2, 'text')]: 'Enter this name variant, or remove it.',
        team: 'Choose the team he plays for now.',
      },
      { team: 'This team is not in the list: choose another one.' },
      {
        identity: 'The stats source no longer lists this player: find the candidates again.',
      },
    ]);
    expect(await written(db)).toStrictEqual(before);
    expect(hasFollowedUp()).toBe(false);
  });
});
