import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, eventSources } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { getEvent, uncheckedSources } from './queries';
import { addSources, moveSources, recordLinkCheck, recordSpotCheck } from './sources';

import type { NewSource } from './sources';
import type { PlayerEventSource } from './views';
import type { Database } from '@/lib/db';
import type { EventSourceRow } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const MINUTE = 60_000;
const GONE = { ok: false, error: { kind: 'source_gone' } };
const DONE = { ok: true, value: undefined };
// A source of no event: the identity never gives it in these tests.
const NO_SOURCE = 999_999;

/** An untimed source published on `on`, its link and title telling it apart. */
function source(on: string, name: string): NewSource {
  return {
    url: `https://news.example.test/${name}`,
    cleanedUrl: `https://news.example.test/${name}`,
    outlet: 'Example News',
    title: `Article ${name}`,
    publicationDate: { on: toIsoDate(on), at: null },
  };
}

describe('the sources of an event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let clock: FixedClock;
  let restoreClock: () => void;
  let playerId: string;
  let importId: number;

  beforeAll(async () => {
    const database = await createTestDatabase();
    ({ db, close } = database);
    clock = fixedClock(START);
    restoreClock = installFakeClock(clock);
    ({ id: playerId } = await insertPlayer(db));
    await insertEventType(db);
    const request = await insertRequest(db, { playerId });
    ({ id: importId } = await insertImport(db, { request }));
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    restoreClock();
    await close();
  });

  /** A historical event of the player, with no source yet. */
  async function anEvent(): Promise<number> {
    const { id } = await insertHistoricalEvent(db, { playerId, originImportId: importId });
    return id;
  }

  async function add(playerEventId: number, sources: readonly NewSource[]) {
    return db.transaction(async (tx) => addSources(tx, { playerEventId, importId, sources }));
  }

  async function sourcesOf(playerEventId: number): Promise<readonly PlayerEventSource[]> {
    const playerEvent = await getEvent(db, playerEventId);
    return playerEvent?.origin === 'historical' ? playerEvent.sources : [];
  }

  /** A detected event of the player, with no source yet. */
  async function aDetectedEvent(): Promise<number> {
    const { id } = await insertDetectedEvent(db, { playerId });
    return id;
  }

  /** A source the owner supplied, published on 17 November 2026 at `hour` UTC, no zone given. */
  async function supply(
    playerEventId: number,
    name: string,
    { hour, ...columns }: Partial<EventSourceRow> & Readonly<{ hour: number }>,
  ): Promise<EventSourceRow> {
    return insertEventSource(db, {
      playerEventId,
      overrides: {
        url: `https://news.example.test/${name}?from=feed`,
        cleanedUrl: `https://news.example.test/${name}`,
        title: `Article ${name}`,
        publicationDateOn: '2026-11-17',
        publicationAt: new Date(Date.UTC(2026, 10, 17, hour)),
        publicationPrecision: 'exact',
        ...columns,
      },
    });
  }

  const rowsOf = async (playerEventId: number) =>
    db
      .select()
      .from(eventSources)
      .where(eq(eventSources.playerEventId, playerEventId))
      .orderBy(eventSources.position);

  const move = async (from: number, into: number) =>
    db.transaction(async (tx) => moveSources(tx, from, into));

  it('[DSN-08] keeps each link and title exactly as given, with its outlet and publication date', async () => {
    const playerEventId = await anEvent();
    const asPublished: NewSource = {
      url: ' https://News.example.test/2024/11/20/Forward%20Under-Fire?utm_source=feed&id=7#top ',
      cleanedUrl: 'https://news.example.test/2024/11/20/forward%20under-fire?id=7',
      outlet: 'Example News',
      title: '  «Forward» under FIRE — l’équipe   doubts him ',
      publicationDate: {
        on: toIsoDate('2024-11-19'),
        at: toEpochMs(Date.UTC(2024, 10, 20, 3, 45)),
        offsetMinutes: -480,
      },
    };
    const ids = await add(playerEventId, [
      // @ts-expect-error -- a source has no field for an excerpt of the article.
      { ...asPublished, excerpt: 'The first paragraph of the article.' },
    ]);

    expect(await sourcesOf(playerEventId)).toStrictEqual([
      {
        sourceId: ids[0],
        position: 1,
        ...asPublished,
        addedByImportId: importId,
        addedAt: START,
        linkStatus: null,
        linkCheckedAt: null,
        spotCheckVerdict: null,
      },
    ]);
  });

  it('[DSN-08] [CL-IMP-16] numbers the sources by date, timed ones first by instant, full ties in their order', async () => {
    const playerEventId = await anEvent();
    const [first] = await add(playerEventId, [source('2024-11-20', 'kept-first')]);
    const timed: NewSource = {
      ...source('2024-11-20', 'timed'),
      publicationDate: {
        on: toIsoDate('2024-11-20'),
        at: toEpochMs(Date.UTC(2024, 10, 20, 15, 0)),
        offsetMinutes: 0,
      },
    };
    const added = await add(playerEventId, [
      source('2024-11-21', 'later'),
      timed,
      source('2024-11-19', 'older'),
      source('2024-11-20', 'tied'),
    ]);
    const [later, timedId, older, tied] = added;
    const ordered = await sourcesOf(playerEventId);

    expect(added).toHaveLength(4);
    expect(ordered.map(({ sourceId, position }) => [position, sourceId])).toStrictEqual([
      [1, older],
      [2, timedId],
      [3, first],
      [4, tied],
      [5, later],
    ]);
  });

  it('[DSN-08] records the instant of a link check, and not_found only for a page found missing', async () => {
    // Every source of the earlier tests is checked first.
    const earlier = await uncheckedSources(db, NO_SOURCE);
    await Promise.all(earlier.map(async ({ sourceId }) => recordLinkCheck(db, sourceId, null)));
    const playerEventId = await anEvent();
    const [missing, answered, unchecked] = await add(playerEventId, [
      source('2024-11-20', 'missing'),
      source('2024-11-20', 'answered'),
      source('2024-11-20', 'unchecked'),
    ]);
    const before = await uncheckedSources(db, 2);
    clock.advance(MINUTE);
    const results = [
      await recordLinkCheck(db, missing ?? 0, 'not_found'),
      await recordLinkCheck(db, answered ?? 0, null),
    ];
    const after = await uncheckedSources(db, 10);
    const checked = await sourcesOf(playerEventId);

    expect(before).toStrictEqual([
      { sourceId: missing, url: 'https://news.example.test/missing' },
      { sourceId: answered, url: 'https://news.example.test/answered' },
    ]);
    expect(results).toStrictEqual([DONE, DONE]);
    expect(after).toStrictEqual([
      { sourceId: unchecked, url: 'https://news.example.test/unchecked' },
    ]);
    expect(
      checked.map(({ linkStatus, linkCheckedAt }) => ({ linkStatus, linkCheckedAt })),
    ).toStrictEqual([
      { linkStatus: 'not_found', linkCheckedAt: START + MINUTE },
      { linkStatus: null, linkCheckedAt: START + MINUTE },
      { linkStatus: null, linkCheckedAt: null },
    ]);
  });

  it('[DSN-08] records the spot-check verdict of a source', async () => {
    const playerEventId = await anEvent();
    const [checked, other] = await add(playerEventId, [
      source('2024-11-20', 'checked'),
      source('2024-11-21', 'other'),
    ]);
    const result = await recordSpotCheck(db, checked ?? 0, 'inconsistent');
    const verdicts = await sourcesOf(playerEventId);

    expect(result).toStrictEqual(DONE);
    expect(
      verdicts.map(({ sourceId, spotCheckVerdict }) => [sourceId, spotCheckVerdict]),
    ).toStrictEqual([
      [checked, 'inconsistent'],
      [other, null],
    ]);
  });

  it('[DSN-08] records no check on a source that is gone', async () => {
    expect(await recordLinkCheck(db, NO_SOURCE, 'not_found')).toStrictEqual(GONE);
    expect(await recordSpotCheck(db, NO_SOURCE, 'consistent')).toStrictEqual(GONE);
  });

  it('[DSN-08] adds nothing for an empty list, the event keeping no source', async () => {
    const playerEventId = await anEvent();
    const added = await add(playerEventId, []);
    const playerEvent = await getEvent(db, playerEventId);

    expect(added).toStrictEqual([]);
    expect(playerEvent).toMatchObject({ origin: 'historical', sources: [] });
  });

  it('[DET-47] [CL-DET-32] [CL-IMP-16] moves each source with everything it holds, numbered by date among the kept event’s own', async () => {
    const [absorbed, kept] = [await aDetectedEvent(), await aDetectedEvent()];
    const noon = await supply(kept, 'noon', { hour: 12, position: 1 });
    const evening = await supply(kept, 'evening', { hour: 18, position: 2 });
    const morning = await supply(absorbed, 'morning', {
      hour: 8,
      position: 1,
      outlet: null,
      publicationPrecision: 'approximate',
      addedAt: new Date(START - MINUTE),
      linkStatus: 'not_found',
      linkCheckedAt: new Date(START - MINUTE / 2),
    });
    const afternoon = await supply(absorbed, 'afternoon', {
      hour: 15,
      position: 2,
      publicationOffsetMinutes: 60,
    });
    await move(absorbed, kept);
    expect(await rowsOf(kept)).toStrictEqual([
      { ...morning, playerEventId: kept, position: 1 },
      { ...noon, position: 2 },
      { ...afternoon, playerEventId: kept, position: 3 },
      { ...evening, position: 4 },
    ]);
    expect(await rowsOf(absorbed)).toStrictEqual([]);
  });

  it('[DET-47] [CL-DET-32] leaves where it was a link that the kept event already holds, whose own row is unchanged', async () => {
    const [absorbed, kept] = [await aDetectedEvent(), await aDetectedEvent()];
    const own = await supply(kept, 'shared', { hour: 14 });
    const double = await supply(absorbed, 'shared', { hour: 11, title: 'Retyped' });
    await move(absorbed, kept);
    expect(await rowsOf(kept)).toStrictEqual([own]);
    expect(await rowsOf(absorbed)).toStrictEqual([double]);
  });

  it('[DET-47] changes nothing for an event without a source, nor on a third event', async () => {
    const [absorbed, kept, third] = [
      await aDetectedEvent(),
      await aDetectedEvent(),
      await aDetectedEvent(),
    ];
    const own = await supply(kept, 'own', { hour: 12 });
    const others = await supply(third, 'others', { hour: 9, position: 3 });
    await move(absorbed, kept);
    expect(await rowsOf(kept)).toStrictEqual([own]);
    expect(await rowsOf(third)).toStrictEqual([others]);
  });

  it('[DET-47] [CL-IMP-16] places a moved source after the kept event’s own at a full tie, though a third event holds its link', async () => {
    const [absorbed, kept, third] = [
      await aDetectedEvent(),
      await aDetectedEvent(),
      await aDetectedEvent(),
    ];
    const first = await supply(kept, 'first', { hour: 9, position: 1 });
    const tied = await supply(kept, 'tied', { hour: 12, position: 2 });
    const moved = await supply(absorbed, 'moved', { hour: 12, position: 1 });
    const others = await supply(third, 'moved', { hour: 12, position: 1 });
    await move(absorbed, kept);
    expect(await rowsOf(kept)).toStrictEqual([
      first,
      tied,
      { ...moved, playerEventId: kept, position: 3 },
    ]);
    expect(await rowsOf(third)).toStrictEqual([others]);
  });
});
