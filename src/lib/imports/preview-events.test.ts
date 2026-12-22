import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, followedPlayers, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { replacementScope } from './duplicates';
import { previewEvents } from './preview-events';

import type { ReplacementScope } from './duplicates';
import type { EventAnswer, EventsInput, PreviewEvent } from './preview-events';
import type { AcceptedEvent, EventCheck, ExchangeDate, ImportWarning } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

// 1 December 2026, after every date of the tests.
const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const PLAYER = leaguePlayerId('p01');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
const SPLIT_TYPE = 'family-matter';
// The days of CA-IMP-13: a saved event of 14 January 2021, the result's of the 15th.
const SAVED_DAY = '2021-01-14';
const RESULT_DAY = '2021-01-15';
// The third day of the league's 2026-27 season, between two games of team 1.
const SEASON_DAY = '2026-10-22';
// The seasons a day of 2021 lies between while no season is stored (CL-IMP-36).
const CANDIDATES_2021 = ['2020-21', '2021-22'] as const;
// 03:00 UTC on 1 January 2021, still 31 December 2020 in New York.
const NEW_YEAR_NIGHT = Date.UTC(2021, 0, 1, 3);
const WARNING: ImportWarning = { kind: 'confidence_defaulted' };

/** An accepted event of `typeId` dated `date`, its one source published the day before. */
function accepted(date: ExchangeDate, typeId: string | null = MEDIA_STORM): AcceptedEvent {
  const sourceDay = addDays(toIsoDate(date.on), -1);
  return {
    type:
      typeId === null
        ? { kind: 'split_choice', splitTypeId: SPLIT_TYPE, resultingTypeIds: [MEDIA_STORM] }
        : { kind: 'type', typeId, sheetVersion: 1, toRequalify: false },
    publicDate: date,
    description: 'The press covered the player for two days.',
    sources: [
      {
        position: 1,
        url: `https://news.example.com/${date.on}/${typeId ?? 'split'}`,
        cleanedUrl: `https://news.example.com/${date.on}/${typeId ?? 'split'}`,
        outlet: undefined,
        title: undefined,
        publicationDate: { kind: 'date', on: sourceDay },
        dateWarning: undefined,
      },
    ],
    context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
    researchConfidence: 'high',
    unverifiedNote: undefined,
  };
}

/** The check of an event added at `position`, on the day `on`, with the warnings given. */
function addedCheck(
  position: number,
  on: string,
  {
    typeId = MEDIA_STORM,
    warnings = [],
  }: { typeId?: string | null; warnings?: ImportWarning[] } = {},
): EventCheck {
  const outcome = warnings.length > 0 ? 'added_with_warning' : 'added';
  return { position, outcome, event: accepted({ kind: 'date', on }, typeId), warnings };
}

const refusedCheck = (position: number): EventCheck => ({
  position,
  outcome: 'refused',
  refusals: [{ reason: 'description_missing' }],
  warnings: [],
});

const ignoredCheck = (position: number): EventCheck => ({
  position,
  outcome: 'ignored',
  reason: 'type_not_requested',
});

/** The accepted event of a check. */
function eventOf(check: EventCheck): AcceptedEvent {
  if (!('event' in check)) {
    throw new Error('Only an accepted event has its event.');
  }
  return check.event;
}

/** The preview event to add of a check, as `previewEvents` completes it. */
function toAdd(
  check: EventCheck,
  rest: Partial<Extract<PreviewEvent, { eventTypeId: string }>> = {},
): PreviewEvent {
  if (!('event' in check)) {
    throw new Error('Only an accepted event is to add.');
  }
  return {
    position: check.position,
    outcome: check.outcome,
    eventTypeId: check.event.type.kind === 'type' ? check.event.type.typeId : '',
    event: check.event,
    warnings: check.warnings,
    keptDistinctFrom: null,
    possibleDuplicates: [],
    flagged: false,
    precedence: 'to_verify',
    season: { kind: 'season_to_confirm', candidates: CANDIDATES_2021 },
    ...rest,
  };
}

