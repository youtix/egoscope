import { eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  calendarDerivationRequests,
  createTestDatabase,
  getDb,
  journalEntries,
  playerTeamChanges,
  serveTestDatabase,
} from '@/lib/db';
import { teams } from '@/lib/games';
import { enterTeamChange, get, updateIdentity } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { variantField } from '@/lib/screen-parts';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { saveIdentity } from './actions';

import type { IdentityFormState } from './schema';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** What `redirect()` throws in these tests: its message is the address it sends to. */
class Redirected extends Error {}

// The session check is proven by @/lib/auth; the run after the commit by @/lib/scheduler,
// whose answer the form never shows. `getDb()`, `transaction()` and `enterTeamChange` stay
// the real ones, watched so that a test can make one of them fail.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
// Set by a test whose next transaction finds no database, as a server without one would.
const nextTransaction = vi.hoisted(() => ({ finds: true }));
// Called once a transaction of the action has committed: its call order, beside that of each
// call of `requestRun`, tells which came first.
const committed = vi.hoisted(() => vi.fn());
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    getDb: vi.fn(original.getDb),
    transaction: async <T, E>(work: (tx: Transaction) => Promise<Result<T, E>>) => {
      if (nextTransaction.finds) {
        const ended = await original.transaction(work);
        if (ended.ok) {
          committed();
        }
        return ended;
      }
      nextTransaction.finds = true;
      return err({ kind: 'database-not-configured' } as const);
    },
  };
});
vi.mock(import('@/lib/players'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, enterTeamChange: vi.fn(original.enterTeamChange) };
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

// 9 November 2026, noon UTC, after the birthday game of 26 October and the game of the 23rd.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const SEASON = '2026-27';
const ANSEL = 'Ansel Varga';
const DARIO = 'Dario Castell';
const ON_THE_26TH = { month: 10, day: 26 };
const ON_THE_23RD = { month: 10, day: 23 };
const ON_THE_24TH = { month: 10, day: 24 };
const ANCHOR = { kind: 'nickname', text: 'The Anchor', isAmbiguous: true } as const;
const NOT_STORED = 'The app cannot save this identity right now: try again in a few minutes.';
const GONE = 'This item no longer exists';
const NAME_REQUIRED = 'Enter his name as the press most often writes it.';
const NO_CHANGE = { eventsAdded: 0, casesAdded: 0, eventsDropped: 0, casesDropped: 0 };
const UNKNOWN_PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';
const TEAM_ENTERED = 'player_team_change_entered';
// What the last answer of the form said, which the next answer never keeps.
const LAST_REFUSAL = { errors: { displayName: NAME_REQUIRED }, message: NOT_STORED };

type Variant = Readonly<{ kind: string; text: string; isAmbiguous?: boolean }>;
type Sent = Readonly<{
  name: string;
  variants?: readonly Variant[];
  team?: string;
  birthday?: string;
}>;

/** The identity form with these fields, as the screen sends it. */
function formOf({ name, variants = [], team = '', birthday = '10-26' }: Sent): FormData {
  const formData = new FormData();
  formData.set('displayName', name);
  for (const [index, variant] of variants.entries()) {
    formData.set(variantField(index, 'kind'), variant.kind);
    formData.set(variantField(index, 'text'), variant.text);
    if (variant.isAmbiguous === true) {
      formData.set(variantField(index, 'ambiguous'), 'on');
    }
  }
  formData.set('team', team);
  formData.set('birthday', birthday);
  return formData;
}

/** The state that the screen opens with for `playerId`, as it stands in `db`. */
async function opened(db: Database, playerId: string): Promise<IdentityFormState> {
  const player = await get(db, playerId);
  if (player === null) {
    throw new Error('The player of the test is not followed.');
  }
  const { rowVersion: version, birthday, currentTeamId: teamId } = player;
  return { playerId, shown: { version, birthday, teamId } };
}

/** What the action answers: the next state of the form, or the address it sends the device to. */
async function submit(state: IdentityFormState, form: FormData) {
  try {
    return { state: await saveIdentity(state, form) };
  } catch (error) {
    if (error instanceof Redirected) {
      return { redirectedTo: error.message };
    }
    throw error;
  }
}

/** The next state that `answer` gives, or `fallback` when it sent the device elsewhere. */
const nextState = (answer: Awaited<ReturnType<typeof submit>>, fallback: IdentityFormState) =>
  answer.state ?? fallback;

/** The player as the tests compare him: his name, his variants, his birthday, his team. */
async function playerOf(db: Database, playerId: string) {
  const player = await get(db, playerId);
  return {
    displayName: player?.displayName,
    variants: player?.variants.map(({ kind, text, isAmbiguous }) => [kind, text, isAmbiguous]),
    birthday: player?.birthday,
    teamId: player?.currentTeamId,
  };
}

/** What a save writes beside the player: derivation requests, team changes, journal entries. */
async function written(db: Database) {
  const requests = await db
    .select({ kind: calendarDerivationRequests.kind, cause: calendarDerivationRequests.cause })
    .from(calendarDerivationRequests);
  const teamChanges = await db
    .select({ newTeamId: playerTeamChanges.newTeamId, origin: playerTeamChanges.origin })
    .from(playerTeamChanges);
  const journal = await db.select({ key: journalEntries.messageKey }).from(journalEntries);
  return { requests, teamChanges, journal: journal.map((entry) => entry.key) };
}

/** The player, and what a save writes beside him. */
async function everything(db: Database, playerId: string) {
  return { player: await playerOf(db, playerId), ...(await written(db)) };
}

/** The team changes entered, as the journal counts them. */
const teamEntries = (journal: readonly string[]) => journal.filter((key) => key === TEAM_ENTERED);

/** The task key of each run that the action asked for: the last argument of each call. */
const runsRequested = () => vi.mocked(requestRun).mock.calls.map((call) => call.at(-1));

/** For each run that the action asked for, whether it came after the first commit of the action. */
function runsAfterCommit(): readonly boolean[] {
  const [commit = Infinity] = committed.mock.invocationCallOrder;
  return vi.mocked(requestRun).mock.invocationCallOrder.map((order) => order > commit);
}

/** The first current team of the league, and the value that the form sends for it. */
async function firstTeam(db: Database): Promise<Readonly<{ id: number; sent: string }>> {
  await insertLeagueSeason(db, SEASON);
  const [team] = await teams(db);
  const id = team?.teamId ?? 0;
  return { id, sent: String(id) };
}

describe('saveIdentity', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    vi.mocked(requireSession).mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    committed.mockClear();
    vi.mocked(refresh).mockClear();
    vi.mocked(requestRun).mockResolvedValue({ ok: true, deferred: false });
    const player = await insertPlayer(db, { source: 'p01' });
    playerId = player.id;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[JOU-12] renames him, keeps his former name as a spelling variant and opens his page, the kept screens to be read again, with no run to ask for', async () => {
    const answer = await submit(await opened(db, playerId), formOf({ name: 'Ansel V. Varga' }));

    expect(answer).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(everything(db, playerId)).resolves.toMatchObject({
      player: {
        displayName: 'Ansel V. Varga',
        variants: [['spelling', ANSEL, false]],
        birthday: ON_THE_26TH,
        teamId: null,
      },
      requests: [],
    });
    expect(runsRequested()).toStrictEqual([]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[JOU-12] [JOU-09] keeps the variants sent with their kind and ambiguous mark, in entry order', async () => {
    const variants = [ANCHOR, { kind: 'spelling', text: 'Varga' }];

    await submit(await opened(db, playerId), formOf({ name: ANSEL, variants }));

    await expect(playerOf(db, playerId)).resolves.toMatchObject({
      variants: [
        ['nickname', 'The Anchor', true],
        ['spelling', 'Varga', false],
      ],
    });
  });

  it('[CL-JOU-13] refuses a blank name, a blank variant and one equal to another of his names, writing nothing and keeping no error of the last answer', async () => {
    const state = await opened(db, playerId);
    const variants = [
      { kind: 'spelling', text: ' ' },
      { kind: 'spelling', text: 'Varga' },
      { kind: 'nickname', text: '  VARGA ' },
    ];
    const before = await everything(db, playerId);

    const blankName = await submit({ ...state, ...LAST_REFUSAL }, formOf({ name: ' ' }));
    const duplicates = await submit(nextState(blankName, state), formOf({ name: ANSEL, variants }));

    expect(blankName).toStrictEqual({
      state: { ...state, errors: { displayName: NAME_REQUIRED } },
    });
    expect(duplicates).toStrictEqual({
      state: {
        ...state,
        errors: {
          [variantField(0, 'text')]: 'Enter this name variant, or remove it.',
          [variantField(2, 'text')]: 'This is already one of his names: change it or remove it.',
        },
      },
    });
    await expect(everything(db, playerId)).resolves.toStrictEqual(before);
  });

  it('[CL-JOU-17] saves no day that its month never has, and previews nothing for it', async () => {
    const state = await opened(db, playerId);

    const answer = await submit(state, formOf({ name: ANSEL, birthday: '02-30' }));

    expect(answer).toStrictEqual({
      state: { ...state, errors: { birthday: 'Choose a day that this month has.' } },
    });
  });

  it('[CL-JOU-16] [CL-TAX-19] previews a new birthday first, writing nothing, then saves it and asks for its derivation once the save has committed', async () => {
    const world = await birthdayOnNextGameDay(db);
    await insertBoxScores(db, { playerId: world.player.id, source: 'p01', season: SEASON });
    const state = await opened(db, playerId);
    const form = formOf({ name: ANSEL, birthday: '10-23' });
    const counts = { eventsAdded: 1, casesAdded: 1, eventsDropped: 1, casesDropped: 1 };

    const preview = await submit(state, form);
    const afterPreview = await everything(db, playerId);
    const saved = await submit(nextState(preview, state), form);

    expect(preview).toStrictEqual({
      state: { ...state, preview: { birthday: ON_THE_23RD, counts } },
    });
    expect(afterPreview).toMatchObject({ player: { birthday: ON_THE_26TH }, requests: [] });
    expect(saved).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(everything(db, playerId)).resolves.toMatchObject({
      player: { birthday: ON_THE_23RD },
      requests: [{ kind: 'full', cause: 'birthday_changed' }],
    });
    expect([runsRequested(), runsAfterCommit()]).toStrictEqual([['calendar-derivation'], [true]]);
  });

  it('[CL-JOU-16] saves at once the birthday it previewed before a refused field, once the field is put right', async () => {
    const state = await opened(db, playerId);
    const preview = await submit(state, formOf({ name: ANSEL, birthday: '10-23' }));

    const refused = await submit(
      nextState(preview, state),
      formOf({ name: ' ', birthday: '10-23' }),
    );
    const saved = await submit(
      nextState(refused, state),
      formOf({ name: ANSEL, birthday: '10-23' }),
    );

    expect(refused).toStrictEqual({
      state: {
        ...state,
        preview: { birthday: ON_THE_23RD, counts: NO_CHANGE },
        errors: { displayName: NAME_REQUIRED },
      },
    });
    expect(saved).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ birthday: ON_THE_23RD });
  });

  it('[CL-JOU-16] previews a new birthday without the errors of a refused save, then again a birthday other than the one last previewed, and the removal of his birthday', async () => {
    const state = await opened(db, playerId);
    const refused = await submit(state, formOf({ name: ' ' }));

    const newBirthday = formOf({ name: ANSEL, birthday: '10-23' });
    const first = await submit(nextState(refused, state), newBirthday);
    const removal = await submit(nextState(first, state), formOf({ name: ANSEL, birthday: '' }));

    expect([refused.state?.errors, first, removal]).toStrictEqual([
      { displayName: NAME_REQUIRED },
      { state: { ...state, preview: { birthday: ON_THE_23RD, counts: NO_CHANGE } } },
      { state: { ...state, preview: { birthday: null, counts: NO_CHANGE } } },
    ]);
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ birthday: ON_THE_26TH });
  });

  it('[CL-JOU-03] [CL-JOU-20] [CL-TAX-19] enters another team, and a release to "Without team", each with its derivation', async () => {
    const team = await firstTeam(db);

    await submit(await opened(db, playerId), formOf({ name: ANSEL, team: team.sent }));
    const afterTrade = await written(db);
    await db
      .delete(calendarDerivationRequests)
      .where(eq(calendarDerivationRequests.playerId, playerId));
    await submit(await opened(db, playerId), formOf({ name: ANSEL, team: '' }));
    const afterRelease = await written(db);

    const requests = [{ kind: 'full', cause: 'team_change_entered' }];
    const trade = { newTeamId: team.id, origin: 'entered' };
    const release = { newTeamId: null, origin: 'entered' };
    expect(afterTrade).toMatchObject({ teamChanges: [trade], requests });
    expect(afterRelease).toMatchObject({ teamChanges: [trade, release], requests });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ teamId: null });
    expect(runsRequested()).toStrictEqual(['calendar-derivation', 'calendar-derivation']);
  });

  it('[CL-JOU-20] enters no team change for the team shown, nor for one he has already', async () => {
    const team = await firstTeam(db);
    await db.transaction(async (tx) => enterTeamChange(tx, playerId, team.id));
    vi.mocked(enterTeamChange).mockClear();
    const before = await written(db);

    await submit(await opened(db, playerId), formOf({ name: ANSEL, team: team.sent }));
    const asShown = await written(db);
    const current = await opened(db, playerId);
    const shownWithout = { ...current, shown: { ...current.shown, teamId: null } };
    const already = await submit(shownWithout, formOf({ name: ANSEL, team: team.sent }));
    const after = await written(db);

    const unchanged = [before.teamChanges, teamEntries(before.journal), []];
    expect(vi.mocked(enterTeamChange).mock.calls.map((call) => call.at(-1))).toStrictEqual([
      team.id,
    ]);
    expect(already).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    expect(
      [asShown, after].map((state) => [
        state.teamChanges,
        teamEntries(state.journal),
        state.requests,
      ]),
    ).toStrictEqual([unchanged, unchanged]);
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-TAX-19] records one request for a birthday and a team changed together, under the birthday’s cause, and asks for one run', async () => {
    const team = await firstTeam(db);
    const state = await opened(db, playerId);
    const form = formOf({ name: ANSEL, team: team.sent, birthday: '10-23' });
    const preview = await submit(state, form);

    await submit(nextState(preview, state), form);

    await expect(written(db)).resolves.toMatchObject({
      requests: [{ kind: 'full', cause: 'birthday_changed' }],
      teamChanges: [{ newTeamId: team.id, origin: 'entered' }],
    });
    expect(runsRequested()).toStrictEqual(['calendar-derivation']);
  });

  it('[CL-JOU-03] [CL-TAX-19] leaves nothing written when a field is refused beside a changed birthday and team', async () => {
    const team = await firstTeam(db);
    const state = await opened(db, playerId);
    const form = formOf({ name: '', team: team.sent, birthday: '10-23' });
    const preview = await submit(state, form);
    const before = await everything(db, playerId);

    const refused = await submit(nextState(preview, state), form);

    expect(refused.state?.errors).toStrictEqual({ displayName: NAME_REQUIRED });
    await expect(everything(db, playerId)).resolves.toStrictEqual(before);
    expect(before.player).toMatchObject({ birthday: ON_THE_26TH, teamId: null });
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-JOU-03] rolls the identity back when the team change after it fails', async () => {
    const team = await firstTeam(db);
    vi.mocked(enterTeamChange).mockRejectedValueOnce(new Error('The team change failed.'));
    const state = await opened(db, playerId);
    const before = await everything(db, playerId);

    await expect(saveIdentity(state, formOf({ name: 'Renamed', team: team.sent }))).rejects.toThrow(
      'The team change failed.',
    );

    await expect(everything(db, playerId)).resolves.toStrictEqual(before);
    expect(before.player).toMatchObject({ displayName: ANSEL, variants: [] });
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-IHM-18] refuses a stale save, even of a blank name, with the player as he now stands and his version for the next save, keeping no error of the last answer', async () => {
    const state = await opened(db, playerId);
    const previewed = await submit(state, formOf({ name: ANSEL, birthday: '10-23' }));
    await submit(state, formOf({ name: 'Ansel Q. Varga', variants: [ANCHOR] }));
    const now = await opened(db, playerId);

    const dirty = { ...nextState(previewed, state), ...LAST_REFUSAL };
    const stale = await submit(dirty, formOf({ name: '' }));
    // One refresh, that of the save made elsewhere: none for the preview nor for the refusal.
    expect(refresh).toHaveBeenCalledOnce();
    const again = await submit(nextState(stale, state), formOf({ name: 'Ansel R. Varga' }));

    expect(stale).toStrictEqual({
      state: {
        ...now,
        preview: { birthday: ON_THE_23RD, counts: NO_CHANGE },
        current: {
          displayName: 'Ansel Q. Varga',
          variants: [ANCHOR, { kind: 'spelling', text: ANSEL, isAmbiguous: false }],
          birthday: ON_THE_26TH,
          teamId: null,
        },
      },
    });
    expect(again).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ displayName: 'Ansel R. Varga' });
  });

  it('[CL-IHM-18] [CL-JOU-16] [CL-JOU-20] judges the next saves against the birthday and team changed elsewhere, previewing again a birthday previewed before, keeping the current version shown', async () => {
    const team = await firstTeam(db);
    const state = await opened(db, playerId);
    const keptInput = formOf({ name: ANSEL, birthday: '10-24', team: '' });
    const first = await submit(state, keptInput);
    await db.transaction(async (tx) => {
      const change = { displayName: ANSEL, variants: [], birthday: ON_THE_23RD };
      await updateIdentity(tx, playerId, { ...change, expectedVersion: state.shown.version });
      await enterTeamChange(tx, playerId, team.id);
    });
    const now = await opened(db, playerId);

    const stale = await submit(nextState(first, state), keptInput);
    const preview = await submit(nextState(stale, state), keptInput);
    const saved = await submit(nextState(preview, state), keptInput);

    const current = { displayName: ANSEL, variants: [], birthday: ON_THE_23RD, teamId: team.id };
    expect([stale, preview]).toStrictEqual([
      { state: { ...now, current } },
      { state: { ...now, current, preview: { birthday: ON_THE_24TH, counts: NO_CHANGE } } },
    ]);
    expect(saved).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(everything(db, playerId)).resolves.toMatchObject({
      player: { birthday: ON_THE_24TH, teamId: null },
      teamChanges: [
        { newTeamId: team.id, origin: 'entered' },
        { newTeamId: null, origin: 'entered' },
      ],
    });
  });

  it('[CL-IHM-19] says that a player who is not followed no longer exists, at the preview and at the save, keeping no error of the last answer', async () => {
    const clean = { playerId: UNKNOWN_PLAYER, shown: { version: 0, birthday: null, teamId: null } };
    const state = { ...clean, ...LAST_REFUSAL };

    const preview = await submit(state, formOf({ name: ANSEL, birthday: '10-23' }));
    const save = await submit(state, formOf({ name: ANSEL, birthday: '' }));

    expect([preview, save]).toStrictEqual([
      { state: { ...clean, message: GONE } },
      { state: { ...clean, message: GONE } },
    ]);
  });

  it('[JOU-09] [CA-JOU-06] saves a variant shared with a nickname of another followed player and stays, naming him, with no error of the last answer', async () => {
    const other = await insertPlayer(db, { source: 'p02' });
    const change = { displayName: DARIO, variants: [ANCHOR], birthday: null };
    await db.transaction(async (tx) =>
      updateIdentity(tx, other.id, { ...change, expectedVersion: other.rowVersion }),
    );
    const state = await opened(db, playerId);
    const variants = [{ kind: 'spelling', text: 'the anchor' }];

    const answer = await submit({ ...state, ...LAST_REFUSAL }, formOf({ name: ANSEL, variants }));

    const page = `/players/${other.id}`;
    expect(answer).toStrictEqual({
      state: {
        ...state,
        saved: { sharedNames: [{ text: 'the anchor', displayName: DARIO, page }] },
      },
    });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({
      variants: [['spelling', 'the anchor', false]],
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[TRV-58] writes nothing without an open session, and sends the device back to the screen', async () => {
    vi.mocked(requireSession).mockResolvedValueOnce(
      err({ kind: 'choose-password', redirect: '/choose-password' }),
    );

    const answer = await submit(await opened(db, playerId), formOf({ name: 'Renamed' }));

    expect(answer).toStrictEqual({ redirectedTo: `/players/${playerId}/edit` });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ displayName: ANSEL });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('saves nothing of a state or a form that no screen sends, nor without a database, keeping no error of the last answer', async () => {
    const state = await opened(db, playerId);
    const malformedState = { ...state, playerId: 'not-a-player' };
    const unknownKind = formOf({ name: 'Renamed', variants: [{ kind: 'alias', text: 'Varga' }] });
    const unknownTeam = formOf({ name: 'Renamed', team: '007' });
    vi.mocked(getDb).mockResolvedValueOnce(err({ kind: 'database-not-configured' } as const));
    const withoutDatabase = await submit(state, formOf({ name: 'Renamed' }));
    nextTransaction.finds = false;
    const transactionRefused = await submit(state, formOf({ name: 'Renamed' }));

    const answers = [
      await submit(malformedState, formOf({ name: 'Renamed' })),
      await submit({ ...state, ...LAST_REFUSAL }, unknownKind),
      await submit(state, unknownTeam),
      withoutDatabase,
      transactionRefused,
    ];

    const notStored = { state: { ...state, message: NOT_STORED } };
    expect(answers).toStrictEqual([
      { state: { ...malformedState, message: NOT_STORED } },
      notStored,
      notStored,
      notStored,
      notStored,
    ]);
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ displayName: ANSEL });
  });

  it('[CL-TAX-19] opens his page whatever the run answers, a task not active included', async () => {
    vi.mocked(requestRun).mockResolvedValueOnce({ ok: false, error: { kind: 'inactive_task' } });
    const state = await opened(db, playerId);
    const form = formOf({ name: ANSEL, birthday: '' });
    const preview = await submit(state, form);

    const answer = await submit(nextState(preview, state), form);

    expect(answer).toStrictEqual({ redirectedTo: `/players/${playerId}` });
    await expect(playerOf(db, playerId)).resolves.toMatchObject({ birthday: null });
    expect(runsRequested()).toStrictEqual(['calendar-derivation']);
  });
});
