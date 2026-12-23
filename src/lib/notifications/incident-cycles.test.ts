import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  classificationIncidentDetails,
  createTestDatabase,
  incidents,
  journalEntries,
  notificationMessages,
} from '@/lib/db';
import { classificationChain, classificationIncidentSummary } from '@/lib/detection';
import { close, open } from '@/lib/incidents';
import { pending } from '@/lib/outbox';
import { getParam, getParams, setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertMessageFact,
  insertNotificationMessage,
  insertPressSource,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readCycles } from './incident-cycles';
import { incidentFactMessages } from './reminders';
import { renderMessage } from './templates';

import type { IncidentData, IncidentEndData } from './templates/data';
import type { Database } from '@/lib/db';
import type { IncidentCause, IncidentOpening } from '@/lib/incidents';
import type { PendingFact } from '@/lib/outbox';
import type { EpochMs } from '@/lib/time';

// The incident cycle (TEL-15, CL-TEL-08, notifications domain model §1.7): the incidents of one
// subject, `(kind, cause_key)` (CL-TEL-28), each opened within the recurrence window of a closing,
// derived once for the reminders, which plan the messages, and for the composition, which judges
// them at send time. A reminder holds while an incident of its cycle is open; an end covers the
// cycle from its first start and no longer holds once the cycle reopened.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// A message that left, as the dispatch records it.
const SENT = {
  status: 'sent',
  sentAt: new Date(0),
  text: 'Sent.',
  chatId: 7,
  telegramMessageId: 1,
} as const;
const at = (hour: number): EpochMs => toEpochMs(Date.UTC(2026, 10, 8, hour));
const TEN = at(10);
const ELEVEN = at(11);
const TWELVE = at(12);
const ONE_PM = at(13);
const TWO_PM = at(14);
const THREE_PM = at(15);
const FOUR_PM = at(16);
const TEN_THIRTY = toEpochMs(TEN + HOUR_MS / 2);
const TEN_FORTY_FIVE = toEpochMs(TEN + (3 * HOUR_MS) / 4);
const TWELVE_THIRTY = toEpochMs(TWELVE + HOUR_MS / 2);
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
    columns: Partial<typeof SENT> = {},
  ) => {
    const message = await insertNotificationMessage(db, { overrides: { kind, ...columns } });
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

  /** The members of each cycle that the incidents `ids` belong to, as the derivation reads them. */
  const cyclesAbout = async (...ids: readonly number[]) => {
    const picked = await readCycles(db, ({ id }) => inArray(id, [...ids]), await getParams(db));
    return picked.cycles.map(({ members }) => members.map(({ id }) => id));
  };

  /** What the reminders plan from the pending facts of `kind` about the incident `incidentId`. */
  const plannedFrom = async (kind: PendingFact['kind'], incidentId: number) => {
    const facts = await pending(db);
    const about = facts.filter((fact) => fact.kind === kind && fact.incidentId === incidentId);
    return incidentFactMessages(db, about);
  };

  /** The end message that the reminders plan for the closing of `incidentId` at `closedAt`. */
  const ended = (incidentId: number, closedAt: EpochMs, startedAt: EpochMs = TEN) => ({
    kind: 'incident_end',
    facts: [{ incidentId }],
    playerId: null,
    game: null,
    passId: null,
    dueAt: closedAt + graceMs,
    startedAt,
  });

  /** The end of `incidentKind` from `startedAt` to `endedAt`, as the composition gives it. */
  const endComposed = async (
    incidentKind: IncidentEndData['incidentKind'],
    [startedAt, endedAt]: readonly [EpochMs, EpochMs],
    incidentId: number,
  ) => {
    const data: IncidentEndData = {
      kind: 'incident_end',
      incidentKind,
      subjects: [],
      startedAt,
      endedAt,
      url: await journalOf(incidentId),
    };
    const facts = [{ factId: AN_ID, holds: true, hasGameStarted: false }];
    return { ok: true, value: { text: renderMessage(data, zone), facts } };
  };

  it('[TEL-15] [CL-TEL-08] [CL-TEL-28] gives each (kind, cause_key) a cycle of its own, whatever the kind: each task not run, each cause of a backup failure, each press source and each quota service', async () => {
    const purge = await openAt(TEN, { kind: 'task_not_run', task: 'purge' });
    const linkCheck = await openAt(ELEVEN, { kind: 'task_not_run', task: 'link-check' });
    const storage = await openAt(TEN, { kind: 'backup_failed', cause: 'storage' });
    const upload = await openAt(ELEVEN, { kind: 'backup_failed', cause: 'upload' });
    const [one, two] = [await insertPressSource(db), await insertPressSource(db)];
    const downOne = await openAt(TEN, { kind: 'press_source_down', pressSourceId: one.id });
    const downTwo = await openAt(ELEVEN, { kind: 'press_source_down', pressSourceId: two.id });
    const quotaCauses = ['limit_reached'] as const;
    const language = await openAt(TEN, { ...CLASSIFICATION, quotaCauses, waitingArticles: 0 });
    const stats = await openAt(ELEVEN, {
      kind: 'quota_reached',
      serviceRole: 'stats_source',
      quotaCauses,
    });

    const firsts = await cyclesAbout(purge, storage, downOne, language);
    expect(firsts).toStrictEqual([[purge], [storage], [downOne], [language]]);
    expect(await cyclesAbout(linkCheck, upload, downTwo, stats)).toStrictEqual([
      [linkCheck],
      [upload],
      [downTwo],
      [stats],
    ]);
  });

  it('[TEL-15] [CL-TEL-08] [CL-TEL-28] gives each cause of a stats source incident a cycle of its own, ended by its own closing while the other cause is open', async () => {
    const notAnswering = await openAt(TEN, NOT_ANSWERING);
    const sourceLate = await openAt(ELEVEN, SOURCE_LATE);
    await closeAt(TWELVE, SOURCE_LATE);
    const lateEnd = await incidentMessage('incident_end', sourceLate);
    const whileOpen = await composeAt(lateEnd.id, ONE_PM);
    await closeAt(TWO_PM, NOT_ANSWERING);
    const lastEnd = await incidentMessage('incident_end', notAnswering);

    expect(whileOpen).toStrictEqual(
      await endComposed('stats_source_unavailable', [ELEVEN, TWELVE], sourceLate),
    );
    expect(await holdsAt(lateEnd.id, THREE_PM)).toStrictEqual([true]);
    await expect(composeAt(lastEnd.id, THREE_PM)).resolves.toStrictEqual(
      await endComposed('stats_source_unavailable', [TEN, TWO_PM], notAnswering),
    );
  });

  it('[TEL-15] [CL-TEL-08] [STA-37] chains the incidents of a subject in the order of their openings, a back-dated one among them, and not of their identifiers', async () => {
    const first = await openAt(TEN, NOT_ANSWERING);
    await closeAt(ELEVEN, NOT_ANSWERING);
    // After the window of the first closing, so that it continues only the back-dated opening.
    const late = await openAt(TWO_PM, NOT_ANSWERING);
    await closeAt(THREE_PM, NOT_ANSWERING);
    const backDated = await openAt(FOUR_PM, { ...NOT_ANSWERING, since: TWELVE });

    expect(await cyclesAbout(backDated)).toStrictEqual([[first, backDated, late]]);
  });

  it('[TEL-15] [CL-TEL-08] [STA-37] continues a cycle within the window of its latest closing, though an incident of it that opened later closed longer than the window ago', async () => {
    const closed = await openAt(ELEVEN, NOT_ANSWERING);
    await closeAt(TWELVE, NOT_ANSWERING);
    // Found at 13:00 unavailable since 10:00, and answering again at 20:00.
    const longer = await openAt(ONE_PM, { ...NOT_ANSWERING, since: TEN });
    await closeAt(at(20), NOT_ANSWERING);
    // Found at 21:00 unavailable since 16:00: within the window of 20:00, not of noon.
    const reopened = await openAt(at(21), { ...NOT_ANSWERING, since: FOUR_PM });

    expect(await cyclesAbout(reopened)).toStrictEqual([[longer, closed, reopened]]);
  });

  it('[TEL-15] [CL-TEL-08] takes the first of two incidents opened at one instant by its identifier, wherever the database stores its row', async () => {
    const first = await openAt(TEN, NOT_ANSWERING);
    await closeAt(ELEVEN, NOT_ANSWERING);
    const second = await openAt(TWELVE, { ...NOT_ANSWERING, since: TEN });
    // An update stores the row again, after the other one.
    await db
      .update(incidents)
      .set({ hiddenAt: new Date(ELEVEN) })
      .where(eq(incidents.id, first));

    expect(await cyclesAbout(second)).toStrictEqual([[first, second]]);
  });

  it('[TEL-15] [CL-TEL-08] gives two incidents of a cycle closed at one instant one end, that of the one opened last, for the reminders and the composition alike', async () => {
    await insertTelegramLink(db);
    const first = await openAt(TEN, NOT_ANSWERING);
    await incidentMessage('incident_start', first, SENT);
    await closeAt(TWELVE, NOT_ANSWERING);
    // Found at noon unavailable since 11:00, and answering again at that very instant.
    const second = await openAt(TWELVE, { ...NOT_ANSWERING, since: ELEVEN });
    await closeAt(TWELVE, NOT_ANSWERING);
    const facts = await pending(db);
    const closings = facts.filter(({ kind }) => kind === 'incident_closed');
    const planned = await incidentFactMessages(db, closings);
    const firstEnd = await incidentMessage('incident_end', first);
    const secondEnd = await incidentMessage('incident_end', second);
    const later = toEpochMs(TWELVE + graceMs);

    expect(planned).toStrictEqual({ messages: [ended(second, TWELVE)], moot: [] });
    const holds = [await holdsAt(firstEnd.id, later), await holdsAt(secondEnd.id, later)];
    expect(holds).toStrictEqual([[false], [true]]);
  });

  /**
   * A cycle of one cause (STA-37): its first incident from 10:00 to 10:30, whose start was sent,
   * then the noon one, from 11:00 to noon.
   */
  const noonCycle = async () => {
    await insertTelegramLink(db);
    const first = await openAt(TEN, NOT_ANSWERING);
    await incidentMessage('incident_start', first, SENT);
    await closeAt(TEN_THIRTY, NOT_ANSWERING);
    const noon = await openAt(ELEVEN, NOT_ANSWERING);
    await closeAt(TWELVE, NOT_ANSWERING);
    return { first, noon };
  };

  /**
   * The incident found at 12:30 unavailable since 10:45, before the noon one opened, and closed
   * at 13:00, with what the reminders plan from its opening and from its closing.
   */
  const backDated = async () => {
    const id = await openAt(TWELVE_THIRTY, { ...NOT_ANSWERING, since: TEN_FORTY_FIVE });
    const opening = await plannedFrom('incident_opened', id);
    await closeAt(ONE_PM, NOT_ANSWERING);
    return { id, opening, closing: await plannedFrom('incident_closed', id) };
  };

  it('[TEL-15] [CL-TEL-08] [STA-37] gives the end of a cycle at the closing of a back-dated incident that closed last, and makes moot the end of the one that opened after it and closed before, for the reminders and the composition alike', async () => {
    const { noon } = await noonCycle();
    const noonClosing = await plannedFrom('incident_closed', noon);
    const noonEnd = await incidentMessage('incident_end', noon);
    const latest = await backDated();
    const lastEnd = await incidentMessage('incident_end', latest.id);
    const later = toEpochMs(ONE_PM + graceMs);

    expect([noonClosing, latest.opening, latest.closing]).toStrictEqual([
      { messages: [ended(noon, TWELVE)], moot: [] },
      { messages: [], moot: [noonEnd.id] },
      { messages: [ended(latest.id, ONE_PM)], moot: [] },
    ]);
    expect(await holdsAt(noonEnd.id, later)).toStrictEqual([false]);
    await expect(composeAt(lastEnd.id, later)).resolves.toStrictEqual(
      await endComposed('stats_source_unavailable', [TEN, ONE_PM], latest.id),
    );
  });

  it('[TEL-15] [CL-TEL-08] [CL-TEL-28] gives two tasks not run two cycles, each with its start and its end, the end of one while the other is open, for the reminders and the composition alike', async () => {
    await insertTelegramLink(db);
    const purge = await openAt(TEN, { kind: 'task_not_run', task: 'purge' });
    await incidentMessage('incident_start', purge, SENT);
    const linkCheck = await openAt(ELEVEN, { kind: 'task_not_run', task: 'link-check' });
    const opening = await plannedFrom('incident_opened', linkCheck);
    await incidentMessage('incident_start', linkCheck, SENT);
    await closeAt(TWELVE, { kind: 'task_not_run', task: 'link-check' });
    const linkCheckClosing = await plannedFrom('incident_closed', linkCheck);
    const linkCheckEnd = await incidentMessage('incident_end', linkCheck);
    const whileOpen = await composeAt(linkCheckEnd.id, toEpochMs(TWELVE + graceMs));
    await closeAt(ONE_PM, { kind: 'task_not_run', task: 'purge' });
    const purgeClosing = await plannedFrom('incident_closed', purge);
    const purgeEnd = await incidentMessage('incident_end', purge);
    const later = toEpochMs(ONE_PM + graceMs);

    const started = opening.messages.map(({ kind, facts }) => [kind, facts]);
    expect([started, opening.moot]).toStrictEqual([
      [['incident_start', [{ incidentId: linkCheck }]]],
      [],
    ]);
    expect([linkCheckClosing, purgeClosing]).toStrictEqual([
      { messages: [ended(linkCheck, TWELVE, ELEVEN)], moot: [] },
      { messages: [ended(purge, ONE_PM)], moot: [] },
    ]);
    expect(whileOpen).toStrictEqual(await endComposed('task_not_run', [ELEVEN, TWELVE], linkCheck));
    expect(await holdsAt(linkCheckEnd.id, later)).toStrictEqual([true]);
    await expect(composeAt(purgeEnd.id, later)).resolves.toStrictEqual(
      await endComposed('task_not_run', [TEN, ONE_PM], purge),
    );
  });

  it('[TEL-15] [CL-TEL-08] [STA-37] starts a new cycle for the reminders and the composition alike when a reopening back-dated into the window follows an end that left, and keeps in the ended cycle an incident that its end covered', async () => {
    const { first, noon } = await noonCycle();
    const { id: last } = await backDated();
    const lastEnd = await incidentMessage('incident_end', last);
    const lastComposed = await composeAt(lastEnd.id, THREE_PM);
    await db.update(notificationMessages).set(SENT).where(eq(notificationMessages.id, lastEnd.id));
    // The source failed again half an hour after its recovery, within the window of the closing
    // that the end reported, and is found unavailable hours later (STA-37).
    const since = toEpochMs(ONE_PM + HOUR_MS / 2);
    const again = await openAt(toEpochMs(ONE_PM + 3 * graceMs), { ...NOT_ANSWERING, since });
    const opening = await plannedFrom('incident_opened', again);
    await incidentMessage('incident_start', again, SENT);
    const closedAt = toEpochMs(since + DAY_MS);
    await closeAt(closedAt, NOT_ANSWERING);
    const closing = await plannedFrom('incident_closed', again);
    const againEnd = await incidentMessage('incident_end', again);
    const later = toEpochMs(closedAt + graceMs);

    expect(lastComposed).toStrictEqual(
      await endComposed('stats_source_unavailable', [TEN, ONE_PM], last),
    );
    expect(await cyclesAbout(noon)).toStrictEqual([[first, last, noon], [again]]);
    const started = opening.messages.map(({ kind, facts }) => [kind, facts]);
    expect([started, opening.moot]).toStrictEqual([
      [['incident_start', [{ incidentId: again }]]],
      [],
    ]);
    expect(closing).toStrictEqual({ messages: [ended(again, closedAt, since)], moot: [] });
    await expect(composeAt(againEnd.id, later)).resolves.toStrictEqual(
      await endComposed('stats_source_unavailable', [since, closedAt], again),
    );
  });
});
