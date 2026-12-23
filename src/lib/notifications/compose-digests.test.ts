import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  notificationMessages,
  taskRuns,
  teamSourceRefs,
} from '@/lib/db';
import { open } from '@/lib/incidents';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertBoxScores,
  insertCollectionRun,
  insertDetectedTrackedCase,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetSection,
  insertTrackedGameResult,
  leaguePlayerId,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { renderMessage } from './templates';

import type { DigestData } from './templates/data';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

// The digests composed at send time from the facts of the messages they group (TEL-19,
// TEL-20, TEL-23, CL-TEL-11, CL-TEL-12): one line and one link per message whose fact
// still holds, nothing of them stored before the send.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const PASS = '9b1c7e42-3d5a-4f8e-a6c1-000000000001';
const OTHER_PASS = '9b1c7e42-3d5a-4f8e-a6c1-000000000002';
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 7));
const FIRST_FAILURE = toEpochMs(NOW - 5 * HOUR_MS);
const SECOND_FAILURE = toEpochMs(NOW - 2 * HOUR_MS);
// The day after the game of team 1 on 10 November, which the tracked cases expect.
const AFTER_GAME = toEpochMs(Date.UTC(2026, 10, 11, 12));
const PROPOSAL_LINE = 'New type proposed';
const EXPORT_LINE = 'Incident — Export reminder';
const FAILED = { status: 'failed', attemptCount: 1, lastFailureKind: 'temporary' } as const;
// The content of a measured result, with its keys of tracking-and-validation.md §5.1.
const MEASURED = {
  kind: 'final',
  normalizedGap: 1,
  gapStatus: 'final',
  indicativeComparison: null,
  caseStatus: 'measured',
  statusReason: null,
  category: 'no_forecast',
  recordedAfterTipOff: false,
  lateForecast: false,
  profile: {
    validCount: 8,
    meanGap: 0.38,
    rangeLow: 0.05,
    rangeHigh: 0.7,
    verdictLevel: 'possible',
    direction: 'increase',
    profileConfidence: 'medium',
    verdictChanged: false,
  },
  noBacktestYet: false,
} as const;

/** A line of a digest, its game not started. */
function line(text: string, url: string) {
  return { text, afterTipOff: false, url };
}

/** The line of the proposal of the type `typeId`, which links its sheet. */
function proposalLine(typeId: string) {
  return line(PROPOSAL_LINE, `${BASE}/types/${typeId}`);
}

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load() {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  return import('./compose');
}