describe('the events of a preview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db);
    ({ id: importId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: PLAYER }),
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Saves a historical event of the player on `on`, a media storm by default, and gives its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  async function preview(
    checks: readonly EventCheck[],
    {
      answers = [],
      declined = [],
      replacement = null,
    }: { answers?: EventAnswer[]; declined?: number[]; replacement?: ReplacementScope | null } = {},
  ): ReturnType<typeof previewEvents> {
    const input: EventsInput = { playerId: PLAYER, checks, answers, declined, replacement };
    return previewEvents(db, input);
  }

  it('[CA-IMP-11] [BKT-28] [IMP-22] [IMP-18] counts 12 added with 2 warned, 3 duplicates and 1 refusal, and distributes them by type and season, the season without any included', async () => {
    for (const season of ['2024-25', '2025-26', '2026-27']) {
      await insertLeagueSeason(db, season);
    }
    const duplicateDays = ['2024-11-10', '2024-11-13', '2024-11-16'];
    const originals = [];
    for (const day of duplicateDays) {
      originals.push(await saved(day));
    }
    const autumn2024 = [
      '2024-10-23',
      '2024-10-26',
      '2024-10-29',
      '2024-11-01',
      '2024-11-04',
      '2024-11-07',
    ];
    const autumn2026 = ['2026-10-21', '2026-10-24', '2026-10-27', '2026-10-30'];
    const checks = [
      ...autumn2024.map((on, at) => addedCheck(at + 1, on, { warnings: at < 2 ? [WARNING] : [] })),
      ...autumn2026.map((on, at) => addedCheck(at + 7, on)),
      addedCheck(11, autumn2026[0] ?? '', { typeId: DISPUTE }),
      addedCheck(12, autumn2026[1] ?? '', { typeId: DISPUTE }),
      ...duplicateDays.map((on, at) => addedCheck(at + 13, on)),
      refusedCheck(16),
    ];

    const { events, tally, distribution } = await preview(checks);

    expect(tally).toStrictEqual({
      added: 12,
      addedWithWarning: 2,
      flagged: 0,
      duplicates: 3,
      ignored: 0,
      refused: 1,
      awaitingSplitChoice: 0,
      notRecorded: 0,
      awaitingAnswers: 0,
    });
    expect(distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [
          { season: '2024-25', count: 6 },
          { season: '2025-26', count: 0 },
          { season: '2026-27', count: 4 },
        ],
        toConfirm: [],
      },
      { eventTypeId: DISPUTE, seasons: [{ season: '2026-27', count: 2 }], toConfirm: [] },
    ]);
    expect(
      events.slice(12, 16).map((event) => ('of' in event ? event.of : event.outcome)),
    ).toStrictEqual([...originals.map((playerEventId) => ({ playerEventId })), 'refused']);
  });

  it('[CL-IMP-17] [IMP-18] establishes the precedence of an event published before the first game of his team after it', async () => {
    await insertLeagueSeason(db, '2026-27');
    await insertBoxScores(db, { playerId: PLAYER, source: 'p01', season: '2026-27' });
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    await db
      .update(followedPlayers)
      .set({ currentTeamId: team?.id })
      .where(eq(followedPlayers.id, PLAYER));
    const inSeason = addedCheck(1, SEASON_DAY);

    const { events } = await preview([inSeason]);

    expect(events).toStrictEqual([
      toAdd(inSeason, {
        precedence: 'established',
        season: { kind: 'season', season: '2026-27' },
      }),
    ]);
  });

  it('[CL-IMP-36] [CL-STA-28] [IMP-18] files an event by its date as written or the US date of its instant, to confirm and to verify while no season is stored', async () => {
    const written = addedCheck(1, '2021-01-01');
    const timed: EventCheck = {
      position: 2,
      outcome: 'added',
      event: accepted(
        { kind: 'instant', on: '2021-01-01', at: NEW_YEAR_NIGHT, offsetMinutes: 0 },
        DISPUTE,
      ),
      warnings: [],
    };
    const later = addedCheck(3, '2021-01-20');

    const { events, distribution } = await preview([written, timed, later]);

    expect(events).toStrictEqual([
      toAdd(written),
      toAdd(timed, { season: { kind: 'season_to_confirm', candidates: ['2019-20', '2020-21'] } }),
      toAdd(later),
    ]);
    expect(distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [],
        toConfirm: [{ candidates: CANDIDATES_2021, count: 2 }],
      },
      {
        eventTypeId: DISPUTE,
        seasons: [],
        toConfirm: [{ candidates: ['2019-20', '2020-21'], count: 1 }],
      },
    ]);
  });

  it('[IMP-26] [IMP-11] reads the events kept as distinct by their index in the result, after an event that awaits its split choice', async () => {
    const original = await saved(SAVED_DAY);
    const awaiting = addedCheck(1, SAVED_DAY, { typeId: null });
    const kept = addedCheck(2, RESULT_DAY);

    const { events, tally } = await preview([awaiting, kept], {
      answers: [{ position: 2, playerEventId: original, answer: 'keep_as_distinct' }],
    });

    expect(events).toStrictEqual([
      { position: 1, outcome: 'awaiting_split_choice', event: eventOf(awaiting), warnings: [] },
      toAdd(kept, { keptDistinctFrom: original }),
    ]);
    expect(tally.awaitingSplitChoice).toBe(1);
  });

  it('[IMP-29] [CL-IMP-20] leaves out of the candidates the saved events of every type of the scope', async () => {
    await saved(SAVED_DAY);
    await saved(SAVED_DAY, DISPUTE);
    const replacement = await replacementScope(db, PLAYER, [
      {
        eventTypeId: MEDIA_STORM,
        startOn: toIsoDate('2021-01-01'),
        endOn: toIsoDate('2021-01-31'),
      },
      { eventTypeId: DISPUTE, startOn: toIsoDate('2021-01-01'), endOn: toIsoDate('2021-01-31') },
    ]);
    const storm = addedCheck(1, RESULT_DAY);
    const dispute = addedCheck(2, RESULT_DAY, { typeId: DISPUTE });

    const { events } = await preview([storm, dispute], { replacement });

    expect(events).toStrictEqual([toAdd(storm), toAdd(dispute)]);
  });

  it('[IMP-25] [IMP-37] [CL-IMP-28] applies the answers on possible duplicates, the declined events and the withdrawal flags', async () => {
    const dispute = await saved(SAVED_DAY, DISPUTE);
    const laterDispute = await saved('2021-02-14', DISPUTE);
    const flaggedDay = toIsoDate('2021-03-01');
    await insertWithdrawalFingerprint(db, {
      playerId: PLAYER,
      eventTypeId: MEDIA_STORM,
      reference: flaggedDay,
    });
    const same = addedCheck(1, RESULT_DAY);
    const distinct = addedCheck(2, '2021-01-13', { typeId: RUMOR });
    const unanswered = addedCheck(3, '2021-02-15');
    const flagged = addedCheck(4, flaggedDay);
    const declined = addedCheck(5, '2021-04-01');
    const answers: EventAnswer[] = [
      { position: 1, playerEventId: dispute, answer: 'same_fact' },
      { position: 2, playerEventId: dispute, answer: 'distinct_facts' },
      { position: 3, playerEventId: dispute, answer: 'same_fact' },
    ];

    const { events, tally } = await preview([same, distinct, unanswered, flagged, declined], {
      answers,
      declined: [5],
    });

    expect(events).toStrictEqual([
      {
        position: 1,
        outcome: 'duplicate_not_added',
        of: { playerEventId: dispute },
        event: eventOf(same),
        warnings: [],
      },
      toAdd(distinct, {
        possibleDuplicates: [{ playerEventId: dispute, answer: 'distinct_facts' }],
      }),
      toAdd(unanswered, { possibleDuplicates: [{ playerEventId: laterDispute, answer: null }] }),
      toAdd(flagged, { flagged: true }),
      { position: 5, outcome: 'not_recorded_sensitive_data', event: eventOf(declined) },
    ]);
    expect(tally).toMatchObject({
      added: 3,
      flagged: 1,
      duplicates: 1,
      notRecorded: 1,
      awaitingAnswers: 1,
    });
  });

  it('[IMP-25] [IMP-19] names the earlier event of the result that an event duplicates by its position, and keeps the ignored ones', async () => {
    const first = addedCheck(2, RESULT_DAY);
    const again = addedCheck(3, RESULT_DAY);

    const { events, tally, distribution } = await preview([ignoredCheck(1), first, again]);

    expect(events).toStrictEqual([
      ignoredCheck(1),
      toAdd(first),
      {
        position: 3,
        outcome: 'duplicate_not_added',
        of: { position: 2 },
        event: eventOf(again),
        warnings: [],
      },
    ]);
    expect(tally).toMatchObject({ added: 1, duplicates: 1, ignored: 1 });
    expect(distribution).toHaveLength(1);
  });

  it('[IMP-19] gives no event to add and no distribution when every event is refused or ignored', async () => {
    const { events, tally, distribution } = await preview([refusedCheck(1), ignoredCheck(2)]);

    expect(events).toStrictEqual([refusedCheck(1), ignoredCheck(2)]);
    expect(tally).toStrictEqual({
      added: 0,
      addedWithWarning: 0,
      flagged: 0,
      duplicates: 0,
      ignored: 1,
      refused: 1,
      awaitingSplitChoice: 0,
      notRecorded: 0,
      awaitingAnswers: 0,
    });
    expect(distribution).toStrictEqual([]);
  });
});
