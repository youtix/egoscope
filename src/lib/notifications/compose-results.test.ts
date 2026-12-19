import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  eventTypes,
  games,
  teams,
  teamSourceRefs,
  typeOccurrences,
} from '@/lib/db';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertBoxScores,
  insertDetectedTrackedCase,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
  insertTrackedGameResult,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';
import { trackedCase } from '@/lib/tracking';
import { sentence } from '@/lib/wording';

import { renderMessage } from './templates';

import type { NewTypeProposalData, TrackedGameResultData } from './templates/data';
import type { Database } from '@/lib/db';

// A tracked game's result and a type proposal composed at send time (TEL-13, TEL-14,
// TEL-23): the content that tracking stored (tracking-and-validation.md §5.1), the proposal
// as its type stands.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const PROPOSED = 'proposed-tunnel-talk';
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
// A later game of team 1 than the one the case expects.
const MEASURED_DAY = '2026-11-13';
// What a message reads of the profile, its confidence aside.
const WRITTEN_PROFILE = {
  validCount: 8,
  meanGap: 0.38,
  rangeLow: 0.05,
  rangeHigh: 0.7,
  verdictLevel: 'possible',
  direction: 'increase',
  verdictChanged: false,
} as const;
const PROFILE = { ...WRITTEN_PROFILE, profileConfidence: 'medium' } as const;
// The content of a measured result, with its keys of tracking-and-validation.md §5.1.
const MEASURED = {
  kind: 'final',
  minutes: 34,
  performanceIndex: 21.5,
  baseline: { mean: 18.2, standardDeviation: 3.3 },
  normalizedGap: 1,
  gapStatus: 'final',
  indicativeComparison: null,
  caseStatus: 'measured',
  statusReason: null,
  forecast: null,
  category: 'no_forecast',
  recordedAfterTipOff: false,
  lateForecast: false,
  profile: PROFILE,
  noBacktestYet: true,
} as const;

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load() {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  return import('./compose');
}

/** The message `messageId` composed now. */
async function composeNow(db: Database, messageId: number) {
  const { composeMessage } = await load();
  return db.transaction(async (tx) => composeMessage(tx, messageId, NOW), READ_ONLY);
}

/** A tracked case of the player with a result of `content`, and its message. */
async function resultMessage(db: Database, content: Readonly<Record<string, unknown>>) {
  const tracked = await insertDetectedTrackedCase(db, { playerId: P01 });
  const [event] = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.caseId, tracked.caseId));
  const eventId = event?.id ?? 0;
  await insertTrackedGameResult(db, {
    trackedCaseId: tracked.id,
    overrides: { content: { ...content, caseId: tracked.caseId, playerEventIds: [eventId] } },
  });
  const message = await insertNotificationMessage(db, {
    overrides: { kind: 'tracked_game_result', playerId: P01 },
  });
  await insertMessageFact(db, { message, overrides: { caseId: tracked.caseId } });
  return { message, caseId: tracked.caseId, eventId };
}

/** The name of the team that team `teamId` meets in the game `gameId`. */
async function opponentName(db: Database, teamId: number, gameId: number): Promise<string> {
  const [row] = await db.select().from(games).where(eq(games.id, gameId));
  const opponentId = row?.homeTeamId === teamId ? row.awayTeamId : row?.homeTeamId;
  const [opponent] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(eq(teams.id, opponentId ?? 0));
  return opponent?.name ?? '';
}

/** The game of a case as its message names it, from tracking's own read, for team `teamId`. */
async function gameOf(
  db: Database,
  teamId: number,
  caseId: number,
): Promise<TrackedGameResultData['game']> {
  const read = await trackedCase(db, caseId);
  const game = read?.measuredGame ?? read?.expectedGame ?? null;
  if (game === null) {
    return null;
  }
  return {
    scheduledStartAt: game.scheduledStartAt,
    isStartTimeTbd: game.isStartTimeTbd,
    usDate: gameDay(game.scheduledStartAt),
    opponentName: await opponentName(db, teamId, game.gameId),
  };
}

