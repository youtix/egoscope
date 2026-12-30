import { inspect } from 'node:util';

import { eq, getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as schema from '@/lib/db';
import { logger } from '@/lib/log';
import { err, ok } from '@/lib/result';
import { registry } from '@/lib/tasks';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';
import requestToDo from '@data/fixtures/testing/research-results/request-to-do.json';

import { saveImport } from './actions';
import { checkResult, updatePreview } from './check-actions';
import { PREVIEW_FIELDS } from './preview-fields';

import type { ShownPreview } from './queries';
import type { CheckAnswer, ImportActions } from './use-import-flow';
import type { requireSession as RequireSession } from '@/lib/auth';
import type { Database } from '@/lib/db';
import type { requestRun as RequestRun } from '@/lib/scheduler';

// What a save did, in order: its transaction committed, the runs asked, the address it leads to.
const { requireSession, requestRun, steps } = vi.hoisted(() => ({
  requireSession: vi.fn<typeof RequireSession>(),
  requestRun: vi.fn<typeof RequestRun>(),
  steps: [] as string[],
}));

// What `redirect()` throws in these tests; the steps hold the address it sends the device to.
const REDIRECTED = 'The device is redirected.';

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    steps.push(`redirect ${to}`);
    throw new Error(REDIRECTED);
  },
}));
vi.mock(import('@/lib/auth'), async (original) => ({ ...(await original()), requireSession }));
vi.mock(import('@/lib/scheduler'), async (original) => ({ ...(await original()), requestRun }));
// The real database, watched, so that a test sees whether the action asked for it.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});

