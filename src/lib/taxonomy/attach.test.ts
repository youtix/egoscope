import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  typeIllustrationSources,
  typeOccurrences,
} from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { attachAsOccurrence } from './attach';
import { addOccurrence, receiveDetectionProposal } from './detection-proposals';
import { createProposal, editProposal } from './proposals';

import type { DetectedFact } from './detection-proposals';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const EARLIER = toEpochMs(Date.UTC(2026, 10, 23, 18, 30));
const LATER = toEpochMs(Date.UTC(2026, 10, 24, 7, 15));
const NO_FIT_REASON = 'The player publicly refused to travel with his team.';
const SECOND_JUSTIFICATION = 'The player again refused to travel with his team.';
const CONTRACT_DISPUTE = 'contract-dispute';
const HOLDOUT = 'holdout';
const REJECTED_TYPE = 'locker-room-feud';
const VALIDATED_TYPE = 'media-storm';

const FIRST_FACT: DetectedFact = {
  playerId: leaguePlayerId('p01'),
  article: {
    url: 'https://news.example.com/2026/11/23/refusal',
    outlet: 'Example News',
    title: 'A guard refuses to travel',
    publishedAt: EARLIER,
    publicationPrecision: 'exact',
  },
  justification: NO_FIT_REASON,
};
const SECOND_FACT: DetectedFact = {
  playerId: leaguePlayerId('p02'),
  article: {
    url: 'https://daily.example.org/travel',
    outlet: null,
    title: null,
    publishedAt: LATER,
    publicationPrecision: 'approximate',
  },
  justification: SECOND_JUSTIFICATION,
};
const SUGGESTION = {
  name: 'Contract dispute',
  definition: 'A public dispute between a player and his club about his contract.',
  fact: FIRST_FACT,
} as const;

/** The stored columns of an occurrence of `typeId` that copies `fact`, recorded at the start. */
function storedOccurrence(typeId: string, fact: DetectedFact, isOriginatingFact: boolean) {
  return {
    eventTypeId: typeId,
    playerId: fact.playerId,
    recordedAt: new Date(START),
    isOriginatingFact,
    justification: fact.justification,
    articleUrl: fact.article.url,
    articleOutlet: fact.article.outlet,
    articleTitle: fact.article.title,
    articlePublishedAt: new Date(fact.article.publishedAt),
    articlePublicationPrecision: fact.article.publicationPrecision,
  };
}

