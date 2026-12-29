import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, followedPlayers, typeOccurrences } from '@/lib/db';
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
import {
  addOccurrence,
  detachOccurrence,
  eraseOccurrencesOf,
  receiveDetectionProposal,
} from './detection-proposals';
import { occurrencesOf } from './occurrences';

import type { DetectedFact } from './detection-proposals';
import type { Database } from '@/lib/db';
import type { PlayerRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const TWO_HOURS_BEFORE = toEpochMs(Date.UTC(2026, 10, 25, 7, 0));
const TWO_HOURS_AFTER = toEpochMs(Date.UTC(2026, 10, 25, 11, 0));
const PUBLISHED = toEpochMs(Date.UTC(2026, 10, 23, 18, 30));
const PUBLISHED_UNDATED = toEpochMs(Date.UTC(2026, 10, 24, 7, 15));
const CONTRACT_DISPUTE = 'contract-dispute';
const REJECTED_TYPE = 'locker-room-feud';
const VALIDATED_TYPE = 'media-storm';

const FIRST_ARTICLE = {
  url: 'https://news.example.com/2026/11/23/refusal',
  outlet: 'Example News',
  title: 'A guard refuses to travel',
  publishedAt: PUBLISHED,
  publicationPrecision: 'exact',
} as const;
const BARE_ARTICLE = {
  url: 'https://daily.example.org/travel',
  outlet: null,
  title: null,
  publishedAt: PUBLISHED_UNDATED,
  publicationPrecision: 'none',
} as const;

const FIRST_FACT: DetectedFact = {
  playerId: leaguePlayerId('p01'),
  article: FIRST_ARTICLE,
  justification: 'The player publicly refused to travel with his team.',
};
const SECOND_FACT: DetectedFact = {
  playerId: leaguePlayerId('p02'),
  article: BARE_ARTICLE,
  justification: 'The player again refused to travel with his team.',
};
const SUGGESTION = {
  name: 'Contract dispute',
  definition: 'A public dispute between a player and his club about his contract.',
  fact: FIRST_FACT,
} as const;

describe('occurrencesOf', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let first: PlayerRow;
  let second: PlayerRow;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(START)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    first = await insertPlayer(db, { source: 'p01' });
    second = await insertPlayer(db, { source: 'p02' });
    await insertEventType(db, {
      id: REJECTED_TYPE,
      name: 'Locker-room feud',
      status: 'rejected',
      origin: 'exploration',
      rejectionReason: 'not_clean',
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  const receive = async () =>
    db.transaction(async (tx) => receiveDetectionProposal(tx, SUGGESTION));
  const add = async (entryId: string, fact: DetectedFact) =>
    db.transaction(async (tx) => addOccurrence(tx, entryId, fact));
  /** Adds the second fact to the proposal at `instant`, then puts the clock back at the start. */
  const addSecondAt = async (instant: EpochMs) => {
    const restoreClock = installFakeClock(fixedClock(instant));
    await add(CONTRACT_DISPUTE, SECOND_FACT);
    restoreClock();
  };
  /** An occurrence written directly, for the types and the rows that no operation writes. */
  const insertOccurrence = async (eventTypeId: string, justification: string | null) =>
    db.insert(typeOccurrences).values({
      eventTypeId,
      playerId: FIRST_FACT.playerId,
      recordedAt: new Date(START),
      justification,
      articleUrl: FIRST_ARTICLE.url,
      articleOutlet: FIRST_ARTICLE.outlet,
      articleTitle: FIRST_ARTICLE.title,
      articlePublishedAt: new Date(FIRST_ARTICLE.publishedAt),
      articlePublicationPrecision: FIRST_ARTICLE.publicationPrecision,
    });
  const read = async (typeId: string) => occurrencesOf(db, typeId);
  const idsOf = async (typeId: string) => {
    const listed = await read(typeId);
    return listed.map((occurrence) => occurrence.id);
  };

  it('[TAX-18] [DSN-09] [COL-20] gives every occurrence of the type, the originating one included, with its player, its justification and the copied reference of its article, and none of another type', async () => {
    await receive();
    await add(REJECTED_TYPE, SECOND_FACT);
    await add(CONTRACT_DISPUTE, SECOND_FACT);
    expect(await read(CONTRACT_DISPUTE)).toStrictEqual([
      {
        id: 1,
        isOriginatingFact: true,
        recordedAt: START,
        player: { id: first.id, displayName: first.displayName },
        justification: FIRST_FACT.justification,
        article: FIRST_ARTICLE,
      },
      {
        id: 3,
        isOriginatingFact: false,
        recordedAt: START,
        player: { id: second.id, displayName: second.displayName },
        justification: SECOND_FACT.justification,
        article: BARE_ARTICLE,
      },
    ]);
  });

  it('[TAX-18] puts the originating occurrence first, even when another was recorded before it, then the others by recording instant', async () => {
    await receive();
    await addSecondAt(TWO_HOURS_AFTER);
    await addSecondAt(TWO_HOURS_BEFORE);
    expect(await read(CONTRACT_DISPUTE)).toMatchObject([
      { id: 1, isOriginatingFact: true, recordedAt: START },
      { id: 3, isOriginatingFact: false, recordedAt: TWO_HOURS_BEFORE },
      { id: 2, isOriginatingFact: false, recordedAt: TWO_HOURS_AFTER },
    ]);
  });

  it('[TAX-18] [H-TAX-12] orders the occurrences recorded at one instant by their identifier, whatever row was written last', async () => {
    await db.transaction(async (tx) =>
      receiveDetectionProposal(tx, { ...SUGGESTION, fact: SECOND_FACT }),
    );
    await add(REJECTED_TYPE, FIRST_FACT);
    // The attach writes the proposal's row again, after the entry's own, and the player of the
    // lower identifier comes second among the players: only the identifier gives this order.
    await db.transaction(async (tx) =>
      attachAsOccurrence(tx, CONTRACT_DISPUTE, { entryId: REJECTED_TYPE, expectedVersion: 1 }),
    );
    expect(await idsOf(REJECTED_TYPE)).toStrictEqual([1, 2]);
  });

  it('[TAX-18] gives one entry per player that one article is about', async () => {
    await receive();
    await add(CONTRACT_DISPUTE, { ...SECOND_FACT, article: FIRST_ARTICLE });
    expect(await read(CONTRACT_DISPUTE)).toMatchObject([
      { player: { id: first.id }, article: FIRST_ARTICLE },
      { player: { id: second.id }, article: FIRST_ARTICLE },
    ]);
  });

  it('[TAX-18] gives a null justification for an occurrence that has none', async () => {
    await insertOccurrence(REJECTED_TYPE, null);
    expect(await read(REJECTED_TYPE)).toMatchObject([{ justification: null }]);
  });

  it('[TAX-18] [CL-TAX-21] gives an empty list for a type without occurrence, an unknown identifier and a calendar-derived type', async () => {
    await receive();
    await insertCalendarType(db);
    expect(await read(REJECTED_TYPE)).toStrictEqual([]);
    expect(await read('no-such-type')).toStrictEqual([]);
    expect(await read(BIRTHDAY)).toStrictEqual([]);
  });

  it('[TAX-18] gives the occurrences stored for a validated type', async () => {
    await insertEventType(db);
    await insertOccurrence(VALIDATED_TYPE, FIRST_FACT.justification);
    expect(await read(VALIDATED_TYPE)).toMatchObject([
      { justification: FIRST_FACT.justification, article: FIRST_ARTICLE },
    ]);
  });

  it('[DSN-34] [CL-JOU-06] gives the others, none originating, once the originating occurrence is erased, and none of a deleted player', async () => {
    await receive();
    await add(CONTRACT_DISPUTE, SECOND_FACT);
    await add(CONTRACT_DISPUTE, { ...SECOND_FACT, playerId: FIRST_FACT.playerId });
    await db.transaction(async (tx) => eraseOccurrencesOf(tx, [FIRST_ARTICLE.url]));
    expect(await read(CONTRACT_DISPUTE)).toMatchObject([
      { id: 2, isOriginatingFact: false, player: { id: second.id } },
      { id: 3, isOriginatingFact: false, player: { id: first.id } },
    ]);
    await db.delete(followedPlayers).where(eq(followedPlayers.id, second.id));
    expect(await idsOf(CONTRACT_DISPUTE)).toStrictEqual([3]);
  });

  it('[TAX-18] [H-TAX-12] reads, inside the transaction of a detach, the occurrence for its new type as originating and no longer for its former type', async () => {
    await add(REJECTED_TYPE, FIRST_FACT);
    await add(REJECTED_TYPE, SECOND_FACT);
    const [, detached] = await idsOf(REJECTED_TYPE);
    await db.transaction(async (tx) => {
      expect(await detachOccurrence(tx, detached ?? 0, { name: 'Travel refusal' })).toMatchObject({
        ok: true,
      });
      expect(await occurrencesOf(tx, REJECTED_TYPE)).toMatchObject([
        { id: 1, isOriginatingFact: false },
      ]);
      expect(await occurrencesOf(tx, 'travel-refusal')).toMatchObject([
        { id: detached, isOriginatingFact: true, article: BARE_ARTICLE },
      ]);
    });
  });
});
