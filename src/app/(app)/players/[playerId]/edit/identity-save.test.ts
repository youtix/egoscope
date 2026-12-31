import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articleParts,
  calendarDerivationRequests,
  createTestDatabase,
  followedPlayers,
  journalEntries,
  playerNameVariants,
  playerTeamChanges,
  serveTestDatabase,
  transaction,
} from '@/lib/db';
import { teams } from '@/lib/games';
import { err, ok } from '@/lib/result';
import { variantField } from '@/lib/screen-parts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { IdentityFormState, IdentityInput } from './schema';
import type { requestDerivation as RequestDerivation } from '@/lib/calendar-events';
import type { Database } from '@/lib/db';
import type { reprefilterForVariant as ReprefilterForVariant } from '@/lib/detection';
import type { NewNameVariant } from '@/lib/players';

// The doubles are hoisted: the file under test is loaded afresh under each lot, and the
// mocked modules that it then imports are these. The two re-prefilters and the derivation
// request stay the real ones, watched, so that a test sees what was asked and can make one
// refuse.
const doubles = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn(),
  reprefilterForPlayer: vi.fn(),
  reprefilterForVariant: vi.fn<typeof ReprefilterForVariant>(),
  // The real re-prefilter of a variant, which a test runs before it makes a later call refuse.
  realVariantRead: vi.fn<typeof ReprefilterForVariant>(),
  requestDerivation: vi.fn<typeof RequestDerivation>(),
  realDerivationRequest: vi.fn<typeof RequestDerivation>(),
}));
vi.mock(import('@/lib/calendar-events'), async (importOriginal) => {
  const actual = await importOriginal();
  doubles.realDerivationRequest.mockImplementation(actual.requestDerivation);
  doubles.requestDerivation.mockImplementation(actual.requestDerivation);
  return { ...actual, requestDerivation: doubles.requestDerivation };
});
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const actual = await importOriginal();
  doubles.realVariantRead.mockImplementation(actual.reprefilterForVariant);
  doubles.reprefilterForVariant.mockImplementation(actual.reprefilterForVariant);
  return {
    ...actual,
    reprefilterForPlayer: doubles.reprefilterForPlayer,
    reprefilterForVariant: doubles.reprefilterForVariant,
  };
});
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: doubles.requireSession,
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: doubles.requestRun,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: doubles.refresh,
}));

// 9 November 2026, noon UTC.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const YESTERDAY = new Date(NOW - 86_400_000);
const SEASON = '2026-27';
const ANSEL = 'Ansel Varga';
const RENAMED = 'Ansel Vargas';
const BIRTHDAY = { month: 10, day: 26 };
const ANCHOR: NewNameVariant = { kind: 'nickname', text: 'The Anchor', isAmbiguous: false };
const NOT_STORED = 'The app cannot save this identity right now: try again in a few minutes.';
const QUEUED = { status: 'pending', queueEntryKind: 'automatic_reclassification' };

type Lot = '1' | '2';

/** The file under test, loaded afresh under the lot switch at `lot`, which is read once. */
async function saveInAt(lot: Lot) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  const { saveIn } = await import('./identity-save');
  return saveIn;
}

/** An article that the prefilter left not relevant the day before, under `title`. */
async function leftNotRelevant(db: Database, title: string): Promise<number> {
  const source = await insertPressSource(db);
  const { id } = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title,
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: YESTERDAY,
      retainedPublishedAt: YESTERDAY,
      firstCollectedAt: YESTERDAY,
    },
  });
  return id;
}

/** The parts of the article `articleId`, by their state. */
const partsOf = async (db: Database, articleId: number) =>
  db
    .select({ status: articleParts.status, queueEntryKind: articleParts.queueEntryKind })
    .from(articleParts)
    .where(eq(articleParts.articleId, articleId));