describe('attachAsOccurrence', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const receive = async () =>
    db.transaction(async (tx) => receiveDetectionProposal(tx, SUGGESTION));
  const add = async (entryId: string, fact: DetectedFact) =>
    db.transaction(async (tx) => addOccurrence(tx, entryId, fact));
  const attach = async (proposalId: string, entryId: string, expectedVersion = 1) =>
    db.transaction(async (tx) => attachAsOccurrence(tx, proposalId, { entryId, expectedVersion }));
  /** Saves the sheet of a proposal, which moves its version on, as another screen would. */
  const edit = async (typeId: string) =>
    db.transaction(async (tx) =>
      editProposal(tx, typeId, { sheet: { name: 'Renamed elsewhere' }, expectedVersion: 1 }),
    );

  const typeOf = async (typeId: string) => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return row;
  };

  /** Every occurrence, in the order recorded; its identifier is left to `toMatchObject`. */
  const occurrences = async () =>
    db.select().from(typeOccurrences).orderBy(asc(typeOccurrences.id));

  /** The occurrence count of a type's sheet: its occurrences other than its originating fact (TAX-18). */
  const occurrenceCount = async (typeId: string) => {
    const all = await occurrences();
    return all.filter(
      (occurrence) => occurrence.eventTypeId === typeId && !occurrence.isOriginatingFact,
    ).length;
  };

  /** One illustration source of the type `typeId`, at `position` among its sources. */
  const illustrate = async (typeId: string, position = 1) =>
    db.insert(typeIllustrationSources).values({
      eventTypeId: typeId,
      position,
      url: `https://press.example/${typeId}/${String(position)}`,
      publicationDateOn: '2026-11-20',
    });
  const sources = async () =>
    db.select().from(typeIllustrationSources).orderBy(asc(typeIllustrationSources.id));

  /** The entries of the owner's actions in the journal (TRV-41). */
  const userActions = async () =>
    db
      .select({ messageKey: journalEntries.messageKey, eventTypeId: journalEntries.eventTypeId })
      .from(journalEntries)
      .where(eq(journalEntries.category, 'user_action'));

  const insertRejected = async () =>
    insertEventType(db, {
      id: REJECTED_TYPE,
      name: 'Locker-room feud',
      status: 'rejected',
      origin: 'exploration',
      rejectionReason: 'not_clean',
    });
  const insertHoldout = async () =>
    insertEventType(db, {
      id: HOLDOUT,
      name: 'Holdout',
      status: 'proposed',
      origin: 'exploration',
    });

  it('[TAX-18] [H-TAX-12] moves the proposal’s occurrences to the entry as ordinary occurrences, the entry’s own staying', async () => {
    await insertRejected();
    await add(REJECTED_TYPE, FIRST_FACT);
    await receive();
    await add(CONTRACT_DISPUTE, SECOND_FACT);
    expect(await attach(CONTRACT_DISPUTE, REJECTED_TYPE)).toStrictEqual({ ok: true, value: 2 });
    expect(await occurrences()).toMatchObject([
      storedOccurrence(REJECTED_TYPE, FIRST_FACT, false),
      storedOccurrence(REJECTED_TYPE, FIRST_FACT, false),
      storedOccurrence(REJECTED_TYPE, SECOND_FACT, false),
    ]);
    expect(await occurrenceCount(REJECTED_TYPE)).toBe(3);
    expect(await occurrenceCount(CONTRACT_DISPUTE)).toBe(0);
  });

  it('[TAX-18] [H-TAX-12] [TAX-02] rejects the proposal as a duplicate of an existing type, with its dated transition', async () => {
    await receive();
    await db.transaction(async (tx) => createProposal(tx, 'exploration', { name: 'Holdout' }));
    expect(await attach(CONTRACT_DISPUTE, HOLDOUT)).toStrictEqual({ ok: true, value: 1 });
    expect(await typeOf(CONTRACT_DISPUTE)).toMatchObject({
      status: 'rejected',
      rejectionReason: 'duplicate_of_existing_type',
      rejectionComment: null,
      rowVersion: 2,
    });
    expect(await typeOf(HOLDOUT)).toMatchObject({ status: 'proposed', rowVersion: 1 });
    expect(await db.select().from(eventTypeStatusChanges)).toMatchObject([
      {
        eventTypeId: CONTRACT_DISPUTE,
        changedAt: new Date(START),
        fromStatus: 'proposed',
        toStatus: 'rejected',
      },
    ]);
  });

  it('[CL-TAX-16] [TAX-13] [H-TAX-12] erases the proposal’s illustration sources, and keeps the entry’s own', async () => {
    await receive();
    await insertHoldout();
    await illustrate(CONTRACT_DISPUTE, 1);
    await illustrate(CONTRACT_DISPUTE, 2);
    await illustrate(HOLDOUT);
    const written = await sources();
    const kept = written.filter((source) => source.eventTypeId === HOLDOUT);
    expect(kept).toHaveLength(1);
    expect(await attach(CONTRACT_DISPUTE, HOLDOUT)).toStrictEqual({ ok: true, value: 1 });
    expect(await sources()).toStrictEqual(kept);
  });

  it('[TAX-18] [H-TAX-12] [TAX-02] [TRV-41] journals the rejection as the one entry of the owner’s actions, the identifier of the rejected proposal staying taken', async () => {
    await insertRejected();
    await receive();
    await attach(CONTRACT_DISPUTE, REJECTED_TYPE);
    expect(await userActions()).toStrictEqual([
      { messageKey: 'type_rejected', eventTypeId: CONTRACT_DISPUTE },
    ]);
    expect(await receive()).toStrictEqual({
      ok: true,
      value: { typeId: `${CONTRACT_DISPUTE}-2`, created: true },
    });
  });

  it.each([
    {
      refused: 'a proposal that does not exist',
      proposalId: 'no-such-type',
      entryId: CONTRACT_DISPUTE,
      error: { kind: 'no_longer_exists' },
    },
    {
      refused: 'a proposal no longer proposed',
      proposalId: REJECTED_TYPE,
      entryId: CONTRACT_DISPUTE,
      error: { kind: 'not_proposed', status: 'rejected' },
    },
    {
      refused: 'a validated type as the proposal',
      proposalId: VALIDATED_TYPE,
      entryId: CONTRACT_DISPUTE,
      error: { kind: 'not_proposed', status: 'validated' },
    },
    {
      refused: 'a proposal not from detection',
      proposalId: HOLDOUT,
      entryId: CONTRACT_DISPUTE,
      error: { kind: 'not_from_detection' },
    },
    {
      refused: 'the proposal itself as its entry',
      proposalId: CONTRACT_DISPUTE,
      entryId: CONTRACT_DISPUTE,
      error: { kind: 'same_type' },
    },
    {
      refused: 'an entry that does not exist',
      proposalId: CONTRACT_DISPUTE,
      entryId: 'no-such-type',
      error: { kind: 'invalid_entry', refusal: { kind: 'no_longer_exists' } },
    },
    {
      refused: 'a validated entry',
      proposalId: CONTRACT_DISPUTE,
      entryId: VALIDATED_TYPE,
      error: { kind: 'invalid_entry', refusal: { kind: 'not_an_entry', status: 'validated' } },
    },
    {
      refused: 'a calendar-derived entry',
      proposalId: CONTRACT_DISPUTE,
      entryId: BIRTHDAY,
      error: { kind: 'invalid_entry', refusal: { kind: 'handled_by_calendar' } },
    },
  ] as const)(
    '[TAX-18] [H-TAX-12] [CL-TAX-21] [CL-TAX-16] refuses $refused, and leaves everything as it was',
    async ({ proposalId, entryId, error }) => {
      await insertRejected();
      await insertEventType(db);
      await insertCalendarType(db, { status: 'proposed' });
      await insertHoldout();
      await receive();
      // A source on every type that a case attaches, so that no refusal erases one.
      for (const typeId of [CONTRACT_DISPUTE, HOLDOUT, REJECTED_TYPE, VALIDATED_TYPE]) {
        await illustrate(typeId);
      }
      const before = await sources();
      expect(await attach(proposalId, entryId)).toStrictEqual({ ok: false, error });
      expect(await typeOf(CONTRACT_DISPUTE)).toMatchObject({
        status: 'proposed',
        rowVersion: 1,
      });
      expect(await occurrences()).toMatchObject([
        storedOccurrence(CONTRACT_DISPUTE, FIRST_FACT, true),
      ]);
      expect(await sources()).toStrictEqual(before);
    },
  );

  it.each([
    {
      stale: 'onto a pending entry',
      proposalId: CONTRACT_DISPUTE,
      entryId: REJECTED_TYPE,
    },
    {
      stale: 'onto an entry that takes no occurrence',
      proposalId: CONTRACT_DISPUTE,
      entryId: VALIDATED_TYPE,
    },
    {
      stale: 'onto an entry that does not exist',
      proposalId: CONTRACT_DISPUTE,
      entryId: 'no-such-type',
    },
    { stale: 'onto itself', proposalId: CONTRACT_DISPUTE, entryId: CONTRACT_DISPUTE },
    { stale: 'of a proposal not from detection', proposalId: HOLDOUT, entryId: REJECTED_TYPE },
  ])(
    '[CL-IHM-18] refuses a stale attach $stale as changed elsewhere, and writes nothing',
    async ({ proposalId, entryId }) => {
      await insertRejected();
      await insertEventType(db);
      await insertHoldout();
      await receive();
      await edit(proposalId);
      await illustrate(proposalId);
      const current = await typeOf(proposalId);
      const before = await sources();
      expect(current).toMatchObject({
        status: 'proposed',
        name: 'Renamed elsewhere',
        rowVersion: 2,
      });
      expect(await attach(proposalId, entryId, 1)).toStrictEqual({
        ok: false,
        error: { kind: 'changed_elsewhere', current },
      });
      expect(await typeOf(proposalId)).toStrictEqual(current);
      expect(await occurrences()).toMatchObject([
        storedOccurrence(CONTRACT_DISPUTE, FIRST_FACT, true),
      ]);
      expect(await sources()).toStrictEqual(before);
    },
  );

  it('[CL-IHM-18] attaches a proposal saved since its creation at the version the screen shows', async () => {
    await insertRejected();
    await receive();
    await edit(CONTRACT_DISPUTE);
    expect(await attach(CONTRACT_DISPUTE, REJECTED_TYPE, 2)).toStrictEqual({ ok: true, value: 1 });
    expect(await typeOf(CONTRACT_DISPUTE)).toMatchObject({ status: 'rejected', rowVersion: 3 });
  });

  it('[CL-IHM-18] answers a stale attach of a proposal that is no longer proposed with its status', async () => {
    await insertRejected();
    await receive();
    expect(await attach(REJECTED_TYPE, CONTRACT_DISPUTE, 0)).toStrictEqual({
      ok: false,
      error: { kind: 'not_proposed', status: 'rejected' },
    });
  });
});
