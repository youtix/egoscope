import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { classificationIncidentDetails, createTestDatabase, journalEntries } from '@/lib/db';
import { classificationChain, classificationIncidentSummary } from '@/lib/detection';
import { close, open } from '@/lib/incidents';
import { getParam, setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertMessageFact,
  insertNotificationMessage,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { renderMessage } from './templates';

import type { IncidentData, IncidentEndData } from './templates/data';
import type { Database } from '@/lib/db';
import type { IncidentCause, IncidentOpening } from '@/lib/incidents';
import type { EpochMs } from '@/lib/time';

// The incident cycle at send time (TEL-15, CL-TEL-08, notifications domain model §1.7): the
// incidents of one kind and subject, each opened within the recurrence window of the previous
// one's closing. A reminder holds while an incident of its cycle is open; an end covers the
// cycle from its first start and no longer holds once the cycle reopened.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const HOUR_MS = 3_600_000;
const at = (hour: number): EpochMs => toEpochMs(Date.UTC(2026, 10, 8, hour));
const TEN = at(10);
const ELEVEN = at(11);
const TWELVE = at(12);
const ONE_PM = at(13);
const TWO_PM = at(14);
const THREE_PM = at(15);
const FOUR_PM = at(16);
const NOT_ANSWERING = { kind: 'stats_source_unavailable', cause: 'not_answering' } as const;
const SOURCE_LATE = { kind: 'stats_source_unavailable', cause: 'source_late' } as const;
const CLASSIFICATION = { kind: 'quota_reached', serviceRole: 'language_model' } as const;
// A recurrence window other than the default, which the cycle must read.
const GRACE_HOURS = 2;

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load() {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  return import('./compose');
}

describe('the incident cycle of a message', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let zone: string;
  let graceMs: number;
  let restoreClock: () => void;

  const setClock = (instant: EpochMs) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(instant));
  };

  /** The incident that `opening` opens at `instant`. */
  const openAt = async (instant: EpochMs, opening: IncidentOpening): Promise<number> => {
    setClock(instant);
    const id = await db.transaction(async (tx) => open(tx, opening));
    if (id === null) {
      throw new Error('The incident was already open.');
    }
    return id;
  };

  /** The open incident of `cause` closed at `instant`. */
  const closeAt = async (instant: EpochMs, cause: IncidentCause) => {
    setClock(instant);
    await db.transaction(async (tx) => close(tx, cause));
  };

  /** A message of kind `kind` about the incident `incidentId`. */
  const incidentMessage = async (
    kind: 'incident_start' | 'incident_reminder' | 'incident_end',
    incidentId: number,
  ) => {
    const message = await insertNotificationMessage(db, { overrides: { kind } });
    await insertMessageFact(db, {
      message,
      overrides: { incidentId, reminderNumber: kind === 'incident_reminder' ? 1 : null },
    });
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

  /** The message `messageId` composed at `instant`, the clock set there. */
  const composeAt = async (messageId: number, instant: EpochMs) => {
    setClock(instant);
    const { composeMessage } = await load();
    return db.transaction(async (tx) => composeMessage(tx, messageId, instant), READ_ONLY);
  };

  /** Whether each fact of the message `messageId` holds at `instant`. */
  const holdsAt = async (messageId: number, instant: EpochMs) => {
    const composed = await composeAt(messageId, instant);
    return composed.ok && composed.value.facts.map((fact) => fact.holds);
  };

  beforeEach(async () => {
    restoreClock = installFakeClock(fixedClock(TEN));
    onTestFinished(() => {
      restoreClock();
    });
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    zone = await getParam(db, 'display.timeZone');
    const grace = {
      key: 'notifications.incidentRecurrenceGraceHours',
      value: GRACE_HOURS,
    } as const;
    await db.transaction(async (tx) => setParam(tx, { ...grace, expectedVersion: 0 }));
    graceMs = GRACE_HOURS * HOUR_MS;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-15] [CL-TEL-08] writes the end of a cycle of two incidents from the first start to the final end', async () => {
    await openAt(TEN, NOT_ANSWERING);
    await closeAt(ONE_PM, NOT_ANSWERING);
    const second = await openAt(TWO_PM, NOT_ANSWERING);
    await closeAt(THREE_PM, NOT_ANSWERING);
    const message = await incidentMessage('incident_end', second);
    const expected: IncidentEndData = {
      kind: 'incident_end',
      incidentKind: 'stats_source_unavailable',
      subjects: [],
      startedAt: TEN,
      endedAt: THREE_PM,
      url: await journalOf(second),
    };

    const composed = await composeAt(message.id, FOUR_PM);

    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
    expect(composed.ok && composed.value.text).toContain('(5 h)');
  });

  it('[TEL-15] [CL-TEL-08] [TEL-23] says the end of an incident no longer holds once its source reopened within the window, and holds when it reopened at its end', async () => {
    const within = await insertPressSource(db);
    const after = await insertPressSource(db);
    const firstWithin = await openAt(TEN, { kind: 'press_source_down', pressSourceId: within.id });
    const firstAfter = await openAt(TEN, { kind: 'press_source_down', pressSourceId: after.id });
    await closeAt(ONE_PM, { kind: 'press_source_down', pressSourceId: within.id });
    await closeAt(ONE_PM, { kind: 'press_source_down', pressSourceId: after.id });
    const endWithin = await incidentMessage('incident_end', firstWithin);
    const endAfter = await incidentMessage('incident_end', firstAfter);
    const windowEnd = toEpochMs(ONE_PM + graceMs);
    await openAt(toEpochMs(windowEnd - 1), {
      kind: 'press_source_down',
      pressSourceId: within.id,
    });
    const secondAfter = await openAt(windowEnd, {
      kind: 'press_source_down',
      pressSourceId: after.id,
    });
    const closedAt = toEpochMs(windowEnd + HOUR_MS);
    await closeAt(closedAt, { kind: 'press_source_down', pressSourceId: after.id });
    const secondEnd = await incidentMessage('incident_end', secondAfter);
    const later = toEpochMs(closedAt + HOUR_MS);

    expect(await holdsAt(endWithin.id, later)).toStrictEqual([false]);
    expect(await holdsAt(endAfter.id, later)).toStrictEqual([true]);
    const composed = await composeAt(secondEnd.id, later);
    expect(composed.ok && composed.value.text).toBe(
      renderMessage(
        {
          kind: 'incident_end',
          incidentKind: 'press_source_down',
          subjects: [after.outletName],
          startedAt: windowEnd,
          endedAt: closedAt,
          url: `${BASE}/collection/sources`,
        },
        zone,
      ),
    );
  });

  it('[TEL-15] [CL-TEL-08] says a reminder holds while a later incident of its cycle is open, not once the next one opened after the window', async () => {
    const within = await insertPressSource(db);
    const after = await insertPressSource(db);
    const firstWithin = await openAt(TEN, { kind: 'press_source_down', pressSourceId: within.id });
    const firstAfter = await openAt(TEN, { kind: 'press_source_down', pressSourceId: after.id });
    const reminderWithin = await incidentMessage('incident_reminder', firstWithin);
    const reminderAfter = await incidentMessage('incident_reminder', firstAfter);
    await closeAt(ONE_PM, { kind: 'press_source_down', pressSourceId: within.id });
    await closeAt(ONE_PM, { kind: 'press_source_down', pressSourceId: after.id });
    const windowEnd = toEpochMs(ONE_PM + graceMs);
    await openAt(toEpochMs(windowEnd - 1), {
      kind: 'press_source_down',
      pressSourceId: within.id,
    });
    await openAt(windowEnd, { kind: 'press_source_down', pressSourceId: after.id });
    const later = toEpochMs(windowEnd + HOUR_MS);

    expect(await holdsAt(reminderWithin.id, later)).toStrictEqual([true]);
    expect(await holdsAt(reminderAfter.id, later)).toStrictEqual([false]);
  });

  it('[TEL-15] [CL-TEL-08] keeps every cause of a stats source incident in one cycle, which ends with its last closing', async () => {
    const notAnswering = await openAt(TEN, NOT_ANSWERING);
    const sourceLate = await openAt(ELEVEN, SOURCE_LATE);
    await closeAt(TWELVE, SOURCE_LATE);
    const lateEnd = await incidentMessage('incident_end', sourceLate);
    const whileOpen = await holdsAt(lateEnd.id, ONE_PM);
    await closeAt(TWO_PM, NOT_ANSWERING);
    const lastEnd = await incidentMessage('incident_end', notAnswering);
    const expected: IncidentEndData = {
      kind: 'incident_end',
      incidentKind: 'stats_source_unavailable',
      subjects: [],
      startedAt: TEN,
      endedAt: TWO_PM,
      url: await journalOf(notAnswering),
    };

    expect(whileOpen).toStrictEqual([false]);
    expect(await holdsAt(lateEnd.id, THREE_PM)).toStrictEqual([false]);
    await expect(composeAt(lastEnd.id, THREE_PM)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-15] [CL-TEL-08] [CL-DET-05] writes in a reminder the queue of the classification incident that reopened its cycle', async () => {
    const first = await openAt(TEN, {
      ...CLASSIFICATION,
      quotaCauses: ['limit_reached'],
      waitingArticles: 0,
    });
    await closeAt(ONE_PM, CLASSIFICATION);
    const reopened = await openAt(TWO_PM, {
      ...CLASSIFICATION,
      quotaCauses: ['limit_reached'],
      waitingArticles: 0,
    });
    await db
      .insert(classificationIncidentDetails)
      .values({ incidentId: reopened, cause: 'limit_reached' });
    const message = await incidentMessage('incident_reminder', first);
    setClock(THREE_PM);
    const summary = await classificationIncidentSummary(db, await classificationChain(db));
    const expected: IncidentData = {
      kind: 'incident_reminder',
      incidentKind: 'quota_reached',
      subjects: ['Language model'],
      since: TEN,
      classification: {
        waitingArticles: 0,
        nearestPlayer: null,
        plannedResumeAt: summary?.plannedResumptionAt ?? null,
        cause: 'limit_reached',
      },
      url: await journalOf(first),
    };

    expect(summary?.incidentId).toBe(reopened);
    await expect(composeAt(message.id, THREE_PM)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });
});