/** The data of the message of the measured result of the case `caseId`. */
async function measuredData(
  db: Database,
  teamId: number,
  caseId: number,
): Promise<TrackedGameResultData> {
  return {
    kind: 'tracked_game_result',
    playerName: 'Ansel Varga',
    game: await gameOf(db, teamId, caseId),
    result: {
      kind: 'final',
      normalizedGap: 1,
      gapStatus: 'final',
      indicativeComparison: null,
      category: 'no_forecast',
      recordedAfterTipOff: false,
      lateForecast: false,
      profile: WRITTEN_PROFILE,
      noBacktestYet: true,
    },
    statusReasonLabel: null,
    belowThreshold: null,
    targetUrl: `${BASE}/cases/${String(caseId)}`,
    validationTableUrl: `${BASE}/validation`,
  };
}

/** A type proposed by the detection, with `articles` articles behind it, and its message. */
async function proposalMessage(
  db: Database,
  proposal: Readonly<{
    name: string;
    definition: string | null;
    articles: number;
    isIntimateSubject?: boolean;
  }>,
) {
  const { name, definition, articles, isIntimateSubject = false } = proposal;
  const type = await insertEventType(db, {
    id: PROPOSED,
    name,
    definition,
    isIntimateSubject,
    status: 'proposed',
    createdAt: new Date(NOW),
  });
  // and one article of another type, which the proposal does not count
  const occurrences = [...Array.from({ length: articles }, () => type.id), MEDIA_STORM];
  for (const [index, eventTypeId] of occurrences.entries()) {
    await db.insert(typeOccurrences).values({
      eventTypeId,
      playerId: P01,
      articleUrl: `https://news.example.test/stories/${String(index)}`,
      articlePublishedAt: new Date(NOW),
      articlePublicationPrecision: 'exact',
    });
  }
  const message = await insertNotificationMessage(db, {
    overrides: { kind: 'new_type_proposal' },
  });
  await insertMessageFact(db, { message, overrides: { eventTypeId: type.id } });
  return message;
}

// The data of the message of the proposal that the tests make.
const PROPOSAL: NewTypeProposalData = {
  kind: 'new_type_proposal',
  name: 'Tunnel talk',
  definition: 'Words exchanged in the tunnel before a game.',
  articleCount: 3,
  proposedAt: NOW,
  typeUrl: `${BASE}/types/${PROPOSED}`,
};

