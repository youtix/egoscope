import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articles,
  classificationFacts,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  typeIllustrationSources,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventType,
  insertPlayer,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { rejectType, reopenType } from './sheet-block-actions';

import type { Database } from '@/lib/db';

const { requireSession, refresh, requestRun } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    releaseRejectedProposalArticles: vi.fn(original.releaseRejectedProposalArticles),
  };
});
// Neither decision records work for a scheduled task, so neither asks for a run.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// The key under which `@/lib/db` keeps the process database, which `transaction()` opens:
// each test puts its own database there, and Vitest takes it away before the next test.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'sideline-dispute';
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
// A fact linked to a proposal, a known entry, so that it describes nothing itself (DET-34).
const LINKED = { outcome: 'linked_to_proposal', notRelevantReason: null } as const;
const NOTHING_NEW = { detectionConfidence: null, description: null, novelty: null };
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const NOT_SAVED = {
  status: 'failed',
  message: 'The decision could not be saved right now: try again in a few minutes.',
  fieldErrors: {},
};
const LOGIN = '/login?next=%2Ftypes%2Fsideline-dispute';
// The default of `events.maxDescriptionLength` (DSN-20).
const MAX_LENGTH = 200;

/**
 * A database of the test's own at a fixed instant, which `transaction()` of `@/lib/db`
 * opens as the process database, so that the actions run in a real transaction.
 */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db: database.db })]]));
  return database.db;
}

/** A research proposal, of an exploration by default, with two illustration sources (TAX-03). */
async function proposal(db: Database, origin: 'exploration' | 'detection' = 'exploration') {
  const type = await insertEventType(db, {
    id: TYPE_ID,
    name: 'Sideline dispute',
    status: 'proposed',
    origin,
  });
  await db.insert(typeIllustrationSources).values([
    {
      eventTypeId: TYPE_ID,
      position: 1,
      url: 'https://news.example.org/sideline',
      publicationDateOn: '2026-10-14',
    },
    {
      eventTypeId: TYPE_ID,
      position: 2,
      url: 'https://sports.example.net/timeout',
      publicationDateOn: '2026-10-15',
    },
  ]);
  return type;
}

/** What detection holds of the linked article: its fact, its state and its retention clock. */
async function linkedArticle(db: Database) {
  const { outcome, notRelevantReason } = classificationFacts;
  const { processingStatus, retentionClockStartedAt } = articles;
  return [
    await db.select({ outcome, notRelevantReason }).from(classificationFacts),
    await db.select({ processingStatus, retentionClockStartedAt }).from(articles),
  ];
}

const STILL_LINKED = [
  [LINKED],
  [{ processingStatus: 'linked_to_proposal', retentionClockStartedAt: null }],
];

/** A rejected type, which a rejection of the proposal left. */
async function rejected(db: Database) {
  return insertEventType(db, {
    id: TYPE_ID,
    name: 'Sideline dispute',
    status: 'rejected',
    origin: 'exploration',
    rejectionReason: 'not_datable',
    rejectionComment: 'No date can be pinned.',
  });
}

/** A rejection form with `reason` and `comment`, each left out when undefined. */
function rejectionForm(reason?: string, comment?: string): FormData {
  const formData = new FormData();
  if (reason !== undefined) {
    formData.append('reason', reason);
  }
  if (comment !== undefined) {
    formData.append('comment', comment);
  }
  return formData;
}

/**
 * A proposal with an article whose one classified part holds a fact linked to it (DET-34),
 * and its rejection as not datable by the action loaded afresh for `lot`, the active lot.
 */
async function linkedProposal(lot: '1' | '2', origin?: 'exploration' | 'detection') {
  const db = await servedDatabase();
  const { rowVersion: expectedVersion } = await proposal(db, origin);
  const { id: playerId } = await insertPlayer(db);
  const { id: pressSourceId } = await insertPressSource(db);
  const overrides = { processingStatus: 'linked_to_proposal' } as const;
  const { id: articleId } = await insertArticle(db, { pressSourceId, overrides });
  const part = await insertArticlePart(db, { articleId, playerId, overrides: CLASSIFIED });
  const result = await insertClassificationResult(db, { articlePartId: part.id });
  await insertClassificationFact(db, {
    classificationResultId: result.id,
    overrides: { kind: 'known_entry', eventTypeId: TYPE_ID, ...NOTHING_NEW, ...LINKED },
  });
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  const server = await import('./sheet-block-actions');
  const detection = await import('@/lib/detection');
  return {
    db,
    reject: async () =>
      server.rejectType({ typeId: TYPE_ID, expectedVersion }, rejectionForm('not_datable')),
    release: vi.mocked(detection.releaseRejectedProposalArticles),
  };
}

