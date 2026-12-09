import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  events,
  eventSources,
  eventTypes,
  parameterOverrides,
  playerIndicators,
} from '@/lib/db';
import { getEvent } from '@/lib/events';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { checkedCorrection } from './historical-checks';

import type { HistoricalCorrection, TypedDate, TypedSource } from './historical-checks';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const VERSION = 1;
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const KEPT_LINK = 'https://daily.example.org/storm';
const NEW_LINK = 'https://third.example.net/a';

/** A date-only typed date. */
function day(on: string): TypedDate {
  return { on, time: null, timeZone: null };
}

/** A typed source of `url`, published on the day `on`. */
function typedSource(url: string, on: string): TypedSource {
  return { url, outlet: ' Daily ', title: null, publication: day(on) };
}

const FOUR_SOURCES = ['a', 'b', 'c', 'd'].map((path) =>
  typedSource(`${NEW_LINK}/${path}`, '2024-11-20'),
);

const UTC = 'UTC';
const NEW_DESCRIPTION = 'Every outlet covered the player again on the next day.';
const NEW_NOTE = 'A second outlet may have covered it too.';
// The stored source as the owner would type it back, unchanged.
const STORED_SOURCE: TypedSource = { ...typedSource(STORED_LINK, '2024-11-20'), outlet: null };
const DISALLOWED_POST = typedSource('https://reddit.com/r/hoops/1', '2024-11-20');
const WITH_POST = { sources: [STORED_SOURCE, DISALLOWED_POST] };
const SECOND_DROPPED = [{ kind: 'source_dropped', position: 2, cause: 'disallowed_domain' }];
const NOT_VALIDATED = [{ kind: 'ignored', reason: 'type_not_validated' }];
const NO_VALID_SOURCE = [{ kind: 'refused', refusal: { reason: 'no_valid_source' } }];
// The shortest maximum description length the owner can set, and a description longer.
const SHORT_MAX_DESCRIPTION = 80;
const LONG_DESCRIPTION_LENGTH = 90;

/** The refusal of a source published too long before the public date. */
function leadRefusal(sourcePosition: number) {
  return [{ kind: 'refused', refusal: { reason: 'source_before_public_date', sourcePosition } }];
}

/** A typed source of `url`, published on 20 November 2024 at `time`, UTC. */
function timedSource(url: string, time: string): TypedSource {
  const publication = { on: '2024-11-20', time, timeZone: UTC };
  return { ...typedSource(url, '2024-11-20'), publication };
}

