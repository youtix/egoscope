import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, eventSources, parameterOverrides } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { correctHistorical } from './historical-edit';

import type { HistoricalCorrection, TypedDate, TypedSource } from './historical-checks';
import type { Database } from '@/lib/db';
import type { EventRow, EventSourceRow } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const DAY_AFTER_AT = '2026-11-26';
// Stored with seconds, at an offset that is not the owner's: a source typed again to the
// minute in the owner's zone would lose both.
const TIMED_AT = new Date(Date.UTC(2024, 10, 20, 14, 5, 37));
const TIMED_OFFSET_MINUTES = 540;
const TIMED_LINK = 'https://news.example.com/2024/11/20/storm';
const DATED_LINK = 'https://daily.example.org/storm';
const NEW_LINK = 'https://third.example.net/a';
const OUTLET = 'Daily';

/** A date-only typed date. */
function day(on: string): TypedDate {
  return { on, time: null, timeZone: null };
}

/** A typed source of `url`, published on the day `on`. */
function typedSource(url: string, on: string): TypedSource {
  return { url, outlet: OUTLET, title: null, publication: day(on) };
}

const DATED_AS_TYPED: TypedSource = {
  url: DATED_LINK,
  outlet: null,
  title: null,
  publication: day('2024-11-22'),
};

/** The source that the import would drop for `cause`, third in the list. */
function droppedThird(cause: string) {
  return [{ kind: 'source_dropped', position: 3, cause }];
}

/** The row that a correction adds at `position` for the link `url`, published on `on`, its id and event aside. */
function addedRow(position: number, url: string, on: string) {
  return {
    id: expect.any(Number) as unknown,
    position,
    url,
    cleanedUrl: url,
    outlet: OUTLET,
    title: null,
    publicationDateOn: on,
    publicationAt: null,
    publicationOffsetMinutes: null,
    publicationPrecision: null,
    addedByImportId: null,
    addedAt: new Date(AT),
    linkStatus: null,
    linkCheckedAt: null,
    spotCheckVerdict: null,
  };
}