/** Gives the player `playerId` the variant `text`, a name that was his before the save. */
async function alreadyHas(db: Database, playerId: string, text: string): Promise<void> {
  await db.insert(playerNameVariants).values({
    playerId,
    kind: 'spelling',
    text,
    normalizedText: text.toLowerCase(),
    isAmbiguous: false,
  });
}

/** What the form showed of the player, who has no team. */
const shownOf = (playerId: string, version: number): IdentityFormState => ({
  playerId,
  shown: { version, birthday: BIRTHDAY, teamId: null },
});

/** The identity that a save sends: by default, his own, unchanged. */
const inputOf = (changes: Partial<IdentityInput> = {}): IdentityInput => ({
  displayName: ANSEL,
  variants: [],
  birthday: BIRTHDAY,
  teamId: null,
  ...changes,
});

/** What the re-prefilter of a variant was asked for, without the transaction of each call. */
const variantsRead = () => doubles.reprefilterForVariant.mock.calls.map((call) => call.slice(1));

/** The player and what a save writes beside him. */
const everything = async (db: Database) => ({
  players: await db.select().from(followedPlayers),
  variants: await db.select().from(playerNameVariants).orderBy(asc(playerNameVariants.id)),
  teamChanges: await db.select().from(playerTeamChanges),
  derivations: await db.select().from(calendarDerivationRequests),
  journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
  parts: await db.select().from(articleParts),
});