/** Everything that a decision writes about the type: its row, its transitions, its sources and the journal. */
async function traces(db: Database) {
  return {
    type: await db
      .select({
        status: eventTypes.status,
        version: eventTypes.rowVersion,
        reason: eventTypes.rejectionReason,
        comment: eventTypes.rejectionComment,
      })
      .from(eventTypes)
      .where(eq(eventTypes.id, TYPE_ID)),
    transitions: await db
      .select({ from: eventTypeStatusChanges.fromStatus, to: eventTypeStatusChanges.toStatus })
      .from(eventTypeStatusChanges)
      .where(eq(eventTypeStatusChanges.eventTypeId, TYPE_ID))
      .orderBy(asc(eventTypeStatusChanges.id)),
    sources: await db
      .select({ url: typeIllustrationSources.url })
      .from(typeIllustrationSources)
      .where(eq(typeIllustrationSources.eventTypeId, TYPE_ID))
      .orderBy(asc(typeIllustrationSources.position)),
    journal: await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.eventTypeId, TYPE_ID))
      .orderBy(asc(journalEntries.id)),
  };
}

// The type as the "changed elsewhere" notice shows it: a proposal, its sheet the factory's.
const SHOWN_PROPOSAL = [
  ['Status', 'Proposed'],
  ['Name', 'Sideline dispute'],
  ['Definition', 'Wide coverage of one player by the press in a short time.'],
  ['Inclusion criteria', 'Three outlets or more write about the player within two days.'],
  ['Exclusion criteria', 'The routine coverage of a game.'],
  ['Dating rule', 'The day of the first article.'],
  ['Known in advance', 'No'],
  ['Coverage threshold, outlets', 'None'],
  ['Coverage threshold, days', 'None'],
  ['Example', 'A player leads every sports page for two days.'],
  ['Documentation difficulty', 'Medium'],
  ['Caution notes', 'None'],
  ['Intimate subject', 'No'],
  ['Criterion switched off', 'None'],
];