describe('a source added to a historical event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let historical: EventRow;
  let timed: EventSourceRow;
  let dated: EventSourceRow;

  /** Corrects the event in a transaction of its own, with the version `version`. */
  async function correct(
    changes: Omit<HistoricalCorrection, 'expectedVersion'>,
    version = historical.rowVersion,
  ) {
    return db.transaction(async (tx) =>
      correctHistorical(tx, historical.id, { ...changes, expectedVersion: version }),
    );
  }

  async function sources() {
    return db
      .select()
      .from(eventSources)
      .where(eq(eventSources.playerEventId, historical.id))
      .orderBy(asc(eventSources.position));
  }

  /** Nothing of a refused correction was written: the event or a source. */
  async function expectUnchanged() {
    await expect(
      db.select().from(events).where(eq(events.id, historical.id)),
    ).resolves.toStrictEqual([historical]);
    await expect(sources()).resolves.toStrictEqual([timed, dated]);
  }

  /** The refusal of a correction that adds `addedSource` alone. */
  async function problemsOf(addedSource: TypedSource) {
    const outcome = await correct({ addedSource });
    return outcome.ok || outcome.error.kind !== 'failed_checks' ? outcome : outcome.error.problems;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    const { id: playerId } = await insertPlayer(db);
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    const stored = { addedByImportId: imported.id, linkCheckedAt: new Date(AT) };
    timed = await insertEventSource(db, {
      playerEventId: historical.id,
      overrides: {
        ...stored,
        url: `${TIMED_LINK}?utm_source=feed`,
        cleanedUrl: TIMED_LINK,
        publicationAt: TIMED_AT,
        publicationOffsetMinutes: TIMED_OFFSET_MINUTES,
        linkStatus: 'not_found',
        spotCheckVerdict: 'consistent',
      },
    });
    dated = await insertEventSource(db, {
      playerEventId: historical.id,
      overrides: {
        ...stored,
        position: 2,
        url: DATED_LINK,
        cleanedUrl: DATED_LINK,
        outlet: null,
        title: null,
        publicationDateOn: '2024-11-22',
      },
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IMP-32] [CL-IMP-16] [CL-IMP-14] adds it alone in its place by age, with its cleaned link, every stored source keeping its row', async () => {
    const outcome = await correct({
      addedSource: typedSource(` ${NEW_LINK}?utm_source=feed&id=7 `, '2024-11-21'),
    });

    expect(outcome).toMatchObject({ ok: true, value: { changed: ['sources'] } });
    await expect(sources()).resolves.toStrictEqual([
      timed,
      {
        ...addedRow(2, `${NEW_LINK}?utm_source=feed&id=7`, '2024-11-21'),
        playerEventId: historical.id,
        cleanedUrl: `${NEW_LINK}?id=7`,
      },
      { ...dated, position: 3 },
    ]);
  });

  it('[IMP-32] [CL-IMP-16] puts an added source older to the second before the stored ones, which keep their seconds and offset', async () => {
    const publication = { on: '2024-11-20', time: '14:05', timeZone: 'UTC' };

    await correct({ addedSource: { ...typedSource(NEW_LINK, '2024-11-20'), publication } });

    await expect(sources()).resolves.toStrictEqual([
      {
        ...addedRow(1, NEW_LINK, '2024-11-20'),
        playerEventId: historical.id,
        publicationAt: new Date(Date.UTC(2024, 10, 20, 14, 5)),
        publicationOffsetMinutes: 0,
      },
      { ...timed, position: 2 },
      { ...dated, position: 3 },
    ]);
  });

  it('[IMP-32] adds it to the sources given when the correction gives them too', async () => {
    await correct({
      sources: [DATED_AS_TYPED],
      addedSource: typedSource(NEW_LINK, '2024-11-21'),
    });

    await expect(sources()).resolves.toStrictEqual([
      {
        ...addedRow(1, NEW_LINK, '2024-11-21'),
        playerEventId: historical.id,
      },
      { ...dated, position: 2 },
    ]);
  });

  it('[IMP-32] [IMP-14] refuses an added source that the import would drop or refuse, with its code and position, writing nothing', async () => {
    await expect(
      problemsOf(typedSource('news.example.com/a', '2024-11-20')),
    ).resolves.toStrictEqual(droppedThird('incomplete_address'));
    await expect(
      problemsOf(typedSource('https://reddit.com/r/hoops/1', '2024-11-20')),
    ).resolves.toStrictEqual(droppedThird('disallowed_domain'));
    await expect(problemsOf(typedSource(NEW_LINK, DAY_AFTER_AT))).resolves.toStrictEqual(
      droppedThird('publication_date_in_future'),
    );
    await expect(problemsOf(typedSource(NEW_LINK, '2024-11-18'))).resolves.toStrictEqual([
      { kind: 'refused', refusal: { reason: 'source_before_public_date', sourcePosition: 3 } },
    ]);
    await expectUnchanged();
  });

  it('[IMP-32] [IMP-14] refuses one source more than the maximum, and takes the last one that it allows', async () => {
    const maximum = { parameterKey: 'backtests.maxSourcesPerEvent', value: 2 } as const;
    await db.insert(parameterOverrides).values(maximum);
    const addedSource = typedSource(NEW_LINK, '2024-11-21');

    await expect(problemsOf(addedSource)).resolves.toStrictEqual([
      { kind: 'too_many_sources', maxSourcesPerEvent: 2 },
    ]);
    await expectUnchanged();

    await db
      .update(parameterOverrides)
      .set({ value: 3 })
      .where(eq(parameterOverrides.parameterKey, maximum.parameterKey));
    await expect(correct({ addedSource })).resolves.toMatchObject({ ok: true });
  });

  it('[IMP-32] [IMP-14] adds it beside a stored source on a domain disallowed since, which stays as stored', async () => {
    await db.insert(parameterOverrides).values({
      parameterKey: 'imports.disallowedSourceDomains',
      value: ['news.example.com', 'reddit.com'],
    });

    await correct({ addedSource: typedSource(NEW_LINK, '2024-11-23') });

    await expect(sources()).resolves.toStrictEqual([
      timed,
      dated,
      {
        ...addedRow(3, NEW_LINK, '2024-11-23'),
        playerEventId: historical.id,
      },
    ]);
  });

  it('[CL-IHM-18] [IMP-32] refuses a stale version as changed elsewhere whatever source is added, writing nothing', async () => {
    const stale = historical.rowVersion + 1;
    const refusal = { ok: false, error: { kind: 'changed_elsewhere', current: historical } };

    await expect(
      correct({ addedSource: typedSource(NEW_LINK, '2024-11-21') }, stale),
    ).resolves.toStrictEqual(refusal);
    await expect(
      correct({ addedSource: typedSource('not a link', DAY_AFTER_AT) }, stale),
    ).resolves.toStrictEqual(refusal);
    await expectUnchanged();
  });
});
