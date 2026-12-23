import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  classificationIncidentDetails,
  createTestDatabase,
  games,
  journalEntries,
  teams,
  teamSourceRefs,
} from '@/lib/db';
import { classificationChain, classificationIncidentSummary } from '@/lib/detection';
import { close, open } from '@/lib/incidents';
import { getParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { renderMessage } from './templates';

import type { IncidentData, IncidentEndData } from './templates/data';
import type { Database } from '@/lib/db';
import type { IncidentOpening } from '@/lib/incidents';
import type { EpochMs } from '@/lib/time';

// The incident messages and the export reminder composed at send time (TEL-15, TEL-23,
// TRV-54, CL-TEL-04, CL-DET-05): the incidents as stored, open or closed, what they affect,
// and the classification queue as the detection counts it now.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
const OPENED = toEpochMs(NOW - 2 * HOUR_MS);
const EARLIER = toEpochMs(NOW - 3 * HOUR_MS);
const FIRST_OUTLET = 'Harbor Daily';
const SECOND_OUTLET = 'Coastline Courier';
// Workers AI's day ends at 00:00 UTC (CL-TRV-12): a refusal that asks for no delay holds until then.
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 9));
// A server whose language model is Workers AI alone, with dummy values (DET-08).
const WORKERS_AI_ONLY = {
  CLOUDFLARE_ACCOUNT_ID: 'invented-compose-account',
  CLOUDFLARE_AI_API_TOKEN: 'made-up-compose-workers-ai-token',
};

/** A classification summary and the game of its nearest player, which the tests' queue has. */
function nearestGameOf(summary: Awaited<ReturnType<typeof classificationIncidentSummary>>) {
  if (summary?.nearest.kind !== 'game') {
    throw new Error('The player of the queue has no next game.');
  }
  return { summary, game: summary.nearest.game };
}

/** The composer, loaded afresh with the deployment's address (TEL-07) and `variables`. */
async function load(variables: Readonly<Record<string, string>>) {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return import('./compose');
}

/** A refusal for quota of Workers AI that asks for no delay, as the quota guard records it. */
async function refuseWorkersAi(db: Database): Promise<void> {
  const call = {
    httpRequests: 1,
    tokens: 0,
    neurons: 0,
    requestsResetAt: null,
    tokensResetAt: null,
  };
  const refused = {
    ok: false as const,
    error: { kind: 'quota_refused', retryAfterMs: null },
    call,
  };
  await withQuota(db, { service: 'workersAi', estimate: {}, priority: false }, async () => {
    await Promise.resolve();
    return refused;
  });
}