describe('saveIn', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let version: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    const player = await insertPlayer(db, { source: 'p01' });
    playerId = player.id;
    version = player.rowVersion;
    doubles.requireSession.mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    doubles.requestRun.mockReset().mockResolvedValue({ ok: true, deferred: false });
    doubles.refresh.mockReset();
    doubles.reprefilterForPlayer.mockClear();
    doubles.reprefilterForVariant.mockClear();
    doubles.requestDerivation.mockClear();
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves `input` under the lot switch at `lot`, as the action does, in one transaction. */
  async function saveAt(lot: Lot, input: IdentityInput) {
    const saveIn = await saveInAt(lot);
    const saved = await transaction(async (tx) => saveIn(tx, shownOf(playerId, version), input));
    expect(saved.ok).toBe(true);
  }

  /** A rename that adds a nickname, and one article for each name, the older variant included. */
  async function renameWithArticles() {
    await alreadyHas(db, playerId, 'Varga');
    const articles = {
      renamed: await leftNotRelevant(db, `${RENAMED} returns`),
      nickname: await leftNotRelevant(db, 'The Anchor holds the line'),
      older: await leftNotRelevant(db, 'Varga scores 30'),
    };
    const variants: readonly NewNameVariant[] = [
      { kind: 'spelling', text: 'Varga', isAmbiguous: false },
      ANCHOR,
    ];
    return { articles, input: inputOf({ displayName: RENAMED, variants }) };
  }

  it('[JOU-09] [DET-07] while Lot 2 is active, reads the articles again under each name that was not his, the new display name among them, and under no other', async () => {
    const { articles, input } = await renameWithArticles();

    await saveAt('2', input);

    expect(variantsRead()).toStrictEqual([
      [playerId, RENAMED],
      [playerId, 'The Anchor'],
    ]);
    expect(doubles.reprefilterForPlayer).toHaveBeenCalledTimes(0);
    await expect(
      Promise.all(
        [articles.renamed, articles.nickname, articles.older].map(async (id) => partsOf(db, id)),
      ),
    ).resolves.toStrictEqual([[QUEUED], [QUEUED], []]);
  });

  it('[JOU-09] [DET-07] while Lot 1 is active, reads nothing again, on articles that cite his new names', async () => {
    const { articles, input } = await renameWithArticles();

    await saveAt('1', input);

    expect(variantsRead()).toStrictEqual([]);
    await expect(
      Promise.all([articles.renamed, articles.nickname].map(async (id) => partsOf(db, id))),
    ).resolves.toStrictEqual([[], []]);
  });

  it('[JOU-09] reads nothing again when only the ambiguous mark of a variant changes', async () => {
    await alreadyHas(db, playerId, 'Ash');
    const article = await leftNotRelevant(db, 'Ash shines again');

    await saveAt(
      '2',
      inputOf({ variants: [{ kind: 'spelling', text: 'Ash', isAmbiguous: true }] }),
    );

    expect(variantsRead()).toStrictEqual([]);
    await expect(partsOf(db, article)).resolves.toStrictEqual([]);
  });

  it('[DET-07] [CL-DET-29] reads again after the team entry of the same save, whose team is the clue of a new ambiguous name', async () => {
    await insertLeagueSeason(db, SEASON);
    const [team] = await teams(db);
    const article = await leftNotRelevant(db, `Ash lifts the ${team?.name ?? ''}`);
    const variants: readonly NewNameVariant[] = [
      { kind: 'nickname', text: 'Ash', isAmbiguous: true },
    ];

    await saveAt('2', inputOf({ variants, teamId: team?.teamId ?? null }));

    await expect(partsOf(db, article)).resolves.toStrictEqual([QUEUED]);
  });

  it('[JOU-09] [DET-07] saves nothing when the re-prefilter of a name refuses: names and team unchanged, no run asked, and the sentence of a save that cannot be made', async () => {
    await insertLeagueSeason(db, SEASON);
    const [team] = await teams(db);
    await leftNotRelevant(db, `${RENAMED} returns`);
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    const { saveIdentity } = await import('./actions');
    // The first name is read, and its article queued, before the second refuses.
    doubles.reprefilterForVariant
      .mockImplementationOnce(doubles.realVariantRead)
      .mockResolvedValueOnce(err('article_not_found'));
    const state = shownOf(playerId, version);
    const form = new FormData();
    form.set('displayName', RENAMED);
    form.set('team', String(team?.teamId));
    form.set('birthday', '10-26');
    form.set(variantField(0, 'kind'), ANCHOR.kind);
    form.set(variantField(0, 'text'), ANCHOR.text);
    const before = await everything(db);

    const answer = await saveIdentity(state, form);

    expect(answer).toStrictEqual({ ...state, message: NOT_STORED });
    expect(variantsRead()).toHaveLength(2);
    await expect(everything(db)).resolves.toStrictEqual(before);
    expect(doubles.requestRun).toHaveBeenCalledTimes(0);
    expect(doubles.refresh).toHaveBeenCalledTimes(0);
  });
  it('[CL-JOU-03] [CL-TAX-19] saves nothing when a derivation request refuses: the player, the team and the requests unchanged, no run asked, and the sentence of a save that cannot be made', async () => {
    await insertLeagueSeason(db, SEASON);
    const [team] = await teams(db);
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    const { saveIdentity } = await import('./actions');
    // The request of the birthday is recorded before that of the team entry refuses.
    doubles.requestDerivation
      .mockImplementationOnce(doubles.realDerivationRequest)
      .mockResolvedValueOnce(err('not_calendar_derived'));
    const counts = { eventsAdded: 0, casesAdded: 0, eventsDropped: 0, casesDropped: 0 };
    const state: IdentityFormState = {
      ...shownOf(playerId, version),
      preview: { birthday: { month: 10, day: 23 }, counts },
    };
    const form = new FormData();
    form.set('displayName', RENAMED);
    form.set('team', String(team?.teamId));
    form.set('birthday', '10-23');
    const before = await everything(db);

    const answer = await saveIdentity(state, form);

    expect(answer).toStrictEqual({ ...state, message: NOT_STORED });
    expect(doubles.requestDerivation.mock.calls.map((call) => call.slice(1))).toStrictEqual([
      [{ kind: 'full', player: playerId, cause: 'birthday_changed' }],
      [{ kind: 'full', player: playerId, cause: 'team_change_entered' }],
    ]);
    await expect(everything(db)).resolves.toStrictEqual(before);
    expect(doubles.requestRun).toHaveBeenCalledTimes(0);
    expect(doubles.refresh).toHaveBeenCalledTimes(0);
  });
});