describe('the composition of a digest', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;
  let types = 0;

  /** A digest of kind `kind`, pending, to which messages are grouped. */
  const digest = async (kind: DigestData['kind']) =>
    insertNotificationMessage(db, { overrides: { kind } });

  /** A proposal of a new type grouped into `into`, or failed when `into` is null. */
  const proposal = async (into: number | null, failedAt: EpochMs | null = null) => {
    types += 1;
    const type = await insertEventType(db, {
      id: `proposed-type-${String(types)}`,
      name: `Proposed type ${String(types)}`,
      status: 'proposed',
    });
    const message = await insertNotificationMessage(db, {
      overrides: {
        kind: 'new_type_proposal',
        ...(into !== null && { status: 'grouped', groupedIntoMessageId: into }),
        ...(failedAt !== null && {
          ...FAILED,
          firstFailureAt: new Date(failedAt),
          lastFailureAt: new Date(failedAt),
        }),
      },
    });
    await insertMessageFact(db, { message, overrides: { eventTypeId: type.id } });
    return { message, typeId: type.id };
  };

  /** The export reminder grouped into `into`. */
  const exportReminder = async (into: number) => {
    const incidentId = await db.transaction(async (tx) => open(tx, { kind: 'export_reminder' }));
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'export_reminder', status: 'grouped', groupedIntoMessageId: into },
    });
    await insertMessageFact(db, { message, overrides: { incidentId } });
    return message;
  };

  const composeAt = async (messageId: number, at: EpochMs = NOW) => {
    const { composeMessage } = await load();
    return db.transaction(async (tx) => composeMessage(tx, messageId, at), READ_ONLY);
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    types = 0;
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-20] [TEL-19] [CL-TEL-11] writes one line and one link per message grouped into it, never one of another digest, proposals before incidents, under the quiet-hours title', async () => {
    const quiet = await digest('quiet_hours_digest');
    const reminder = await exportReminder(quiet.id);
    const { typeId } = await proposal(quiet.id);
    const otherDigest = await digest('quiet_hours_digest');
    await proposal(otherDigest.id);
    const expected: DigestData = {
      kind: 'quiet_hours_digest',
      title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
      lines: [proposalLine(typeId), line(EXPORT_LINE, `${BASE}/status`)],
      moreCount: 0,
      homeUrl: `${BASE}/`,
    };

    const composed = await composeAt(quiet.id);

    expect(reminder.groupedIntoMessageId).toBe(quiet.id);
    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [
          { factId: AN_ID, holds: true, hasGameStarted: false },
          { factId: AN_ID, holds: true, hasGameStarted: false },
        ],
      },
    });
  });

  it('[TEL-23] [TEL-19] drops the line of a grouped message whose fact no longer holds, and keeps its fact for the send check', async () => {
    const quiet = await digest('quiet_hours_digest');
    const kept = await proposal(quiet.id);
    const dropped = await proposal(quiet.id);
    await db
      .update(eventTypes)
      .set({ status: 'rejected', rejectionReason: 'out_of_scope' })
      .where(eq(eventTypes.id, dropped.typeId));

    const composed = await composeAt(quiet.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'quiet_hours_digest',
          title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
          lines: [proposalLine(kept.typeId)],
          moreCount: 0,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
    expect(composed.ok && composed.value.facts.map((fact) => fact.holds)).toStrictEqual([
      true,
      false,
    ]);
  });

  it('[TEL-19] [CL-TEL-11] orders the lines of one kind by their nearest game, those without a game last', async () => {
    await insertLeagueSeason(db, '2026-27');
    const quiet = await digest('quiet_hours_digest');
    const [noGame, later, sooner] = [
      await proposal(quiet.id),
      await proposal(quiet.id),
      await proposal(quiet.id),
    ];
    for (const [grouped, day] of [
      [later, '2026-11-13'],
      [sooner, '2026-11-10'],
    ] as const) {
      const { gameId } = await teamOneGameOn(db, day);
      await db
        .update(notificationMessages)
        .set({ gameId })
        .where(eq(notificationMessages.id, grouped.message.id));
    }

    const composed = await composeAt(quiet.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'quiet_hours_digest',
          title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
          lines: [sooner, later, noGame].map(({ typeId }) => proposalLine(typeId)),
          moreCount: 0,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[TEL-19] details at most the parameter number of lines and counts the others', async () => {
    const quiet = await digest('quiet_hours_digest');
    const max = await getParam(db, 'notifications.maxDetailedFacts');
    const grouped = [];
    for (let index = 0; index <= max; index += 1) {
      grouped.push(await proposal(quiet.id));
    }

    const composed = await composeAt(quiet.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'quiet_hours_digest',
          title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
          lines: grouped.slice(0, max).map(({ typeId }) => proposalLine(typeId)),
          moreCount: 1,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[CL-TEL-12] covers every failed message but the test message, a failed digest through the messages it grouped, a digest within it too, over the period from the earliest failure', async () => {
    const catchUp = await digest('catch_up');
    const failed = await proposal(null, SECOND_FAILURE);
    const failedDigest = await insertNotificationMessage(db, {
      overrides: {
        kind: 'pass_digest',
        ...FAILED,
        firstFailureAt: new Date(FIRST_FAILURE),
        lastFailureAt: new Date(FIRST_FAILURE),
      },
    });
    const nested = await insertNotificationMessage(db, {
      overrides: { kind: 'pass_digest', status: 'grouped', groupedIntoMessageId: failedDigest.id },
    });
    const inside = await proposal(nested.id);
    await insertNotificationMessage(db, {
      overrides: {
        kind: 'test_message',
        ...FAILED,
        firstFailureAt: new Date(toEpochMs(FIRST_FAILURE - HOUR_MS)),
        lastFailureAt: new Date(toEpochMs(FIRST_FAILURE - HOUR_MS)),
      },
    });

    const composed = await composeAt(catchUp.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'catch_up',
          title: { kind: 'catch_up', periodStartAt: FIRST_FAILURE, periodEndAt: NOW },
          lines: [proposalLine(failed.typeId), proposalLine(inside.typeId)],
          moreCount: 0,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[TEL-13] [CL-TEL-11] [TEL-19] titles a pass digest of tracked results alone by their number, each line after its tip-off', async () => {
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const [teamOne] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    await insertPlayer(db, { overrides: { currentTeamId: teamOne?.id ?? null } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    const pass = await digest('pass_digest');
    const caseIds: number[] = [];
    for (let index = 0; index < 2; index += 1) {
      const tracked = await insertDetectedTrackedCase(db, { playerId: P01 });
      await insertTrackedGameResult(db, {
        trackedCaseId: tracked.id,
        overrides: { content: { ...MEASURED, playerEventIds: [] } },
      });
      const message = await insertNotificationMessage(db, {
        overrides: {
          kind: 'tracked_game_result',
          status: 'grouped',
          groupedIntoMessageId: pass.id,
        },
      });
      await insertMessageFact(db, { message, overrides: { caseId: tracked.caseId } });
      caseIds.push(tracked.caseId);
    }

    const composed = await composeAt(pass.id, AFTER_GAME);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'pass_digest',
          title: { kind: 'tracked_results', count: 2 },
          lines: caseIds.map((caseId) => ({
            ...line('Results of 1 tracked game', `${BASE}/cases/${String(caseId)}`),
            afterTipOff: true,
          })),
          moreCount: 0,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[TEL-11] [CL-TEL-13] [TEL-23] refuses a digest that groups an alert whose profile values are not in its sheet yet, while a member whose fact is gone only loses its line', async () => {
    const quiet = await digest('quiet_hours_digest');
    await proposal(quiet.id);
    await insertPlayer(db);
    await insertEventType(db);
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { profileState: 'pending', frozenAt: null },
    });
    const alert = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'grouped', groupedIntoMessageId: quiet.id },
    });
    await insertMessageFact(db, { message: alert, overrides: { alertSheetId: sheet.id } });
    const other = await digest('quiet_hours_digest');
    const kept = await proposal(other.id);
    await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'grouped', groupedIntoMessageId: other.id },
    });

    const withoutFact = await composeAt(other.id);

    await expect(composeAt(quiet.id)).resolves.toStrictEqual({
      ok: false,
      error: 'profile_pending',
    });
    expect(withoutFact.ok && withoutFact.value.text).toBe(
      renderMessage(
        {
          kind: 'quiet_hours_digest',
          title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
          lines: [proposalLine(kept.typeId)],
          moreCount: 0,
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    );
  });

  it('[TEL-19] [CL-TEL-11] composes a pass digest of other facts, titled by the task that writes it while it has no pass', async () => {
    const pass = await digest('pass_digest');
    const { typeId } = await proposal(pass.id);

    await expect(composeAt(pass.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: [
          '<b>Egoscope · Digest — Notification sending, Sunday 8 November 2026, 08:00 Paris time</b>',
          `<a href="${BASE}/types/${typeId}">New type proposed</a>`,
        ].join('\n'),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  /** A run of the task `taskKey` of the pass `passId`, started `minutesBefore` NOW. */
  const run = async (taskKey: TaskKey, minutesBefore: number, passId = PASS) => {
    const at = new Date(NOW - minutesBefore * MINUTE_MS);
    return insertCollectionRun(db, {
      overrides: { taskKey, passId, dueAt: at, startedAt: at, finishedAt: at },
    });
  };

  /** A pass digest of the pass PASS, of one proposal, written `createdAt`. */
  const passDigest = async (createdAt: EpochMs = NOW) => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'pass_digest', passId: PASS, createdAt: new Date(createdAt) },
    });
    await proposal(message.id);
    return message.id;
  };

  /** The title of the digest `messageId`, the rows read in the order the table stores them. */
  const titleLine = async (messageId: number) => {
    const { composeMessage } = await load();
    const composed = await readInStorageOrder(db, async (tx) => composeMessage(tx, messageId, NOW));
    return composed.ok && composed.value.text.split('\n', 1)[0];
  };

  it('[CL-TEL-11] titles a pass digest by the task and the start of the first run of its pass, not by a run chained to it nor by one of another pass', async () => {
    await run('statistics-update', 120, OTHER_PASS);
    const chained = await run('detection', 20);
    const first = await run('news-collection', 30);
    await db
      .update(taskRuns)
      .set({ trigger: 'chained', parentRunId: first.id })
      .where(eq(taskRuns.id, chained.id));

    await expect(titleLine(await passDigest())).resolves.toBe(
      '<b>Egoscope · Digest — News collection, Sunday 8 November 2026, 07:30 Paris time</b>',
    );
  });

  it('[CL-TEL-11] takes the run of the lower identifier among those of a pass that start at one instant', async () => {
    const lower = await run('news-collection', 30);
    await run('detection', 30);
    // Written again, the run of the lower identifier is stored last.
    await db.update(taskRuns).set({ summary: {} }).where(eq(taskRuns.id, lower.id));

    await expect(titleLine(await passDigest())).resolves.toBe(
      '<b>Egoscope · Digest — News collection, Sunday 8 November 2026, 07:30 Paris time</b>',
    );
  });

  it('[CL-TEL-11] titles a pass digest whose pass has no run left by the task that writes it and the instant it was written', async () => {
    await run('news-collection', 30, OTHER_PASS);

    const writtenAt = toEpochMs(NOW - 3 * HOUR_MS);
    const messageId = await passDigest(writtenAt);

    await expect(titleLine(messageId)).resolves.toBe(
      '<b>Egoscope · Digest — Notification sending, Sunday 8 November 2026, 05:00 Paris time</b>',
    );
  });
});