describe('the composition of an incident message', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;
  let restoreClock: () => void;

  const setClock = (at: EpochMs) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(at));
  };

  const opened = async (opening: IncidentOpening): Promise<number> => {
    const id = await db.transaction(async (tx) => open(tx, opening));
    if (id === null) {
      throw new Error('The incident was already open.');
    }
    return id;
  };

  /** A message of kind `kind` about the incidents `incidentIds`, one fact each. */
  const incidentMessage = async (
    kind: 'incident_start' | 'incident_reminder' | 'incident_end' | 'export_reminder',
    incidentIds: readonly number[],
  ) => {
    const message = await insertNotificationMessage(db, { overrides: { kind } });
    for (const incidentId of incidentIds) {
      await insertMessageFact(db, {
        message,
        overrides: { incidentId, reminderNumber: kind === 'incident_reminder' ? 1 : null },
      });
    }
    return message;
  };

  /** The first journal entry of the incident, which its message links to. */
  const journalOf = async (incidentId: number) => {
    const [entry] = await db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.incidentId, incidentId))
      .orderBy(asc(journalEntries.id));
    return `${BASE}/journal?entry=${String(entry?.id)}`;
  };

  const composeAt = async (
    messageId: number,
    at: EpochMs = NOW,
    variables: Readonly<Record<string, string>> = {},
  ) => {
    const { composeMessage } = await load(variables);
    return db.transaction(async (tx) => composeMessage(tx, messageId, at), READ_ONLY);
  };

  beforeEach(async () => {
    restoreClock = installFakeClock(fixedClock(NOW));
    onTestFinished(() => {
      restoreClock();
    });
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-15] [CL-TEL-04] names the outlets of the sources of a press incident once each, since the earliest, with the link of the sources', async () => {
    const first = await insertPressSource(db, { overrides: { outletName: FIRST_OUTLET } });
    const second = await insertPressSource(db, { overrides: { outletName: SECOND_OUTLET } });
    const firstDown = await opened({
      kind: 'press_source_down',
      pressSourceId: first.id,
      since: OPENED,
    });
    const secondDown = await opened({
      kind: 'press_source_down',
      pressSourceId: second.id,
      since: EARLIER,
    });
    const sameOutlet = await insertPressSource(db, { overrides: { outletName: FIRST_OUTLET } });
    const sameOutletDown = await opened({
      kind: 'press_source_down',
      pressSourceId: sameOutlet.id,
      since: OPENED,
    });
    const message = await incidentMessage('incident_start', [
      firstDown,
      secondDown,
      sameOutletDown,
    ]);
    const expected: IncidentData = {
      kind: 'incident_start',
      incidentKind: 'press_source_down',
      subjects: [FIRST_OUTLET, SECOND_OUTLET],
      since: EARLIER,
      classification: null,
      url: `${BASE}/collection/sources`,
    };

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [
          { factId: AN_ID, holds: true, hasGameStarted: false },
          { factId: AN_ID, holds: true, hasGameStarted: false },
          { factId: AN_ID, holds: true, hasGameStarted: false },
        ],
      },
    });
  });

  it('[TEL-15] [CL-TEL-04] [CL-TEL-02] names the outlet of a silent source, with the link of the sources', async () => {
    const source = await insertPressSource(db, { overrides: { outletName: SECOND_OUTLET } });
    const silent = await opened({
      kind: 'press_source_silent',
      pressSourceId: source.id,
      since: OPENED,
    });
    const message = await incidentMessage('incident_reminder', [silent]);
    const expected: IncidentData = {
      kind: 'incident_reminder',
      incidentKind: 'press_source_silent',
      subjects: [SECOND_OUTLET],
      since: OPENED,
      classification: null,
      url: `${BASE}/collection/sources`,
    };

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-23] says an incident that ended before its start was sent no longer holds', async () => {
    const source = await insertPressSource(db, { overrides: { outletName: FIRST_OUTLET } });
    const down = await opened({ kind: 'press_source_down', pressSourceId: source.id });
    const message = await incidentMessage('incident_reminder', [down]);
    await db.transaction(async (tx) =>
      close(tx, { kind: 'press_source_down', pressSourceId: source.id }),
    );

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
  });

  it('[TEL-15] [CL-TEL-04] [CL-DET-05] [DET-11] [CL-STA-14] writes the classification incident with the waiting articles, the nearest player and his game with its time-TBD flag, the planned resumption and the cause', async () => {
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const [teamOne] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    await insertPlayer(db, { overrides: { currentTeamId: teamOne?.id ?? null } });
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, { pressSourceId });
    await insertArticlePart(db, { articleId: article.id, playerId: P01 });
    const incidentId = await opened({
      kind: 'quota_reached',
      serviceRole: 'language_model',
      quotaCauses: ['limit_reached'],
      waitingArticles: 1,
      since: OPENED,
    });
    await db.insert(classificationIncidentDetails).values({ incidentId, cause: 'limit_reached' });
    const message = await incidentMessage('incident_start', [incidentId]);
    const chain = await classificationChain(db);
    const { summary, game } = nearestGameOf(await classificationIncidentSummary(db, chain));
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, game.gameId));
    const [opponent] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, game.opponentTeamId));
    const expected: IncidentData = {
      kind: 'incident_start',
      incidentKind: 'quota_reached',
      subjects: ['Language model'],
      since: OPENED,
      classification: {
        waitingArticles: 1,
        nearestPlayer: {
          playerName: 'Ansel Varga',
          game: {
            gameId: game.gameId,
            scheduledStartAt: toEpochMs(game.scheduledStartAt),
            isStartTimeTbd: true,
            usDate: gameDay(toEpochMs(game.scheduledStartAt)),
            opponentName: opponent?.name ?? '',
            isHome: game.venue === 'home',
          },
        },
        plannedResumeAt: summary.plannedResumptionAt,
        cause: 'limit_reached',
      },
      url: await journalOf(incidentId),
    };

    const composed = await composeAt(message.id);

    expect(summary.eligible).toBe(1);
    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[TEL-15] [CL-TEL-04] [CL-DET-05] plans the resumption of the classification incident at the quota reset of a provider of the configured chain', async () => {
    await insertPlayer(db);
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, { pressSourceId });
    await insertArticlePart(db, { articleId: article.id, playerId: P01 });
    const incidentId = await opened({
      kind: 'quota_reached',
      serviceRole: 'language_model',
      quotaCauses: ['limit_reached'],
      waitingArticles: 1,
      since: OPENED,
    });
    await db.insert(classificationIncidentDetails).values({ incidentId, cause: 'limit_reached' });
    await refuseWorkersAi(db);
    const message = await incidentMessage('incident_start', [incidentId]);
    const expected: IncidentData = {
      kind: 'incident_start',
      incidentKind: 'quota_reached',
      subjects: ['Language model'],
      since: OPENED,
      classification: {
        waitingArticles: 1,
        nearestPlayer: null,
        plannedResumeAt: NEXT_UTC_DAY,
        cause: 'limit_reached',
      },
      url: await journalOf(incidentId),
    };

    const composed = await composeAt(message.id, NOW, WORKERS_AI_ONLY);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[TEL-15] writes a quota incident of another service with its label and no queue', async () => {
    const incidentId = await opened({
      kind: 'quota_reached',
      serviceRole: 'stats_source',
      quotaCauses: ['refused_before_limit'],
      since: OPENED,
    });
    const message = await incidentMessage('incident_start', [incidentId]);

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'incident_start',
          incidentKind: 'quota_reached',
          subjects: ['Stats source'],
          since: OPENED,
          classification: null,
          url: await journalOf(incidentId),
        },
        zone,
      ),
    );
  });

  it('[TEL-15] [TEL-23] writes no queue for a classification incident that ended before its start was sent, even while another one is open', async () => {
    const incidentId = await opened({
      kind: 'quota_reached',
      serviceRole: 'language_model',
      quotaCauses: ['limit_reached'],
      waitingArticles: 0,
      since: OPENED,
    });
    const message = await incidentMessage('incident_start', [incidentId]);
    await db.transaction(async (tx) =>
      close(tx, { kind: 'quota_reached', serviceRole: 'language_model' }),
    );
    const reopened = await opened({
      kind: 'quota_reached',
      serviceRole: 'language_model',
      quotaCauses: ['limit_reached'],
      waitingArticles: 0,
    });
    await db
      .insert(classificationIncidentDetails)
      .values({ incidentId: reopened, cause: 'limit_reached' });
    const summary = await classificationIncidentSummary(db, await classificationChain(db));
    expect(summary?.incidentId).toBe(reopened);
    const expected: IncidentData = {
      kind: 'incident_start',
      incidentKind: 'quota_reached',
      subjects: ['Language model'],
      since: OPENED,
      classification: null,
      url: await journalOf(incidentId),
    };

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: false, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-15] treats an incident message of a kind that no message announces as a bug', async () => {
    const warning = await opened({ kind: 'quota_warning', serviceRole: 'news_feeds' });
    const message = await incidentMessage('incident_start', [warning]);

    await expect(composeAt(message.id)).rejects.toThrow('quota_warning');
  });

  it('[TEL-15] [CL-TEL-08] writes the end of an incident with its start and its end, which holds once it is closed', async () => {
    const incidentId = await opened({
      kind: 'stats_source_unavailable',
      cause: 'not_answering',
      since: OPENED,
    });
    const message = await incidentMessage('incident_end', [incidentId]);
    const stillOpen = await composeAt(message.id);
    const closedAt = toEpochMs(NOW + HOUR_MS);
    setClock(closedAt);
    await db.transaction(async (tx) =>
      close(tx, { kind: 'stats_source_unavailable', cause: 'not_answering' }),
    );
    const expected: IncidentEndData = {
      kind: 'incident_end',
      incidentKind: 'stats_source_unavailable',
      subjects: [],
      startedAt: OPENED,
      endedAt: closedAt,
      url: await journalOf(incidentId),
    };

    const ended = await composeAt(message.id, toEpochMs(closedAt + HOUR_MS));

    expect(stillOpen.ok && stillOpen.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
    expect(ended).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TRV-54] [H-TEL-07] writes the export reminder with no export yet and the screen that exports, which holds while its reminder is open', async () => {
    const incidentId = await opened({ kind: 'export_reminder' });
    const message = await incidentMessage('export_reminder', [incidentId]);

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(
          { kind: 'export_reminder', lastExportAt: null, exportUrl: `${BASE}/status` },
          zone,
        ),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
    await db.transaction(async (tx) => close(tx, { kind: 'export_reminder' }));
    const closed = await composeAt(message.id);
    expect(closed.ok && closed.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
  });

  it('[TEL-15] refuses an incident message that has no incident left', async () => {
    const message = await incidentMessage('incident_start', []);

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: false,
      error: 'fact_not_found',
    });
  });
});