describe('the decisions of the type sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
    requestRun.mockReset();
  });

  describe('rejectType', () => {
    it('[TAX-10] [TAX-13] [CL-TAX-11] [CL-TAX-16] rejects a proposal with its reason and its trimmed comment, erases its sources, then refreshes the page and asks for no run', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);

      const state = await rejectType(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        rejectionForm('duplicate_of_existing_type', '  Same as the media storm.  '),
      );

      expect(state).toStrictEqual({ status: 'succeeded', message: 'Proposal rejected' });
      expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/sideline-dispute');
      expect(refresh).toHaveBeenCalledOnce();
      expect(requestRun).toHaveBeenCalledTimes(0);
      await expect(traces(db)).resolves.toStrictEqual({
        type: [
          {
            status: 'rejected',
            version: type.rowVersion + 1,
            reason: 'duplicate_of_existing_type',
            comment: 'Same as the media storm.',
          },
        ],
        transitions: [{ from: 'proposed', to: 'rejected' }],
        sources: [],
        journal: [{ key: 'type_rejected' }],
      });
    });

    it('[TAX-13] [CL-TAX-11] rejects without a comment: a blank one stores none', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);

      await rejectType(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        rejectionForm('other'),
      );

      await expect(traces(db)).resolves.toMatchObject({
        type: [{ status: 'rejected', reason: 'other', comment: null }],
      });
    });

    it.each([
      ['no reason', undefined],
      ['a reason outside the closed list', 'bored'],
    ])(
      '[TAX-13] refuses %s on its field, before anything is read, and keeps the proposal as it was',
      async (_case, reason) => {
        const db = await servedDatabase();
        const type = await proposal(db);
        const before = await traces(db);

        const state = await rejectType(
          { typeId: TYPE_ID, expectedVersion: type.rowVersion },
          rejectionForm(reason, 'A comment.'),
        );

        expect(state).toStrictEqual({
          status: 'failed',
          message: 'Choose a reason for the rejection from the list.',
          fieldErrors: { reason: ['Choose a reason for the rejection from the list.'] },
        });
        expect(refresh).not.toHaveBeenCalled();
        await expect(traces(db)).resolves.toStrictEqual(before);
      },
    );

    it.each([
      [
        'a quotation mark',
        'It says "never".',
        'The comment contains a quotation mark ("): remove it.',
      ],
      [
        'more characters than the maximum',
        'x'.repeat(MAX_LENGTH + 1),
        'The comment has 201 characters, more than the maximum of 200: shorten it.',
      ],
    ])(
      '[CL-TAX-11] refuses a comment with %s on its field and rolls everything back: row, transitions, sources and journal unchanged',
      async (_case, comment, message) => {
        const db = await servedDatabase();
        const type = await proposal(db);
        const before = await traces(db);

        const state = await rejectType(
          { typeId: TYPE_ID, expectedVersion: type.rowVersion },
          rejectionForm('not_clean', comment),
        );

        expect(state).toStrictEqual({
          status: 'failed',
          message,
          fieldErrors: { comment: [message] },
        });
        expect(refresh).not.toHaveBeenCalled();
        await expect(traces(db)).resolves.toStrictEqual(before);
      },
    );

    it('[CL-TAX-11] says each thing to put right in a comment, in one message for the form and one by one for its field', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);
      const comment = `"${'x'.repeat(MAX_LENGTH)}"`;
      const messages = [
        'The comment has 202 characters, more than the maximum of 200: shorten it.',
        'The comment contains a quotation mark ("): remove it.',
      ];

      await expect(
        rejectType(
          { typeId: TYPE_ID, expectedVersion: type.rowVersion },
          rejectionForm('not_clean', comment),
        ),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: messages.join(' '),
        fieldErrors: { comment: messages },
      });
    });

    it('[CL-IHM-18] refuses a stale version, even with a comment it would refuse, and shows the proposal as it now stands, unchanged', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);
      const before = await traces(db);

      const state = await rejectType(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion - 1 },
        rejectionForm('not_clean', 'It says "never".'),
      );

      expect(state).toStrictEqual({
        status: 'changed_elsewhere',
        message: CHANGED_ELSEWHERE,
        current: { version: type.rowVersion, facts: SHOWN_PROPOSAL },
      });
      expect(refresh).not.toHaveBeenCalled();
      await expect(traces(db)).resolves.toStrictEqual(before);
    });

    it('[TAX-10] [CL-IHM-18] refuses a type that is no longer a proposal, with its status, and changes nothing', async () => {
      const db = await servedDatabase();
      const type = await rejected(db);
      const before = await traces(db);

      const state = await rejectType(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        rejectionForm('not_clean'),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message:
          'This type is no longer a proposal (its status is now Rejected): reload the screen to see it.',
        fieldErrors: {},
      });
      await expect(traces(db)).resolves.toStrictEqual(before);
    });

    it('[CL-IHM-19] refuses a type that no longer exists', async () => {
      await servedDatabase();

      await expect(
        rejectType({ typeId: TYPE_ID, expectedVersion: 1 }, rejectionForm('not_clean')),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: 'This item no longer exists',
        fieldErrors: {},
      });
    });

    it('[TRV-58] sends a device without a session to the login page, which comes back to the sheet, and changes nothing', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);
      const before = await traces(db);
      requireSession.mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: LOGIN, ended: null },
      });

      await expect(
        rejectType({ typeId: TYPE_ID, expectedVersion: type.rowVersion }, rejectionForm('other')),
      ).rejects.toStrictEqual(new Redirected(LOGIN));
      await expect(traces(db)).resolves.toStrictEqual(before);
    });

    it('[TRV-58] judges the session before the form: a rejection without a reason goes to the login page too, or cannot be saved when the session cannot be read', async () => {
      requireSession.mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: LOGIN, ended: null },
      });

      await expect(
        rejectType({ typeId: TYPE_ID, expectedVersion: 1 }, rejectionForm()),
      ).rejects.toStrictEqual(new Redirected(LOGIN));

      requireSession.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
      await expect(
        rejectType({ typeId: TYPE_ID, expectedVersion: 1 }, rejectionForm()),
      ).resolves.toStrictEqual(NOT_SAVED);
    });

    it('says that the decision could not be saved when the session cannot be read, and changes nothing', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);
      const before = await traces(db);
      requireSession.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      await expect(
        rejectType({ typeId: TYPE_ID, expectedVersion: type.rowVersion }, rejectionForm('other')),
      ).resolves.toStrictEqual(NOT_SAVED);
      await expect(traces(db)).resolves.toStrictEqual(before);
    });

    it('says that the decision could not be saved when no database is configured', async () => {
      // A preview with the fakes switch, the one valid Vercel configuration without a
      // database URL, on a server that has opened no database: `transaction()` itself finds none.
      vi.resetModules();
      vi.stubGlobal(OPENED_DATABASES, undefined);
      vi.stubEnv('VERCEL_ENV', 'preview');
      vi.stubEnv('EGOSCOPE_FAKES', 'all');
      const server = await import('./sheet-block-actions');

      await expect(
        server.rejectType({ typeId: TYPE_ID, expectedVersion: 1 }, rejectionForm('other')),
      ).resolves.toStrictEqual(NOT_SAVED);
      expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/sideline-dispute');
      expect(refresh).not.toHaveBeenCalled();
    });
  });

  describe('rejectType, for the articles linked to the proposal', () => {
    it.each(['detection', 'exploration'] as const)(
      '[DET-36] [TAX-19] makes the article linked to a proposal of origin %s not relevant from Lot 2, its retention starting at the rejection, and asks for no run',
      async (origin) => {
        const { db, reject } = await linkedProposal('2', origin);

        await expect(reject()).resolves.toStrictEqual({
          status: 'succeeded',
          message: 'Proposal rejected',
        });

        await expect(traces(db)).resolves.toMatchObject({
          type: [{ status: 'rejected', reason: 'not_datable' }],
        });
        await expect(linkedArticle(db)).resolves.toStrictEqual([
          [{ outcome: 'not_relevant', notRelevantReason: 'proposal_rejected' }],
          [{ processingStatus: 'not_relevant', retentionClockStartedAt: new Date(AT) }],
        ]);
        expect(requestRun).toHaveBeenCalledTimes(0);
      },
    );

    it('[DET-36] leaves the linked article as it is in Lot 1, where the proposal alone is rejected', async () => {
      const { db, reject } = await linkedProposal('1', 'detection');

      await reject();

      await expect(traces(db)).resolves.toMatchObject({ type: [{ status: 'rejected' }] });
      await expect(linkedArticle(db)).resolves.toStrictEqual(STILL_LINKED);
    });

    it('[DET-36] [TAX-19] rolls the rejection back when the release is refused, and says on the whole form that the decision could not be saved, never that its reason is missing', async () => {
      const { db, reject, release } = await linkedProposal('2', 'detection');
      const before = await traces(db);
      release.mockResolvedValueOnce({ ok: false, error: 'reason_missing' });

      await expect(reject()).resolves.toStrictEqual(NOT_SAVED);

      expect(refresh).not.toHaveBeenCalled();
      await expect(traces(db)).resolves.toStrictEqual(before);
      await expect(linkedArticle(db)).resolves.toStrictEqual(STILL_LINKED);
    });
  });

  describe('reopenType', () => {
    it('[TAX-10] [TAX-14] reopens a rejected type as a proposal without its reason and comment, then refreshes the page and asks for no run', async () => {
      const db = await servedDatabase();
      const type = await rejected(db);

      const state = await reopenType({ typeId: TYPE_ID, expectedVersion: type.rowVersion });

      expect(state).toStrictEqual({ status: 'succeeded', message: 'Type reopened as a proposal' });
      expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/sideline-dispute');
      expect(refresh).toHaveBeenCalledOnce();
      expect(requestRun).toHaveBeenCalledTimes(0);
      await expect(traces(db)).resolves.toStrictEqual({
        type: [{ status: 'proposed', version: type.rowVersion + 1, reason: null, comment: null }],
        transitions: [{ from: 'rejected', to: 'proposed' }],
        sources: [],
        journal: [{ key: 'type_reopened' }],
      });
    });

    it('[CL-IHM-18] refuses a stale version and shows the type as it now stands, unchanged', async () => {
      const db = await servedDatabase();
      const type = await rejected(db);
      const before = await traces(db);

      const state = await reopenType({ typeId: TYPE_ID, expectedVersion: type.rowVersion + 1 });

      expect(state).toMatchObject({
        status: 'changed_elsewhere',
        current: {
          version: type.rowVersion,
          facts: [['Status', 'Rejected'], ...SHOWN_PROPOSAL.slice(1)],
        },
      });
      expect(refresh).not.toHaveBeenCalled();
      await expect(traces(db)).resolves.toStrictEqual(before);
    });

    it('[TAX-10] [CL-IHM-18] refuses a type that is no longer rejected, with its status, and changes nothing', async () => {
      const db = await servedDatabase();
      const type = await proposal(db);
      const before = await traces(db);

      await expect(
        reopenType({ typeId: TYPE_ID, expectedVersion: type.rowVersion }),
      ).resolves.toStrictEqual({
        status: 'failed',
        message:
          'This type is no longer rejected (its status is now Proposed): reload the screen to see it.',
        fieldErrors: {},
      });
      await expect(traces(db)).resolves.toStrictEqual(before);
    });
  });
});