describe('checkedCorrection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let eventId: number;
  let storedDescription: string;
  type Override = typeof parameterOverrides.$inferInsert;

  /** Overrides the parameter `parameterKey` with `value`. */
  async function setParam(parameterKey: Override['parameterKey'], value: unknown) {
    await db.insert(parameterOverrides).values({ parameterKey, value });
  }

  /** Records the US date of the player's first NBA game, `on`. */
  async function recordFirstGame(on: string) {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId] = games.values();
    await db.insert(playerIndicators).values({
      playerId,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: on,
      computedAt: new Date(AT),
    });
  }

  /** The checked correction of the stored event with `changes`. */
  async function check(changes: Omit<HistoricalCorrection, 'expectedVersion'>) {
    return db.transaction(async (tx) => {
      const event = await getEvent(tx, eventId);
      if (event?.origin !== 'historical') {
        throw new Error('The historical event is missing.');
      }
      return checkedCorrection(tx, event, { ...changes, expectedVersion: VERSION });
    });
  }

  /** The problems of a correction that fails its checks. */
  async function problemsOf(changes: Omit<HistoricalCorrection, 'expectedVersion'>) {
    const outcome = await check(changes);
    return outcome.ok ? outcome.value : outcome.error.problems;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    ({ id: eventId, description: storedDescription } = await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
    }));
    await db.insert(eventSources).values({
      playerEventId: eventId,
      position: 1,
      url: STORED_LINK,
      cleanedUrl: STORED_LINK,
      publicationDateOn: '2024-11-20',
      addedAt: new Date(AT),
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IMP-32] passes the fields given on, and none of those left out', async () => {
    await expect(
      check({
        description: 'A new description.',
        researchConfidence: 'medium',
        unverifiedNote: NEW_NOTE,
      }),
    ).resolves.toStrictEqual({
      ok: true,
      value: {
        description: 'A new description.',
        researchConfidence: 'medium',
        unverifiedNote: NEW_NOTE,
        expectedVersion: VERSION,
      },
    });
  });

  it('[IMP-32] [CL-IMP-31] sets the career end at the owner day of the correction', async () => {
    await expect(
      problemsOf({
        publicDate: day('2026-11-26'),
        sources: [typedSource(KEPT_LINK, '2026-11-25')],
      }),
    ).resolves.toStrictEqual([{ kind: 'ignored', reason: 'outside_requested_period' }]);
    await expect(
      problemsOf({
        publicDate: day('2026-11-25'),
        sources: [typedSource(KEPT_LINK, '2026-11-25')],
      }),
    ).resolves.toMatchObject({ publicDate: { on: '2026-11-25', at: null } });

    // At 09:30 UTC on 25 November, it is still the 24th in the owner's zone.
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'Pacific/Pago_Pago' });
    await expect(
      problemsOf({
        publicDate: day('2026-11-25'),
        sources: [typedSource(KEPT_LINK, '2026-11-25')],
      }),
    ).resolves.toStrictEqual([{ kind: 'ignored', reason: 'outside_requested_period' }]);
  });

  it('[IMP-32] [CL-IMP-31] has no lower bound while the first NBA game is unknown, and then starts at that game', async () => {
    const ancient = {
      publicDate: day('1990-05-01'),
      sources: [typedSource(KEPT_LINK, '1990-05-01')],
    };
    await expect(check(ancient)).resolves.toMatchObject({ ok: true });

    await recordFirstGame('2024-10-22');
    await expect(problemsOf(ancient)).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'before_first_nba_game' },
    ]);
    await expect(
      check({ publicDate: day('2024-10-22'), sources: [typedSource(KEPT_LINK, '2024-10-22')] }),
    ).resolves.toMatchObject({ ok: true });
  });

  it.each([
    [
      'an unknown type',
      { eventTypeId: 'no-such-type' },
      [{ kind: 'refused', refusal: { reason: 'type_unknown' } }],
    ],
    [
      'a description left empty',
      { description: ' '.repeat(3) },
      [{ kind: 'refused', refusal: { reason: 'description_missing' } }],
    ],
    [
      'a source on a disallowed domain beside a kept one',
      {
        sources: [
          typedSource(KEPT_LINK, '2024-11-20'),
          typedSource('https://reddit.com/r/hoops/1', '2024-11-20'),
        ],
      },
      [{ kind: 'source_dropped', position: 2, cause: 'disallowed_domain' }],
    ],
    [
      'a source published after the day of the correction',
      { sources: [typedSource(KEPT_LINK, '2024-11-20'), typedSource(NEW_LINK, '2026-11-27')] },
      [{ kind: 'source_dropped', position: 2, cause: 'publication_date_in_future' }],
    ],
    [
      'a refused description and a dropped source together',
      {
        description: 'He said "never again".',
        sources: [
          typedSource(KEPT_LINK, '2024-11-20'),
          typedSource('https://news.example.com/', '2024-11-20'),
        ],
      },
      [
        { kind: 'refused', refusal: { reason: 'description_quotation_mark', character: '"' } },
        { kind: 'source_dropped', position: 2, cause: 'home_page' },
      ],
    ],
    [
      'more sources than an import keeps',
      { sources: FOUR_SOURCES },
      [{ kind: 'too_many_sources', maxSourcesPerEvent: 3 }],
    ],
    [
      'a refused event with more sources than an import keeps',
      { sources: FOUR_SOURCES, description: '"Quoted"' },
      [
        { kind: 'refused', refusal: { reason: 'description_quotation_mark', character: '"' } },
        { kind: 'too_many_sources', maxSourcesPerEvent: 3 },
      ],
    ],
    [
      'a day that does not exist',
      { publicDate: day('2021-02-30') },
      [{ kind: 'refused', refusal: { reason: 'public_date_nonexistent' } }],
    ],
    [
      'a day in another form',
      { publicDate: day('20/11/2024') },
      [{ kind: 'refused', refusal: { reason: 'public_date_malformed' } }],
    ],
    [
      'a time that no clock shows',
      { publicDate: { on: '2024-11-20', time: '24:00', timeZone: null } },
      [{ kind: 'refused', refusal: { reason: 'public_date_nonexistent' } }],
    ],
    [
      'a time in another form',
      { publicDate: { on: '2024-11-20', time: '8pm', timeZone: null } },
      [{ kind: 'refused', refusal: { reason: 'public_date_malformed' } }],
    ],
    [
      'an unknown zone',
      { publicDate: { on: '2024-11-20', time: '20:30', timeZone: 'Mars/Base' } },
      [{ kind: 'refused', refusal: { reason: 'public_date_malformed' } }],
    ],
    [
      'a source dated in another form',
      { sources: [typedSource(KEPT_LINK, '2024-11-20'), typedSource(NEW_LINK, 'Nov 20')] },
      [{ kind: 'source_dropped', position: 2, cause: 'publication_date_malformed' }],
    ],
  ] as const)(
    '[IMP-32] [IMP-12] [IMP-13] [IMP-14] fails %s with the code of the import',
    async (_case, changes, problems) => {
      await expect(check(changes)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'failed_checks', problems },
      });
    },
  );

  it('[IMP-32] [IMP-11] fails a type that is not validated today, absorbed by a merge, withdrawn by a split, or calendar-derived, as the import ignores it', async () => {
    await insertEventType(db, { id: 'trade-rumor', status: 'proposed' });
    await insertEventType(db, {
      id: 'public-feud',
      name: 'Public feud',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: MEDIA_STORM,
    });
    await insertEventType(db, {
      id: 'coaching-change',
      name: 'Coaching change',
      definition: 'Coaching change as defined.',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });
    await insertEventType(db, {
      id: 'coach-fired',
      name: 'Coach fired',
      definition: 'Coach fired as defined.',
      splitFromTypeId: 'coaching-change',
    });
    await insertCalendarType(db);
    await expect(problemsOf({ eventTypeId: 'coaching-change' })).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'type_not_validated' },
    ]);

    await expect(problemsOf({ eventTypeId: 'trade-rumor' })).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'type_not_validated' },
    ]);
    await expect(problemsOf({ eventTypeId: 'public-feud' })).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'type_not_validated' },
    ]);
    await expect(
      problemsOf({ eventTypeId: 'birthday', sources: FOUR_SOURCES }),
    ).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'calendar_derived_type' },
      { kind: 'too_many_sources', maxSourcesPerEvent: 3 },
    ]);
  });

  it('[CL-IMP-31] reads a typed time in the owner zone by default, or in the zone given, 00:00 being a real time', async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/Chicago' });

    await expect(
      check({ publicDate: { on: '2024-11-20', time: '20:30', timeZone: null } }),
    ).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedVersion: VERSION,
        publicDate: { on: '2024-11-20', at: Date.UTC(2024, 10, 21, 2, 30), offsetMinutes: -360 },
      },
    });
    await expect(
      check({ publicDate: { on: '2024-11-20', time: '00:00', timeZone: 'Asia/Tokyo' } }),
    ).resolves.toMatchObject({
      value: {
        publicDate: { on: '2024-11-20', at: Date.UTC(2024, 10, 19, 15), offsetMinutes: 540 },
      },
    });
  });

  it('[IMP-32] [CL-IMP-14] [CL-IMP-16] gives the sources trimmed, with their cleaned links and dates, oldest first', async () => {
    const timed = {
      ...typedSource(` ${KEPT_LINK}?utm_source=feed&id=7 `, '2024-11-20'),
      publication: { on: '2024-11-20', time: '18:00', timeZone: 'America/New_York' },
    };

    await expect(
      check({
        sources: [
          { ...typedSource(STORED_LINK, '2024-11-20'), outlet: null },
          timed,
          typedSource(NEW_LINK, '2024-11-19'),
        ],
      }),
    ).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedVersion: VERSION,
        sources: [
          {
            url: NEW_LINK,
            cleanedUrl: NEW_LINK,
            outlet: 'Daily',
            title: null,
            publication: { on: '2024-11-19', at: null },
          },
          {
            url: `${KEPT_LINK}?utm_source=feed&id=7`,
            cleanedUrl: `${KEPT_LINK}?id=7`,
            outlet: 'Daily',
            title: null,
            publication: { on: '2024-11-20', at: Date.UTC(2024, 10, 20, 23), offsetMinutes: -300 },
          },
          {
            url: STORED_LINK,
            cleanedUrl: STORED_LINK,
            outlet: null,
            title: null,
            publication: { on: '2024-11-20', at: null },
          },
        ],
      },
    });
  });

  it('[IMP-14] [CL-IMP-11] checks a new public date against the stored sources, timed or not', async () => {
    await expect(problemsOf({ publicDate: day('2024-11-25') })).resolves.toStrictEqual([
      { kind: 'refused', refusal: { reason: 'source_before_public_date', sourcePosition: 1 } },
    ]);
    await db
      .update(eventSources)
      .set({ publicationAt: new Date(Date.UTC(2024, 10, 20, 12)), publicationOffsetMinutes: 0 })
      .where(eq(eventSources.playerEventId, eventId));
    await expect(problemsOf({ publicDate: day('2024-11-23') })).resolves.toStrictEqual([
      { kind: 'refused', refusal: { reason: 'source_before_public_date', sourcePosition: 1 } },
    ]);
    await expect(check({ publicDate: day('2024-11-22') })).resolves.toMatchObject({ ok: true });
  });

  it('[IMP-32] [IMP-11] corrects an event whose type was withdrawn since, its stored type and texts given back being no change, but refuses a new problem and a type not validated', async () => {
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare.' })
      .where(eq(eventTypes.id, MEDIA_STORM));
    await insertEventType(db, {
      id: 'public-feud',
      name: 'Public feud',
      definition: 'Public feud as defined.',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });
    const passes = { ok: true, value: { expectedVersion: VERSION, researchConfidence: 'low' } };

    await expect(check({ researchConfidence: 'low' })).resolves.toStrictEqual(passes);
    // Behind the type's reason, the drop of a stored source on a domain disallowed since,
    // and the event's want of a valid source, stay the stored event's.
    await setParam('imports.disallowedSourceDomains', ['news.example.com', 'reddit.com']);
    await expect(
      check({
        researchConfidence: 'low',
        eventTypeId: MEDIA_STORM,
        description: ` ${storedDescription} `,
        unverifiedNote: null,
      }),
    ).resolves.toStrictEqual(passes);
    await expect(problemsOf(WITH_POST)).resolves.toStrictEqual(SECOND_DROPPED);
    // Another withdrawn type and a date after the period: the first reason comes alone.
    await expect(
      problemsOf({ eventTypeId: 'public-feud', publicDate: day('2026-11-26') }),
    ).resolves.toStrictEqual(NOT_VALIDATED);
  });

  it('[IMP-32] [IMP-14] corrects an event whose stored source lies on a domain disallowed since, but refuses an added or changed source that the import drops', async () => {
    await expect(problemsOf(WITH_POST)).resolves.toStrictEqual(SECOND_DROPPED);
    await setParam('imports.disallowedSourceDomains', ['news.example.com', 'reddit.com']);

    await expect(check({ description: NEW_DESCRIPTION })).resolves.toStrictEqual({
      ok: true,
      value: { expectedVersion: VERSION, description: NEW_DESCRIPTION },
    });
    const asStored = { url: STORED_LINK, cleanedUrl: STORED_LINK, outlet: null, title: null };
    const publication = { on: '2024-11-20', at: null };
    await expect(check({ sources: [STORED_SOURCE] })).resolves.toStrictEqual({
      ok: true,
      value: { expectedVersion: VERSION, sources: [{ ...asStored, publication }] },
    });
    await expect(problemsOf(WITH_POST)).resolves.toStrictEqual(SECOND_DROPPED);
    await expect(
      problemsOf({ sources: [{ ...STORED_SOURCE, title: 'A new title' }] }),
    ).resolves.toStrictEqual([{ kind: 'source_dropped', position: 1, cause: 'disallowed_domain' }]);
  });

  it('[IMP-32] [IMP-14] knows a stored source on a domain disallowed since at another position, but refuses to remove every source', async () => {
    await setParam('imports.disallowedSourceDomains', ['news.example.com']);
    const sources = [typedSource(KEPT_LINK, '2024-11-20'), STORED_SOURCE];
    await expect(check({ sources })).resolves.toMatchObject({ ok: true });
    // One source at least must stay, whatever the stored event has.
    await expect(problemsOf({ sources: [] })).resolves.toStrictEqual(NO_VALID_SOURCE);
  });

  it('[IMP-32] [IMP-12] corrects an event dated before a first NBA game recorded since, but refuses a new problem and a new date still before that game', async () => {
    await recordFirstGame('2024-11-21');

    await expect(check({ description: NEW_DESCRIPTION })).resolves.toMatchObject({ ok: true });
    await expect(problemsOf(WITH_POST)).resolves.toStrictEqual(SECOND_DROPPED);
    await expect(problemsOf({ publicDate: day('2024-11-19') })).resolves.toStrictEqual([
      { kind: 'ignored', reason: 'before_first_nba_game' },
    ]);
  });

  it('[IMP-32] [IMP-14] [CL-IMP-11] keeps the lead of a stored source that a lower tolerance makes too early, but refuses a lead that the correction causes', async () => {
    await db
      .update(eventSources)
      .set({ publicationDateOn: '2024-11-19' })
      .where(eq(eventSources.playerEventId, eventId));
    const moved = { publicDate: day('2024-11-21') };
    await expect(problemsOf(moved)).resolves.toStrictEqual(leadRefusal(1));
    await setParam('imports.maxSourceLeadDays', 0);

    await expect(check({ description: NEW_DESCRIPTION })).resolves.toMatchObject({ ok: true });
    await expect(check(moved)).resolves.toMatchObject({ ok: true });
    const early = { ...STORED_SOURCE, publication: day('2024-11-19') };
    await expect(
      problemsOf({ sources: [early, typedSource(NEW_LINK, '2024-11-18')] }),
    ).resolves.toStrictEqual(leadRefusal(2));
    await expect(problemsOf({ sources: [early, early] })).resolves.toStrictEqual(leadRefusal(2));
  });

  it('[IMP-32] [CL-IMP-16] passes more stored sources than a lower maximum keeps, but refuses one more', async () => {
    await db.insert(eventSources).values({
      playerEventId: eventId,
      position: 2,
      url: KEPT_LINK,
      cleanedUrl: KEPT_LINK,
      publicationDateOn: '2024-11-20',
      addedAt: new Date(AT),
    });
    await setParam('backtests.maxSourcesPerEvent', 1);
    const stored = [STORED_SOURCE, { ...STORED_SOURCE, url: KEPT_LINK }];

    await expect(check({ description: NEW_DESCRIPTION })).resolves.toMatchObject({ ok: true });
    await expect(check({ sources: stored })).resolves.toMatchObject({ ok: true });
    await expect(
      problemsOf({ sources: [...stored, typedSource(NEW_LINK, '2024-11-20')] }),
    ).resolves.toStrictEqual([{ kind: 'too_many_sources', maxSourcesPerEvent: 1 }]);
  });

  it('[IMP-32] [IMP-13] [DSN-20] passes a stored description longer than a lower maximum, given back or not, but refuses a new one still too long', async () => {
    const stored = 's'.repeat(LONG_DESCRIPTION_LENGTH + 1);
    await db.update(events).set({ description: stored }).where(eq(events.id, eventId));
    await setParam('events.maxDescriptionLength', SHORT_MAX_DESCRIPTION);

    await expect(check({ researchConfidence: 'low' })).resolves.toMatchObject({ ok: true });
    await expect(check({ description: `${stored} ` })).resolves.toStrictEqual({
      ok: true,
      value: { expectedVersion: VERSION },
    });
    const refusal = {
      reason: 'description_too_long',
      length: LONG_DESCRIPTION_LENGTH,
      maxLength: SHORT_MAX_DESCRIPTION,
    };
    const long = 'n'.repeat(LONG_DESCRIPTION_LENGTH);
    await expect(problemsOf({ description: long })).resolves.toStrictEqual([
      { kind: 'refused', refusal },
    ]);
  });

  it('[CL-IMP-16] orders the timed sources of one day by their instants', async () => {
    const outcome = await check({
      sources: [
        { ...timedSource(NEW_LINK, '20:00'), outlet: null },
        timedSource(KEPT_LINK, '08:00'),
      ],
    });

    expect(outcome).toMatchObject({
      value: { sources: [{ url: KEPT_LINK }, { url: NEW_LINK, outlet: null }] },
    });
  });
});
