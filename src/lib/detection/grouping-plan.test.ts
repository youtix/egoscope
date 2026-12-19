import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, parameterOverrides } from '@/lib/db';
import { validatedSheets } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCalendarCase,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { planFacts, withdrawnMatch } from './grouping-plan';

import type { ModelFact, ResultSource, Settings } from './grouping-create';
import type { GroupingRequest, Plan } from './grouping-plan';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const DAY_MS = 86_400_000;
// Tuesday 10 November 2026 at 14:00 UTC, the article being grouped; the clock ten days later.
const T = toEpochMs(Date.UTC(2026, 10, 10, 14, 0));
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 9, 0));
const MEDIA_STORM = 'media-storm';
// A type of two outlets within seven days.
const FEUD = 'public-feud';
// A type without a coverage threshold, beside the media storm.
const TRADE_REQUEST = 'trade-request';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
// An identifier that no event of the test holds.
const UNKNOWN_EVENT_ID = 999_999;
const COLUMNS: ModelFact = {
  eventTypeId: MEDIA_STORM,
  detectionConfidence: 85,
  description: 'The guard drew wide coverage after his record night.',
  novelty: 'new_fact',
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: null,
  gameStakes: null,
  justification: 'The article reports the coverage.',
};

/** The kinds of the plans, in their order. */
const kinds = (plans: readonly Readonly<{ plan: Plan }>[]) => plans.map(({ plan }) => plan.kind);

const designating = (eventId: number): ModelFact => ({
  ...COLUMNS,
  novelty: 'known_event',
  designatedEventId: eventId,
});