const AT = toEpochMs(Date.UTC(2026, 11, 1, 9));
const SESSION = ok({ id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const);
const PLAYER = leaguePlayerId('p09');
const DISPUTE = 'public-dispute';
// The type that the dispute type is split into.
const ON_COURT = 'dispute-on-court';
const FEUD = 'public-feud';
const UNKNOWN_TYPE = 'unknown-type';
const PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' };
const UNKNOWN_ID = 9999;
// The first number that a Postgres integer cannot hold.
const TOO_LARGE_ID = 2_147_483_648;
const DIGEST = 'a'.repeat(64);
const NOTHING_READ = { digest: DIGEST, refused: 0, flagged: 0, replacement: null };
// Days of events a month apart, beyond any correspondence window.
const DAYS = ['2024-01-10', '2024-02-10', '2024-03-10'] as const;
const REFUSED_DAYS = ['2024-04-10', '2024-05-10'] as const;
const REPLACED_DAYS = ['2024-07-10', '2024-08-10', '2024-09-10', '2024-10-10'] as const;
// The words of every result, which no refusal and no log line may hold.
const WORDS = 'vermilion-heron';
// The keys of format 1.0 that object literals cannot spell.
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
// The request of the tests is the second of its database.
const THIS_REQUEST = eq(schema.backtestRequests.id, 2);
const CANCELED = {
  status: 'canceled',
  canceledAt: new Date(AT),
  cancellationReasonCode: 'player_withdrawn',
} as const;
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

const REQUEST_GONE =
  'This request no longer exists: open the to-do list to find the requests left.';
const UNAVAILABLE = 'The app could not do this now. Try again, and if it fails again, try later.';
const FORM_UNREADABLE =
  'Your choices could not be read: check the result again, then make them again.';
const UNCONFIRMED = 'Check each box above to confirm, then save.';
const EVERY_BOX = {
  [PREVIEW_FIELDS.partialImport]: 'on',
  [PREVIEW_FIELDS.canceledRequest]: 'on',
  [PREVIEW_FIELDS.attachment]: 'on',
};

// The step to the summary of the first save of a test.
const SUMMARY = 'redirect /backtests/2/import?import=3';

const SAVE: ImportActions<ShownPreview>['save'] = saveImport;

type Target = Parameters<typeof SAVE>[0];
type Shown = Target['shown'];
type Sent = Readonly<{ target: Target; formData: FormData }>;
type Fields = Readonly<Record<string, string>>;
type Fact = readonly [on: string, typeId: string];

const refused = (message: string) => ({ kind: 'refused', message });
const storms = (days: readonly string[]): readonly Fact[] => days.map((on) => [on, MEDIA_STORM]);

/** A form that holds these fields. */
function formOf(fields: Fields): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The same save, its target changed. */
const withTarget = ({ target, formData }: Sent, change: object): Sent => ({
  target: { ...target, ...change },
  formData,
});

/** The same save, its shown preview changed. */
const withShown = (sent: Sent, change: object): Sent =>
  withTarget(sent, { shown: { ...sent.target.shown, ...change } });

/** What the preview shows of an answer that shows one. */
function shownOf(answer: CheckAnswer<ShownPreview>): ShownPreview {
  if (answer.kind === 'refused') {
    throw new Error(`Refused: ${answer.message}`);
  }
  return answer.shown;
}

/** The digest and the counts that the screen sends of a preview, of a result not refused whole. */
function countsOf({ checked }: ShownPreview): Shown {
  if (!checked.ok) {
    throw new Error(`Refused whole: ${JSON.stringify(checked.error)}`);
  }
  const { digest, tally, replacement } = checked.value;
  return { digest, refused: tally.refused, flagged: tally.flagged, replacement };
}

/** The step to the summary of a save that goes through, once it is committed and then both runs are asked. */
async function summaryOf({ target, formData }: Sent): Promise<string | undefined> {
  await expect(SAVE(target, formData)).rejects.toThrow(REDIRECTED);
  expect(steps.slice(0, -1)).toStrictEqual(['committed', 'recalculation', 'statistics-fetch']);
  return steps.at(-1);
}

describe('saveImport', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let reference: string;
  let earlierImportId: number;
  // What another device does once the transaction of the save is over.
  let afterTransaction: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await schema.createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(schema.serveTestDatabase(database));
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p09' });
    // Imported already, since a player has one request to do at most.
    const earlier = await insertRequest(db, {
      playerId: PLAYER,
      overrides: { status: 'imported', importedAt: new Date(AT) },
    });
    ({ id: earlierImportId } = await insertImport(db, { request: earlier, covered: [] }));
    // One identifier goes unused, so that the request, the import and its number all differ.
    await db.execute(sql`select nextval(pg_get_serial_sequence('imports', 'id'))`);
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: PLAYER,
      types: [MEDIA_STORM, DISPUTE].map((eventTypeId) => ({ eventTypeId, ...PERIOD })),
    }));
    afterTransaction = undefined;
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      try {
        const answer = await transaction(work, config);
        steps.push('committed');
        return answer;
      } finally {
        await afterTransaction?.();
      }
    });
    requestRun.mockReset().mockImplementation(async (_db, _registry, task) => {
      steps.push(task);
      await Promise.resolve();
      return { ok: true, deferred: false };
    });
    requireSession.mockReset().mockResolvedValue(SESSION);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Every row of every table, by the name of its table. */
  const everyRow = async () =>
    Promise.all(
      TABLES.map(async (table) => [getTableName(table), await db.select().from(table)] as const),
    );

  /** The result of the request with one event of each fact, its one source published that day. */
  function resultText(facts: readonly Fact[], header: object = {}): string {
    return JSON.stringify({
      ...requestToDo,
      [REQUEST_REFERENCE]: reference,
      [COVERED_TYPES]: [MEDIA_STORM, DISPUTE],
      ...header,
      events: facts.map(([on, typeId]) => ({
        [EVENT_TYPE]: typeId,
        [PUBLIC_DATE]: on,
        description: `The press covers the player for two days: ${WORDS}.`,
        sources: [
          { url: `https://www.national-sports.example/news/${on}`, [PUBLICATION_DATE]: on },
        ],
        confidence: 'high',
      })),
    });
  }

  /** The preview that the text gives with the form now. */
  const previewNow = async (text: string, formData: FormData): Promise<ShownPreview> =>
    shownOf(await updatePreview({ requestId, text }, formData));

  /** The save that the screen sends of the text, three storms by default, previewed with these fields. */
  async function sentOf(fields: Fields = {}, text = resultText(storms(DAYS))): Promise<Sent> {
    const formData = formOf(fields);
    const shown = countsOf(await previewNow(text, formData));
    requireSession.mockClear();
    vi.mocked(schema.getDb).mockClear();
    steps.length = 0;
    return { target: { requestId, text, shown }, formData };
  }

  /** Saves a historical event of the player on `on`, of the earlier import, and gives its identifier. */
  async function recorded(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: earlierImportId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** The day of each event, in the order recorded. */
  const daysNow = async () =>
    db.select({ on: schema.events.referenceDateOn }).from(schema.events).orderBy(schema.events.id);

  const setRequest = async (values: Partial<typeof schema.backtestRequests.$inferInsert>) =>
    db.update(schema.backtestRequests).set(values).where(THIS_REQUEST);

  /** The answer of a save that wrote nothing, asked for no run and led nowhere. */
  async function answerWithNothingDone({ target, formData }: Sent) {
    const before = await everyRow();
    const answer = await SAVE(target, formData);
    await expect(everyRow()).resolves.toStrictEqual(before);
    expect(steps).toStrictEqual([]);
    return answer;
  }

  /**
   * The save that needs every confirmation, all of them given: a canceled request, 4 events
   * to replace, 1 of them corrected, 2 refused events, 3 flagged ones and no reference.
   */
  async function needingEverything(): Promise<Sent> {
    await setRequest(CANCELED);
    const [corrected = 0] = await Promise.all(REPLACED_DAYS.map(async (on) => recorded(on)));
    await db
      .insert(schema.eventCorrections)
      .values({ playerEventId: corrected, field: 'description' });
    for (const on of DAYS) {
      await insertWithdrawalFingerprint(db, {
        playerId: PLAYER,
        eventTypeId: MEDIA_STORM,
        reference: toIsoDate(on),
      });
    }
    const facts = [...storms(DAYS), ...REFUSED_DAYS.map((on): Fact => [on, UNKNOWN_TYPE])];
    const text = resultText(facts, { [REQUEST_REFERENCE]: undefined });
    return sentOf({ ...EVERY_BOX, [PREVIEW_FIELDS.mode]: 'replacement' }, text);
  }

  it('[IMP-34] [IMP-03] saves the import and its events, then asks for the recalculation and the statistics once committed, then leads to the summary', async () => {
    const sent = await sentOf({ [PREVIEW_FIELDS.declined(2)]: 'on' });

    await expect(summaryOf(sent)).resolves.toBe(SUMMARY);

    const [saved] = await db.select().from(schema.imports).where(eq(schema.imports.id, 3));
    expect(saved).toMatchObject({ sequenceNumber: 2, backtestRequestId: 2, mode: 'first_import' });
    await expect(daysNow()).resolves.toStrictEqual([{ on: DAYS[0] }, { on: DAYS[2] }]);
    expect(requireSession.mock.calls).toStrictEqual([['/backtests/2/import']]);
    // Never the database itself, which a failed comparison would write whole.
    const served = requestRun.mock.calls.map(([asked, tasks]) => [asked === db, tasks]);
    expect(served).toStrictEqual(Array.from({ length: 2 }, () => [true, registry()]));
  });

  it('[IMP-34] leads to the summary when one run is refused and the other deferred', async () => {
    const { target, formData } = await sentOf();
    requestRun
      .mockResolvedValueOnce({ ok: false, error: { kind: 'inactive_task' } })
      .mockResolvedValueOnce({ ok: true, deferred: true });

    await expect(SAVE(target, formData)).rejects.toThrow(REDIRECTED);

    expect(steps).toStrictEqual(['committed', SUMMARY]);
    expect(requestRun).toHaveBeenCalledTimes(2);
  });

  it('[IMP-03] [CL-IHM-18] accepts a text of several lines checked then saved as received, and no other text', async () => {
    const result: unknown = JSON.parse(resultText(storms(DAYS)));
    const lines = JSON.stringify(result, null, 2).split('\n');
    const text = ` \t${lines.slice(0, 5).join('\n')}\r\n${lines.slice(5).join('\n')}\r\n  `;
    const shown = countsOf(shownOf(await checkResult({ requestId, text })));
    const sent = { target: { requestId, text, shown }, formData: new FormData() };
    steps.length = 0;

    for (const other of [text.trim(), text.replaceAll('\r\n', '\n')]) {
      const answer = await answerWithNothingDone(withTarget(sent, { text: other }));
      expect(answer.kind).toBe('out_of_date');
    }
    await expect(summaryOf(sent)).resolves.toBe(SUMMARY);
  });

  it('[IMP-07] [IMP-08] [IMP-24] [IMP-29] [CL-IMP-28] saves once every box is checked, on the counts that the owner read', async () => {
    const sent = await needingEverything();

    expect(sent.target.shown).toMatchObject({
      refused: 2,
      flagged: 3,
      replacement: { deletedCount: 4, correctedCount: 1 },
    });
    await expect(summaryOf(sent)).resolves.toBe(SUMMARY);
    await expect(daysNow()).resolves.toStrictEqual(DAYS.map((on) => ({ on })));
  });

  it.each<readonly [string, Partial<Shown>]>([
    ['refused events', { refused: 3 }],
    ['flagged events', { flagged: 4 }],
    ['deleted events', { replacement: { deletedCount: 5, correctedCount: 1 } }],
    ['corrected events', { replacement: { deletedCount: 4, correctedCount: 2 } }],
  ])(
    '[IMP-24] [IMP-29] [CL-IMP-28] [CL-IHM-18] answers the new preview when the owner read one of the %s too many',
    async (_name, change) => {
      const sent = await needingEverything();
      const shown = await previewNow(sent.target.text, sent.formData);

      const answer = await answerWithNothingDone(withShown(sent, change));

      expect(answer).toStrictEqual({ kind: 'out_of_date', shown });
    },
  );

  it.each<readonly [string, string, () => string | Promise<string>]>([
    [
      '[IMP-24] refuses the save without the box of the partial import',
      PREVIEW_FIELDS.partialImport,
      () => resultText([...storms(DAYS), [REFUSED_DAYS[0], UNKNOWN_TYPE]]),
    ],
    [
      '[IMP-08] refuses the save without the box of the canceled request',
      PREVIEW_FIELDS.canceledRequest,
      async () => {
        await setRequest(CANCELED);
        return resultText(storms(DAYS));
      },
    ],
    [
      '[IMP-07] refuses the save without the box of the attachment',
      PREVIEW_FIELDS.attachment,
      () => resultText(storms(DAYS), { [REQUEST_REFERENCE]: undefined }),
    ],
  ])('%s alone, then saves with it alone', async (_title, box, textNeedingIt) => {
    const text = await textNeedingIt();
    const others = await sentOf({ ...EVERY_BOX, [box]: '' }, text);

    await expect(answerWithNothingDone(others)).resolves.toStrictEqual(refused(UNCONFIRMED));
    await expect(summaryOf(await sentOf({ [box]: 'on' }, text))).resolves.toBe(SUMMARY);
  });

  it('[CL-IHM-18] answers the preview with the decisions of the form when its digest is another', async () => {
    const sent = await sentOf({ [PREVIEW_FIELDS.declined(2)]: 'on' });
    const shown = await previewNow(sent.target.text, sent.formData);

    const answer = await answerWithNothingDone(withShown(sent, { digest: DIGEST }));

    expect(answer).toStrictEqual({ kind: 'out_of_date', shown });
    expect(shown.decisions.declined).toStrictEqual([2]);
  });

  it('[CL-IHM-18] [IMP-07] answers the refusal of a result that is now refused whole, with the decisions of the form', async () => {
    const sent = await sentOf({ [PREVIEW_FIELDS.declined(2)]: 'on' });
    await setRequest({ reference: 'REQ-2026-0099' });
    await insertRequest(db, {
      playerId: PLAYER,
      overrides: { reference, status: 'imported', importedAt: new Date(AT) },
    });
    steps.length = 0;

    const answer = await answerWithNothingDone(sent);

    const shown = await previewNow(sent.target.text, sent.formData);
    expect(answer).toStrictEqual({ kind: 'out_of_date', shown });
    expect(shown).toMatchObject({
      checked: { ok: false, error: { errors: [{ kind: 'other_request' }] } },
      decisions: { declined: [2] },
    });
  });

  it.each<readonly [string, string, (matchedId: number) => Promise<unknown>]>([
    [
      'the request is deleted',
      REQUEST_GONE,
      async () => db.delete(schema.backtestRequests).where(THIS_REQUEST),
    ],
    [
      'a saved event of the preview is deleted',
      UNAVAILABLE,
      async (matchedId) => db.delete(schema.events).where(eq(schema.events.id, matchedId)),
    ],
  ])(
    '[CL-IHM-18] says why no new preview can be shown when %s after the refusal',
    async (_name, message, deleteElsewhere) => {
      const matchedId = await recorded(DAYS[0]);
      const sent = withShown(await sentOf(), { digest: DIGEST });
      let before: unknown;
      afterTransaction = async () => {
        await deleteElsewhere(matchedId);
        before = await everyRow();
      };

      await expect(SAVE(sent.target, sent.formData)).resolves.toStrictEqual(refused(message));

      await expect(everyRow()).resolves.toStrictEqual(before);
      expect(steps).toStrictEqual([]);
    },
  );

  /** A result with one event of a split type, and one that may be the saved feud of its day. */
  async function awaitingBoth(): Promise<string> {
    await db
      .update(schema.eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(schema.eventTypes.id, DISPUTE));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: DISPUTE });
    await recorded(DAYS[1], FEUD);
    return resultText([[DAYS[0], DISPUTE], ...storms([DAYS[1]])]);
  }

  it.each<readonly [string, string, () => Promise<Sent>]>([
    [
      '[IMP-11] an event without its type, before a possible duplicate without its answer',
      '1 event awaits its type: choose it first.',
      async () => sentOf({}, await awaitingBoth()),
    ],
    [
      '[IMP-25] possible duplicates without their answers',
      '2 events await your answer on a possible duplicate: give each first.',
      async () => {
        await recorded(DAYS[0], FEUD);
        await recorded(DAYS[1], FEUD);
        return sentOf();
      },
    ],
    [
      '[IMP-29] a replacement whose counts the owner did not read',
      UNCONFIRMED,
      async () => withShown(await needingEverything(), { replacement: null }),
    ],
    [
      '[IMP-03] a request that no longer exists',
      REQUEST_GONE,
      async () => withTarget(await sentOf(), { requestId: UNKNOWN_ID }),
    ],
    [
      '[IMP-03] a form that the preview cannot have sent',
      FORM_UNREADABLE,
      async () => ({ ...(await sentOf()), formData: formOf({ mode: 'first_import' }) }),
    ],
  ])('%s refuses the save with its sentence', async (_title, message, prepare) => {
    await expect(answerWithNothingDone(await prepare())).resolves.toStrictEqual(refused(message));
  });

  it.each([
    ['log-in', { kind: 'log-in', redirect: '/log-in?next=%2Fbacktests', ended: null }],
    ['choose-password', { kind: 'choose-password', redirect: '/choose-password' }],
  ] as const)(
    '[TRV-58] sends a device to %s without an open session, before the database is asked',
    async (_page, refusal) => {
      const { target, formData } = await sentOf();
      const before = await everyRow();
      requireSession.mockResolvedValue(err(refusal));

      await expect(SAVE(target, formData)).rejects.toThrow(REDIRECTED);

      expect(steps).toStrictEqual([`redirect ${refusal.redirect}`]);
      expect(schema.getDb).toHaveBeenCalledTimes(0);
      await expect(everyRow()).resolves.toStrictEqual(before);
    },
  );

  it('[TRV-58] saves nothing when the server cannot check the session', async () => {
    const sent = await sentOf();
    requireSession.mockResolvedValue(err({ kind: 'database-not-configured' }));

    await expect(answerWithNothingDone(sent)).resolves.toStrictEqual(refused(UNAVAILABLE));
    expect(schema.getDb).toHaveBeenCalledTimes(0);
  });

  it.each<readonly [string, object]>([
    ['a request number of zero', { requestId: 0 }],
    ['a request number with decimals', { requestId: 1.5 }],
    ['a request number that no row can have', { requestId: TOO_LARGE_ID }],
    ['a text that is none', { text: 7 }],
    ['no shown preview', { shown: undefined }],
    ['another field', { decisions: [] }],
    ['a digest that is none', { shown: { ...NOTHING_READ, digest: WORDS } }],
    ['a negative count', { shown: { ...NOTHING_READ, refused: -1 } }],
    ['a count with decimals', { shown: { ...NOTHING_READ, flagged: 0.5 } }],
    ['half a replacement', { shown: { ...NOTHING_READ, replacement: { deletedCount: 1 } } }],
  ])('[IMP-03] refuses %s before the session is asked', async (_name, change) => {
    const sent = withTarget(await sentOf(), change);

    await expect(answerWithNothingDone(sent)).resolves.toStrictEqual(refused(REQUEST_GONE));
    expect(requireSession).toHaveBeenCalledTimes(0);
  });

  it('[IMP-34] lets the error of a save that throws go up, with everything rolled back and no run asked', async () => {
    // A type that the calendar gives, which no coverage holds: the last writes of the save throw.
    await insertCalendarType(db);
    await db
      .update(schema.backtestRequestTypes)
      .set({ eventTypeId: BIRTHDAY })
      .where(eq(schema.backtestRequestTypes.eventTypeId, DISPUTE));
    const text = resultText(storms(DAYS), { [COVERED_TYPES]: [MEDIA_STORM, BIRTHDAY] });
    const { target, formData } = await sentOf({}, text);
    const before = await everyRow();

    await expect(SAVE(target, formData)).rejects.toThrow('was refused: calendar_derived_type.');

    await expect(everyRow()).resolves.toStrictEqual(before);
    expect(steps).toStrictEqual([]);
  });

  it('[IMP-03] writes the text in no refusal and in no log line', async () => {
    const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined),
    );
    const sent = await sentOf({}, await awaitingBoth());

    const answers = [
      await answerWithNothingDone(sent),
      await answerWithNothingDone({ ...sent, formData: formOf({ mode: WORDS }) }),
      await answerWithNothingDone(withTarget(sent, { requestId: UNKNOWN_ID })),
    ];

    const logged = lines.flatMap((line) => line.mock.calls);
    expect(inspect([answers, logged], { depth: null })).not.toContain(WORDS);
  });
});

describe('saveImport on a server without a database', () => {
  it('[IMP-03] says that the app cannot save now on a server without a database', async () => {
    requireSession.mockReset().mockResolvedValue(SESSION);
    steps.length = 0;
    // A preview with the fakes switch: the one valid Vercel configuration without a URL.
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    // The environment is read once, when it loads: the action and the database are loaded afresh.
    vi.doUnmock('@/lib/db');
    vi.resetModules();
    const fresh = await import('./actions');
    const target = { requestId: 1, text: WORDS, shown: NOTHING_READ };

    await expect(fresh.saveImport(target, new FormData())).resolves.toStrictEqual(
      refused(UNAVAILABLE),
    );
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/backtests/1/import');
    expect(steps).toStrictEqual([]);
  });
});