describe('the composition of a result or a proposal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;
  let teamOneId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const [teamOne] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    teamOneId = teamOne?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: teamOneId } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('a tracked game result', () => {
    it('[TEL-13] [TEL-02] [CL-STA-14] writes the stored result of the case, the game it measured with its time-TBD flag and the absolute link of the case', async () => {
      const { message, caseId } = await resultMessage(db, MEASURED);
      const { gameId } = await teamOneGameOn(db, MEASURED_DAY);
      await db.update(cases).set({ measuredGameId: gameId }).where(eq(cases.id, caseId));
      await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, gameId));
      const expected = await measuredData(db, teamOneId, caseId);

      await expect(composeNow(db, message.id)).resolves.toStrictEqual({
        ok: true,
        value: {
          text: renderMessage(expected, zone),
          facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
        },
      });
      expect(expected.game?.usDate).toBe(MEASURED_DAY);
      expect(expected.game?.isStartTimeTbd).toBe(true);
    });

    it('[TEL-13] [SUI-19] [CL-SEN-03] writes the label of the reason that replaces a measurement, or of the status for the criteria that excluded the case', async () => {
      const pending = await resultMessage(db, {
        ...MEASURED,
        caseStatus: 'not_measurable',
        statusReason: 'statistics_pending',
        normalizedGap: null,
        gapStatus: null,
      });
      const excluded = await resultMessage(db, {
        ...MEASURED,
        caseStatus: 'excluded',
        statusReason: 'minutes below the floor',
      });
      const pendingData = await measuredData(db, teamOneId, pending.caseId);
      const excludedData = await measuredData(db, teamOneId, excluded.caseId);

      const pendingText = await composeNow(db, pending.message.id);
      const excludedText = await composeNow(db, excluded.message.id);

      expect(pendingText.ok && pendingText.value.text).toBe(
        renderMessage(
          {
            ...pendingData,
            result: { ...pendingData.result, normalizedGap: null, gapStatus: null },
            statusReasonLabel: 'Statistics pending',
          },
          zone,
        ),
      );
      expect(excludedText.ok && excludedText.value.text).toBe(
        renderMessage({ ...excludedData, statusReasonLabel: 'Excluded (doubtful case)' }, zone),
      );
    });

    it('[TEL-13] [SEN-31] writes a profile below the case threshold with its count, none from the threshold on, and links the sheet of the event when it is on one', async () => {
      const { message, caseId, eventId } = await resultMessage(db, {
        ...MEASURED,
        profile: { ...PROFILE, validCount: 4 },
      });
      const sheet = await insertAlertSheet(db, { playerId: P01 });
      const section = await insertSheetSection(db, { alertSheetId: sheet.id });
      await insertSheetEvent(db, { sectionId: section.id, playerEventId: eventId });
      const data = await measuredData(db, teamOneId, caseId);

      const composed = await composeNow(db, message.id);

      expect(composed.ok && composed.value.text).toBe(
        renderMessage(
          {
            ...data,
            result: { ...data.result, profile: { ...WRITTEN_PROFILE, validCount: 4 } },
            belowThreshold: { validCount: 4, threshold: 5 },
            targetUrl: `${BASE}/alerts/${String(sheet.id)}`,
          },
          zone,
        ),
      );
      const reached = await resultMessage(db, {
        ...MEASURED,
        profile: { ...PROFILE, validCount: 5 },
      });
      const reachedData = await measuredData(db, teamOneId, reached.caseId);
      const atThreshold = await composeNow(db, reached.message.id);
      expect(atThreshold.ok && atThreshold.value.text).toBe(
        renderMessage(
          {
            ...reachedData,
            result: { ...reachedData.result, profile: { ...WRITTEN_PROFILE, validCount: 5 } },
          },
          zone,
        ),
      );
    });
  });

  describe('a type proposal', () => {
    it('[TEL-14] [CL-TEL-10] writes the proposed type, its definition and the number of its articles', async () => {
      const message = await proposalMessage(db, {
        name: 'Tunnel talk',
        definition: 'Words exchanged in the tunnel before a game.',
        articles: 3,
      });

      await expect(composeNow(db, message.id)).resolves.toStrictEqual({
        ok: true,
        value: {
          text: renderMessage(PROPOSAL, zone),
          facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
        },
      });
    });

    it('[TEL-14] [CL-DET-18] writes no name or definition that the detection did not keep', async () => {
      const notKept = sentence('notifications.textNotKept');
      const message = await proposalMessage(db, {
        name: notKept,
        definition: notKept,
        articles: 1,
      });

      const composed = await composeNow(db, message.id);

      expect(composed.ok && composed.value.text).toBe(
        renderMessage({ ...PROPOSAL, name: null, definition: null, articleCount: 1 }, zone),
      );
    });

    it('[DSN-35] [TEL-14] names a proposed type with the intimate-subject mark "sensitive event", without its name or definition', async () => {
      const message = await proposalMessage(db, {
        name: 'Tunnel talk',
        definition: 'Words exchanged in the tunnel before a game.',
        articles: 3,
        isIntimateSubject: true,
      });
      const sensitive = sentence('notifications.sensitiveEvent');

      const composed = await composeNow(db, message.id);

      expect(composed.ok && composed.value.text).toBe(
        renderMessage({ ...PROPOSAL, name: sensitive, definition: null }, zone),
      );
    });

    it('[TEL-23] says a proposal no longer holds once its type is no longer proposed', async () => {
      const message = await proposalMessage(db, {
        name: 'Tunnel talk',
        definition: null,
        articles: 0,
      });
      await db
        .update(eventTypes)
        .set({ status: 'rejected', rejectionReason: 'out_of_scope' })
        .where(eq(eventTypes.id, PROPOSED));

      const composed = await composeNow(db, message.id);

      expect(composed.ok && composed.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
    });
  });
});