describe('the plan of a result’s facts', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let settings: Settings;
  let source: ResultSource;
  const playerId = leaguePlayerId('p01');

  /** A classified part of a new article of the player at `at` in `outletName`, with its result. */
  async function sourceAt(at: EpochMs, outletName: string): Promise<ResultSource> {
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: { outletName, retainedPublishedAt: new Date(at) },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    return {
      resultId: result.id,
      partId: part.id,
      playerId,
      articleId: article.id,
      outletName,
      link: article.link,
      at,
      precision: 'exact',
    };
  }

  /** A fact of a feud waiting for its threshold, in an article of another outlet at `at`. */
  async function waitingAt(at: EpochMs): Promise<number> {
    const waiting = await sourceAt(at, 'Outlet A');
    const fact = await insertClassificationFact(db, {
      classificationResultId: waiting.resultId,
      overrides: { eventTypeId: FEUD, notRelevantReason: 'below_coverage_threshold' },
    });
    return fact.id;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, {
      id: FEUD,
      name: 'Public feud',
      coverageThresholdOutlets: 2,
      coverageThresholdDays: 7,
    });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    const sheets = await validatedSheets(db, 'classification');
    settings = {
      sheets: new Map(sheets.map((sheet) => [sheet.id, sheet])),
      thresholds: new Map([[FEUD, { outlets: 2, days: 7 }]]),
      windowDays: 2,
      zone: 'Europe/Paris',
    };
    source = await sourceAt(T, 'Outlet B');
  }, DATABASE_TEST_TIMEOUT_MS);

  const plan = async (request: GroupingRequest) =>
    db.transaction(async (tx) => planFacts(tx, { source, settings }, request));

  it('[DET-28] [DET-44] [DET-58] attaches to the player’s designated detected event, dismissed or not, reports a historical one, and takes no other', async () => {
    const dismissed = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        detectedStatus: 'dismissed',
        dismissedAt: new Date(NOW),
        dismissalReason: 'not_an_event',
      },
    });
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    const othersEvent = await insertDetectedEvent(db, { playerId: leaguePlayerId('p02') });
    await insertLeagueSeason(db, '2026-27');
    const { gameId } = await teamOneGameOn(db, '2026-11-16');
    const birthday = await insertCalendarCase(db, {
      playerId,
      derivedGameId: gameId,
      createdAt: T,
    });
    const planned = await plan({
      origin: 'model',
      resultId: source.resultId,
      facts: [
        designating(dismissed.id),
        designating(historical.id),
        designating(othersEvent.id),
        designating(birthday.event.id),
        designating(UNKNOWN_EVENT_ID),
      ],
    });
    expect(planned.map(({ plan: each }) => each)).toMatchObject([
      { kind: 'designated', event: { playerEventId: dismissed.id, detectedStatus: 'dismissed' } },
      { kind: 'reported', historicalEventId: historical.id },
      { kind: 'create', group: null },
      { kind: 'create', group: null },
      { kind: 'create', group: null },
    ]);
    const designated = [dismissed.id, historical.id, othersEvent.id, birthday.event.id];
    // An event deleted since the answer is designated no more, as its foreign key would have it.
    expect(planned.map(({ fact }) => fact.columns.designatedEventId)).toStrictEqual([
      ...designated,
      null,
    ]);
    expect(planned.map(({ fact }) => fact.target)).toStrictEqual([...designated, null]);
  });

  it('[DET-13] [DET-49] [DET-58] follows the owner’s choice, his fact skipping the coverage wait', async () => {
    const event = await insertDetectedEvent(db, { playerId });
    const attach = await plan({
      origin: 'user',
      resultId: source.resultId,
      eventTypeId: MEDIA_STORM,
      choice: { kind: 'attach', eventId: event.id },
    });
    const reported = await plan({
      origin: 'user',
      resultId: source.resultId,
      eventTypeId: MEDIA_STORM,
      choice: { kind: 'already_reported', historicalEventId: UNKNOWN_EVENT_ID },
    });
    const created = await plan({
      origin: 'user',
      resultId: source.resultId,
      eventTypeId: FEUD,
      choice: { kind: 'new_event' },
    });
    expect(attach).toMatchObject([
      {
        fact: { origin: 'user', columns: { eventTypeId: MEDIA_STORM, detectionConfidence: null } },
        plan: { kind: 'designated', event: { playerEventId: event.id } },
      },
    ]);
    expect(reported.map(({ plan: each }) => each)).toStrictEqual([
      { kind: 'reported', historicalEventId: UNKNOWN_EVENT_ID },
    ]);
    expect(created.map(({ plan: each }) => each)).toStrictEqual([{ kind: 'create', group: null }]);
  });

  it('[CL-DET-27] makes a fact of a threshold type wait, or bring its group, each waiting fact joining one group', async () => {
    // Five days before, within the seven days of the sheet: read only when its D days are.
    const waitingId = await waitingAt(toEpochMs(T - 5 * DAY_MS));
    const feud = { ...COLUMNS, eventTypeId: FEUD };
    const planned = await plan({
      origin: 'model',
      resultId: source.resultId,
      facts: [feud, feud, COLUMNS],
    });
    expect(kinds(planned)).toStrictEqual(['create', 'wait', 'create']);
    const [grouping] = planned;
    expect(grouping?.plan).toMatchObject({
      kind: 'create',
      group: { reference: { articleId: source.articleId }, members: [{ factId: waitingId }] },
    });
  });

  it('[CL-DET-21] [CL-DET-07] [CL-DET-27] checks the model’s facts that would create an event at their reference, never a waiting one nor the owner’s', async () => {
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: MEDIA_STORM, reference: T });
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: FEUD, reference: T });
    const model = await plan({ origin: 'model', resultId: source.resultId, facts: [COLUMNS] });
    const owners = await plan({
      origin: 'user',
      resultId: source.resultId,
      eventTypeId: MEDIA_STORM,
      choice: { kind: 'new_event' },
    });
    const waiting = await plan({
      origin: 'model',
      resultId: source.resultId,
      facts: [{ ...COLUMNS, eventTypeId: FEUD }],
    });
    // One of two facts that would create an event matches: the whole result does.
    const oneOfTwo = await plan({
      origin: 'model',
      resultId: source.resultId,
      facts: [{ ...COLUMNS, eventTypeId: TRADE_REQUEST }, COLUMNS],
    });
    const match = async (planned: typeof model) =>
      db.transaction(async (tx) => withdrawnMatch(tx, source, planned));
    expect(kinds(waiting)).toStrictEqual(['wait']);
    expect(await match(model)).toStrictEqual({ matches: true, groups: [] });
    expect(await match(owners)).toStrictEqual({ matches: false, groups: [] });
    expect(await match(waiting)).toStrictEqual({ matches: false, groups: [] });
    expect(await match(oneOfTwo)).toStrictEqual({ matches: true, groups: [] });
  });

  it('[CL-DET-21] [CL-DSN-06] matches the would-be instant on its day in the owner’s zone, within the window, not a day beyond', async () => {
    const setParameter = async (
      parameterKey: 'display.timeZone' | 'imports.duplicateMaxDateGapDays',
      value: string | number,
    ) =>
      db
        .insert(parameterOverrides)
        .values({ parameterKey, value })
        .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });
    await setParameter('display.timeZone', 'America/Los_Angeles');
    await setParameter('imports.duplicateMaxDateGapDays', 1);
    // Withdrawn on Monday 9 November; one day of window reaches 8 and 10 November in Los Angeles.
    await insertWithdrawalFingerprint(db, {
      playerId,
      eventTypeId: MEDIA_STORM,
      reference: toIsoDate('2026-11-09'),
    });
    const planned = await plan({ origin: 'model', resultId: source.resultId, facts: [COLUMNS] });
    const isMatchAt = async (at: number) => {
      const matched = await db.transaction(async (tx) =>
        withdrawnMatch(tx, { ...source, at: toEpochMs(at) }, planned),
      );
      return matched.matches;
    };
    // 03:00 UTC is the day before in Los Angeles, 09:00 UTC the same day.
    expect([
      await isMatchAt(Date.UTC(2026, 10, 8, 3, 0)),
      await isMatchAt(Date.UTC(2026, 10, 8, 9, 0)),
      await isMatchAt(Date.UTC(2026, 10, 11, 3, 0)),
      await isMatchAt(Date.UTC(2026, 10, 11, 9, 0)),
    ]).toStrictEqual([false, true, true, false]);
  });

  it('[CL-DET-21] [CL-DET-27] checks a group at the instant of its reference article, erasing it only when it matches', async () => {
    // A fact published five days after the article being grouped, but collected before it.
    const later = toEpochMs(T + 5 * DAY_MS);
    await waitingAt(later);
    const planned = await plan({
      origin: 'model',
      resultId: source.resultId,
      facts: [{ ...COLUMNS, eventTypeId: FEUD }, COLUMNS],
    });
    const match = async () => db.transaction(async (tx) => withdrawnMatch(tx, source, planned));
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: FEUD, reference: T });
    expect(await match()).toStrictEqual({ matches: false, groups: [] });
    // The media storm matches, the group does not: its waiting fact is not erased.
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: MEDIA_STORM, reference: T });
    expect(await match()).toStrictEqual({ matches: true, groups: [] });
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: FEUD, reference: later });
    const matched = await match();
    expect(matched.matches).toBe(true);
    expect(matched.groups).toMatchObject([{ reference: { at: later } }]);
  });
});
